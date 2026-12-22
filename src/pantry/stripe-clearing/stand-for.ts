// Let an entry somebody typed stand for a Stripe item. The typed entry stays, and
// one linked entry adds what it leaves out.
import { pantry, who } from '../access'
import { Fault, requireThat, uid, type Data } from '../core'
import { all, assertOpen, audit, changed, guard, one, q, run, type AuditActor, type Sql } from '../db'
import { dimensionTags } from '../dimensions'
import { processorDimensions } from '../dimensions/processor'
import { balanced, entry, entryStatements, reversalStatements, type Line } from '../journal'
import { feeLookalikes, named, refundsOf, saleAnswer } from './lookalikes'
import { isPayout } from './provider'

const side = (accountId: string, signed: number, memo: string, tags: Data = {}): Line => ({ ...dimensionTags(tags), accountId, debit: Math.max(signed, 0), credit: Math.max(-signed, 0), memo })

/** What the typed entry leaves out: the fee, and the money moved to where Stripe really held it. */
async function correction(db: D1Database, s: Data, item: Data, typed: Data, clearing: string, bank: string | null) {
  const dimensions = await processorDimensions(db), payout = isPayout({ type: item.type }), memo = `Corrects entry ${typed.number} for Stripe ${item.id}`
  const types = new Map((await all(db, 'SELECT id, type, subtype FROM pt_accounts')).map(a => [a.id, a]))
  const lines: Line[] = [], moved: string[] = [], kept: Data[] = []
  let held = 0, cost = 0, typedMoney = 0
  for (const l of typed.lines) {
    const signed = l.debit_cents - l.credit_cents, account = types.get(l.account_id)!
    const money = payout ? l.account_id !== bank : account.type === 'asset' && account.subtype !== 'receivable'
    if (payout && !money) continue
    if (money || l.account_id === clearing) typedMoney += signed
    if (l.account_id === clearing) held += signed
    else if (money) { lines.push(side(l.account_id, -signed, memo, l)); moved.push(l.id) }
    else if (l.account_id === s.fee_account_id && item.fee_cents) cost += signed
    else if (account.type === 'expense' && item.fee_cents) lines.push(side(l.account_id, -signed, memo, l))
    else kept.push({ ...l, signed })
  }
  lines.push({ ...side(clearing, item.net_cents - held, memo), ...dimensions.coding('clearing') }, { ...side(s.fee_account_id, item.fee_cents - cost, memo), ...dimensions.coding('fees') })
  if (!payout) {
    // Someone who typed the amount after the fee also typed the sale too low.
    const missing = -item.amount_cents - kept.reduce((sum, l) => sum + l.signed, 0)
    const main = kept.sort((a, b) => Math.abs(b.signed) - Math.abs(a.signed))[0]
    requireThat(main || !missing, 'This entry has no sale to keep; reverse it and let Pantry book the item instead', 409)
    // An invoice is paid by its receipt, never by a bare line on receivables.
    requireThat(!missing || types.get(main.account_id)!.subtype !== 'receivable', 'This receipt is for a different amount than the customer paid; reverse it, record the full amount and answer again', 409)
    if (missing) lines.push(side(main.account_id, missing, memo, main))
  }
  const needed = lines.filter(l => l.debit || l.credit)
  requireThat(!needed.length || balanced(needed).ok, 'This entry cannot stand for the Stripe item; reverse it and let Pantry book the item instead', 409)
  return { lines: needed, moved, beforeFee: !!item.fee_cents && typedMoney === item.amount_cents, guards: dimensions.guards }
}

/** Pantry's own entry for an item, reversed on its own date because a typed one stands instead. */
async function withdrawn(db: D1Database, by: AuditActor, item: Data): Promise<Sql[]> {
  const own = await entry(db, item.entry_id)
  return [...(await reversalStatements(db, by, own, own.entry_date, `Stripe ${item.id} is already recorded by another entry`)).statements,
    q("UPDATE pt_stripe_clearing_items SET entry_id=NULL, fee_entry_id=NULL, status='held' WHERE id=? AND entry_id=? AND status='posted'", item.id, item.entry_id), changed()]
}

export type Answer = {
  by: AuditActor
  /** The answering actor's authority over the ledger accounts the correction touches. */
  allow: (accounts: string[]) => Promise<Sql[]>
  feeIsSeparate?: boolean
  undo?: Sql[]
  /** The sale whose answer this refund follows. */
  follows?: string
}

