// Is this card sale or refund already in the books? For Pantry's own Stripe
// connection the answer comes from the matcher payouts use, so the two never
// disagree. A record that carries the payment's IDs, or an invoice that names
// them, is taken without a question. One that only looks like it is asked about
// (lookalikes.ts).
import { pantry } from '../access'
import { Fault, type Data } from '../core'
import { all, one, run } from '../db'
import { sendingSettings } from '../delivery'
import { paymentStatements } from '../payables'
import { carries, isId } from '../processor-payouts/held'
import { Books, type Target } from '../processor-payouts/match'
import { calendar } from '../processor-payouts/post'
import { stripeRefs } from '../processor-payouts/read'
import { refundIdentity, refundRefs, reviewRefund, shopReference } from '../processor-payouts/refund-identity'
import { plain } from '../processor-payouts/shape'
import { recordedRefund } from '../refunds/recorded'
import { businessDay } from '../time-zone'
import { feeLookalikes, named, REFUND_TYPES } from './lookalikes'
import { followSale, standFor } from './stand-for'

export type Recorded = { books: Books; target: Extract<Target, { kind: 'held' | 'sale' | 'refund' }> } | { waits: string } | null

/** A record can only be tied to an item by one of these. One query spares the matcher for every other item. */
const CARRIED = `SELECT 1 WHERE EXISTS (SELECT 1 FROM pt_payments WHERE ${carries('reference', 'SELECT value FROM json_each(?1)')})
  OR EXISTS (SELECT 1 FROM pt_customer_refunds WHERE ${carries('provider_id', 'SELECT value FROM json_each(?1)')})
  OR EXISTS (SELECT 1 FROM json_each(?1) t JOIN pt_invoices i ON i.number=t.value OR i.id=t.value OR instr(' ' || i.memo || ' ', ' ' || t.value || ' ')>0 OR ${shopReference('i.memo', 't.value')})`

/** What the books hold under this item's own references. Null when nothing there names it. */
export async function recordedAs(db: D1Database, s: Data, item: Data, bt?: Data): Promise<Recorded> {
  const sale = item.type === 'charge' || item.type === 'payment'
  if (!sale && item.type !== 'refund' && item.type !== 'payment_refund') return null
  const refs: string[] = [...new Set<string>([item.id, item.payment_intent, item.source_id, ...stripeRefs(bt?.source, !sale)])].filter(r => !!r && isId(r))
  if (!sale && refundIdentity(refs).conflict) return { waits: reviewRefund }
  if (!await one(db, CARRIED, JSON.stringify(sale ? refs : refundRefs(refs)))) return null
  const books = await Books.read(db, s.account_id, refs)
  const found = books.match({ id: item.id, type: sale ? 'sale' : 'refund', date: item.event_date, gross: item.amount_cents, fee: item.fee_cents, feeTax: null, refs, description: '', paid: null })
  if ('target' in found) return found.target.kind === 'held' || found.target.kind === 'sale' || found.target.kind === 'refund' ? { books, target: found.target } : null
  // No invoice names it, or a refund has no credit yet: Pantry books it as a card sale or refund of its own.
  if (found.waits.startsWith('Missing:')) return null
  // A payment ID cannot resolve a conflict between refunds of that payment.
  if (found.refundConflict) return { waits: found.waits }
  // The matcher's advice is for payout lines. Here a receipt that carries the reference settles it.
  const why = found.waits.split(/(?<=[.?]) /).filter(part => !part.includes('pantry.payout')).join(' ')
  return { waits: `${why} Record this ${sale ? 'payment' : 'refund'} of ${plain(Math.abs(item.amount_cents))} with ${item.payment_intent ?? item.id} as its reference, or correct the record that has it, and Pantry takes it from there.` }
}

/** Entries for this item's fee that somebody typed: the right amount, on the fee account or naming a fee or Stripe. */
async function typedFees(db: D1Database, s: Data, item: Data, record: string | null): Promise<Data[]> {
  if (!item.fee_cents) return []
  const found = (await feeLookalikes(db, item)).filter(e => e.id !== record)
  if (!found.length) return found
  const fees = new Set((await all(db, `SELECT DISTINCT e.id FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id=e.id
    WHERE e.id IN (SELECT value FROM json_each(?)) AND (l.account_id=? OR e.memo LIKE '%fee%' OR e.memo LIKE '%stripe%')`, JSON.stringify(found.map(e => e.id)), s.fee_account_id)).map(e => e.id))
  return found.filter(e => fees.has(e.id))
}

/** The books' own record stands for the item. Money an invoice still expects is recorded first, into the Stripe balance. */
export async function takeRecorded(db: D1Database, s: Data, item: Data, { books, target }: Extract<Recorded, { target: unknown }>, undo: Parameters<typeof standFor>[4]['undo'] = []) {
  // Asked before anything is written, so an item that waits leaves no half of itself behind.
  const fees = await typedFees(db, s, item, target.kind === 'held' ? target.held.journalId : null)
  if (fees.length) throw new Fault(409, `The fee of ${plain(item.fee_cents)} may already be typed: ${named(fees)}. Reverse that entry and Pantry books the fee with the sale. If it is another cost, type it again afterwards.`)
  // The record carries the payment's own ID, so no lookalike is left to ask about.
  const by = pantry('stripe'), answer = { by, allow: async () => [], undo, feeIsSeparate: true }
  if (target.kind === 'held') return standFor(db, s, item, target.held.journalId, answer)
  const today = businessDay((await sendingSettings(db)).time_zone), days = await calendar(db, [today])
  const reference = item.payment_intent ?? item.id
  if (target.kind === 'sale') {
    const receipt = await paymentStatements(db, by, { direction: 'received', contactId: target.sale.customerId, date: days.on(item.event_date, target.sale.date), amount: plain(target.amount),
      bankAccountId: s.bank_account_id, reference, memo: `Stripe ${item.id} for ${target.sale.number}`, allocations: target.apply ? [{ targetId: target.sale.id, amount: plain(target.apply) }] : [] })
    await run(db, [books.fence, ...receipt.statements])
    return standFor(db, s, item, receipt.journalId, answer)
  }
  const refund = await recordedRefund(db, by, { source: target.source, customerId: target.sale.customerId, invoiceId: target.sale.id, amount: target.amount,
    date: days.on(item.event_date, target.source.date), bankAccountId: s.bank_account_id, reason: `Stripe refund ${item.id} for ${target.sale.number}` })
  await run(db, [books.fence, ...refund.statements])
  return standFor(db, s, item, refund.journalId, answer)
}

/** How many records one request follows. Each takes about 110 of the 1,000 statements D1 runs for a request;
 *  the next call or Stripe read takes the rest. */
export const FOLLOWS = 4

/** What Pantry booked on its own before the books held the record: a refund of an answered sale, or a sale an
 *  invoice or receipt now names. Run after anything that can bring such a record in. */
export async function followBooked(db: D1Database) {
  const s = await one(db, 'SELECT * FROM pt_stripe WHERE id=1')
  if (!s) return
  const posted = `SELECT i.* FROM pt_stripe_clearing_items i WHERE i.account_id=? AND i.status='posted' AND i.currency='usd'`
  const answered = await all(db, `${posted} AND i.type IN ('refund','payment_refund') AND EXISTS (SELECT 1 FROM pt_stripe_clearing_items c
    JOIN pt_audit d ON d.action='stripe.item-same' AND d.subject_kind='stripe-item' AND d.subject_id=c.id
    WHERE c.account_id=i.account_id AND c.payment_intent=i.payment_intent AND c.type IN ('charge','payment'))`, s.account_id)
  const named = await all(db, `${posted} AND (i.type IN ('charge','payment') OR i.type IN ${REFUND_TYPES}) AND i.payment_intent IS NOT NULL AND (
      EXISTS (SELECT 1 FROM pt_payments p WHERE p.direction='received' AND p.reversal_id IS NULL AND ${carries('p.reference', 'i.payment_intent, i.id, i.source_id')}
        AND NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_items x WHERE x.entry_id=p.journal_id))
      OR EXISTS (SELECT 1 FROM pt_invoices v WHERE v.status='issued' AND v.void_date IS NULL AND instr(' ' || v.memo || ' ', ' ' || i.payment_intent || ' ')>0))
    ORDER BY i.event_date, i.amount_cents DESC, i.id`, s.account_id)
  let followed = 0
  // An item that cannot follow, such as one whose record is in a locked month, stays listed as booked twice.
  const attempt = async (step: () => Promise<unknown>) => { try { await step() } catch (error) { if (!(error instanceof Fault)) throw error } }
  for (const item of answered) if (followed < FOLLOWS) await attempt(async () => { if (await followSale(db, s, item)) followed++ })
  for (const { id } of named) if (followed < FOLLOWS) await attempt(async () => {
    const item = await one(db, "SELECT * FROM pt_stripe_clearing_items WHERE id=? AND status='posted'", id)
    if (!item) return
    const found = await recordedAs(db, s, item)
    if (found && 'target' in found) { followed++; await takeRecorded(db, s, item, found) }
  })
}