export async function standFor(db: D1Database, s: Data, item: Data, entryId: string, { by, allow, feeIsSeparate = false, undo = [], follows }: Answer) {
  const typed = await entry(db, entryId)
  const ledger = async (id: string) => (await one(db, 'SELECT account_id FROM pt_bank_accounts WHERE id=?', id))!.account_id
  const { lines, moved, beforeFee, guards } = await correction(db, s, item, typed, await ledger(s.bank_account_id), s.payout_bank_account_id ? await ledger(s.payout_bank_account_id) : null)
  if (beforeFee && !feeIsSeparate) {
    const fees = (await feeLookalikes(db, item)).filter(e => e.id !== entryId)
    requireThat(!fees.length, `The fee may be typed on its own: ${named(fees)}. Reverse that entry first, or say the fee is separate`, 409)
  }
  const activeMatch = 'SELECT 1 FROM pt_match_postings WHERE active=1 AND journal_line_id IN (SELECT value FROM json_each(?))'
  requireThat(!await one(db, activeMatch, JSON.stringify(moved)), 'This entry is matched to a bank statement line; undo the match first', 409)
  const before = item.entry_id && item.status === 'posted' ? await withdrawn(db, by, item) : undo
  const fix = lines.length ? uid() : null
  if (fix) await assertOpen(db, item.event_date)
  await run(db, [...await allow(lines.map(l => l.accountId)), ...before, ...guards,
    guard("EXISTS (SELECT 1 FROM pt_journal_entries WHERE id=? AND revision=? AND status='posted' AND reversed_by_id IS NULL)", typed.id, typed.revision),
    guard('NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_items WHERE entry_id=? OR fee_entry_id=?)', typed.id, typed.id),
    guard(`NOT EXISTS (${activeMatch})`, JSON.stringify(moved)),
    ...(fix ? entryStatements({ id: fix, date: item.event_date, memo: `Stripe ${item.type.replace(/_/g, ' ')} ${item.id}: completes entry ${typed.number}`, sourceKind: 'bank', sourceId: item.id,
      preparedBy: by.email, preparedKind: by.kind === 'agent' ? 'agent' : by.kind === 'person' ? 'person' : 'import', lines }, by.email) : []),
    q("UPDATE pt_stripe_clearing_items SET status='adopted', reason='', entry_id=?, fee_entry_id=? WHERE id=? AND entry_id IS NULL", typed.id, fix, item.id), changed(),
    audit(who(by), 'stripe.item-same', 'stripe-item', item.id, { entryId: typed.id, correctionId: fix, feeIsSeparate, ...(follows ? { follows } : {}) })])
}

/** A refund follows the answer about its sale: the sale is that receipt, so the refund recorded against it is this refund. */
export async function followSale(db: D1Database, s: Data, item: Data): Promise<boolean> {
  if (item.entry_id && item.status !== 'posted') return false
  const answer = await saleAnswer(db, item)
  if (!answer?.same || !['refund', 'payment_refund'].includes(item.type)) return false
  const taken = new Set((await all(db, 'SELECT entry_id FROM pt_stripe_clearing_items WHERE entry_id IS NOT NULL')).map(r => r.entry_id))
  const recorded = (await refundsOf(db, answer.same)).filter(r => r.amount === -item.amount_cents && !taken.has(r.id))
  if (recorded.length !== 1) return false
  await standFor(db, s, item, recorded[0].id, { by: pantry('stripe'), allow: async () => [], follows: answer.sale.id })
  return true
}

/** Refunds Pantry booked before somebody recorded them, or before their sale was answered. */
export async function followBooked(db: D1Database) {
  const s = await one(db, 'SELECT * FROM pt_stripe WHERE id=1')
  if (!s) return
  for (const item of await all(db, `SELECT i.* FROM pt_stripe_clearing_items i WHERE i.account_id=? AND i.status='posted' AND i.type IN ('refund','payment_refund')
    AND EXISTS (SELECT 1 FROM pt_stripe_clearing_items c JOIN pt_audit d ON d.action='stripe.item-same' AND d.subject_kind='stripe-item' AND d.subject_id=c.id
      WHERE c.account_id=i.account_id AND c.payment_intent=i.payment_intent AND c.type IN ('charge','payment'))`, s.account_id)) {
    // A refund that cannot follow, such as one in a locked month, stays listed as booked twice.
    try { await followSale(db, s, item) } catch (error) { if (!(error instanceof Fault)) throw error }
  }
}
