// Money the books already hold when its payout arrives: a receipt or refund a
// billing tool sent, one Pantry's own Stripe connection recorded, or one entered
// by hand. The payout line takes that record as it is. When the record sits in
// another account the money moves to clearing, so nothing is counted twice.
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import { who } from '../access'
import type { Context } from '../context'
import { daysBetween, now, requireThat, uid, type Data } from '../core'
import { all, audit, guard, one, type Sql } from '../db'
import { entryStatements } from '../journal'
import type { Clearing } from './accounts'
import { refundIdentity, stripeId } from './refund-identity'
import { references, type PayoutLine } from './shape'

export type Held = { kind: 'receipt' | 'refund'; id: string; contactId: string; journalId: string; ledgerId: string; date: string; amount: number
  /** Invoices the money was for, also when a refund has since taken it off them. */
  invoices: string[]
  /** Processor IDs the record carries. */
  refs: string[]
  creditId?: string
  refundAccount?: string
  refundIntent?: string
  /** The day the billing tool gave it, when one sent it. */
  toolDate: string | null
  /** The Stripe payment Pantry's own connection recorded, with the fee it booked. */
  own: { intent: string; fee: number } | null }

const free = (journal: string) => `NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_items i WHERE i.entry_id = ${journal} OR i.fee_entry_id = ${journal})
  AND NOT EXISTS (SELECT 1 FROM pt_match_postings m JOIN pt_journal_lines l ON l.id = m.journal_line_id WHERE l.entry_id = ${journal} AND m.active = 1)`
/** A short or plain word, such as "deposit", is no processor ID. */
export const isId = (ref: string) => !!stripeId(ref) || ref.length >= 8 && /\d/.test(ref) && !/\s/.test(ref)
/** A billing tool may have sent a Stripe payment as stripe:ACCOUNT:ID. The record then carries that ID too, whole and exact. */
export const idsIn = (ref: string) => [ref, ...(/^stripe:[^:]+:(.+)$/.exec(ref)?.slice(1) ?? [])]
/** The same in SQL: whether a record's reference is, or ends in, one of these IDs, a list or a query. */
export const carries = (column: string, ids: string) => `(${column} IN (${ids}) OR ${column} GLOB 'stripe:?*:?*' AND substr(${column}, 8 + instr(substr(${column}, 8), ':')) IN (${ids}))`

/** Receipts and refunds no payout and no bank line has taken, for these invoices, processor IDs or record IDs. */
export async function readHeld(db: D1Database, refs: string[], invoiceIds: string[], ids: string[] = []): Promise<Held[]> {
  const params = [JSON.stringify(refs.filter(isId)), JSON.stringify(invoiceIds), JSON.stringify(ids)]
  const [receipts, refunds] = await Promise.all([
    // The amount is what moved in the account: in another currency that is the bank's figure, not the items' book amount.
    all(db, `SELECT p.id, p.contact_id, p.journal_id, p.payment_date AS day, COALESCE((SELECT SUM(x.debit_cents - x.credit_cents) FROM pt_journal_lines x WHERE x.entry_id = p.journal_id AND x.account_id = b.account_id), p.amount_cents) AS amount_cents, p.reference, b.account_id, s.payment_intent,
        CASE WHEN EXISTS (SELECT 1 FROM pt_journal_entries f WHERE f.id = s.fee_entry_id AND f.reversed_by_id IS NULL) THEN s.fee_cents ELSE 0 END AS own_fee,
        (SELECT json_group_array(DISTINCT a.target_id) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'invoice') AS invoices
      FROM pt_payments p JOIN pt_bank_accounts b ON b.id = p.bank_account_id LEFT JOIN pt_stripe_payments s ON s.payment_id = p.id
      WHERE p.direction = 'received' AND p.reversal_id IS NULL AND p.customer_deposit_id IS NULL AND ${free('p.journal_id')}
        AND (p.id IN (SELECT value FROM json_each(?3)) OR ${carries('p.reference', 'SELECT value FROM json_each(?1)')}
          OR p.id IN (SELECT source_id FROM pt_allocations WHERE source_kind = 'payment' AND target_kind = 'invoice' AND target_id IN (SELECT value FROM json_each(?2))))`, ...params),
    all(db, `SELECT r.id, r.customer_id AS contact_id, r.journal_id, r.refund_date AS day, COALESCE((SELECT SUM(x.credit_cents - x.debit_cents) FROM pt_journal_lines x WHERE x.entry_id = r.journal_id AND x.account_id = b.account_id), r.amount_cents) AS amount_cents, r.provider_id AS reference, b.account_id,
        c.id AS credit_id, r.provider_account AS refund_account, r.payment_intent AS refund_intent,
        (SELECT json_group_array(DISTINCT x.id) FROM (SELECT r.invoice_id AS id UNION SELECT credit_for FROM pt_invoices WHERE id = r.source_id
          UNION SELECT target_id FROM pt_allocations WHERE r.source_kind = 'payment' AND source_kind = 'payment' AND source_id = r.source_id AND target_kind = 'invoice') x WHERE x.id IS NOT NULL) AS invoices
      FROM pt_customer_refunds r JOIN pt_bank_accounts b ON b.id = r.bank_account_id JOIN pt_journal_entries e ON e.id = r.journal_id
      LEFT JOIN pt_invoices c ON r.source_kind = 'credit' AND c.id = r.source_id
      WHERE r.status = 'succeeded' AND e.reversed_by_id IS NULL AND ${free('r.journal_id')}
        AND (r.id IN (SELECT value FROM json_each(?3)) OR ${carries('r.provider_id', 'SELECT value FROM json_each(?1)')} OR r.invoice_id IN (SELECT value FROM json_each(?2))
          OR r.source_id IN (SELECT id FROM pt_invoices WHERE kind = 'credit' AND credit_for IN (SELECT value FROM json_each(?2)))
          OR r.source_id IN (SELECT source_id FROM pt_allocations WHERE source_kind = 'payment' AND target_kind = 'invoice' AND target_id IN (SELECT value FROM json_each(?2))))`, ...params)])
  if (!receipts.length && !refunds.length) return []
  const sent = new Map((await all(db, `SELECT json_extract(a.detail, '$.recordId') AS id, json_extract(a.detail, '$.entryDate') AS day FROM pt_record_revisions r JOIN pt_audit a ON a.id = r.revision
    WHERE r.subject_kind = 'sales-ledger' AND json_extract(a.detail, '$.recordKind') IN ('payment', 'refund') AND json_extract(a.detail, '$.recordId') IN (SELECT value FROM json_each(?))`,
  JSON.stringify([...receipts, ...refunds].map(r => r.id)))).map(r => [r.id as string, r.day as string]))
  const held = (kind: Held['kind']) => (r: Data): Held => ({ kind, id: r.id, contactId: r.contact_id, journalId: r.journal_id, ledgerId: r.account_id, date: r.day, amount: r.amount_cents, invoices: JSON.parse(r.invoices), refs: [...idsIn(r.reference ?? ''), r.payment_intent].filter(Boolean),
    creditId: r.credit_id ?? undefined, refundAccount: r.refund_account ?? undefined, refundIntent: r.refund_intent ?? undefined,
    toolDate: sent.get(r.id) ?? null, own: r.payment_intent ? { intent: r.payment_intent, fee: r.own_fee } : null })
  return [...receipts.map(held('receipt')), ...refunds.map(held('refund'))]
}

/** A tool and a processor can date one payment a few days apart. */
const NEAR_DAYS = 5
/** The record that is this line's money: held for the same sale, for the same amount, in clearing already or sent by a billing tool for about that day. */
export function sameMoney(held: Held[], kind: Held['kind'], line: PayoutLine, saleId: string, clearingLedger: string | null) {
  const apart = (h: Held) => Math.abs(daysBetween(h.toolDate ?? h.date, line.date))
  return held.filter(h => h.kind === kind && h.amount === Math.abs(line.gross) && h.invoices.includes(saleId) && (h.ledgerId === clearingLedger || h.toolDate && apart(h) <= NEAR_DAYS))
    .sort((a, b) => apart(a) - apart(b) || (a.id < b.id ? -1 : 1))
}

/** Takes a held record for a line of `signed` cents. What is left over, such as an exchange difference, goes to `accountId`. */
export function takeHeld(c: Context, clearing: Clearing, h: Held, line: { id: string; signed: number }, day: string, accountId: string | null = null): { entryId: string; differenceId?: string; day: string; statements: Sql[] } {
  const recorded = h.kind === 'receipt' ? h.amount : -h.amount, fee = h.own?.fee ?? 0, moves = new Map<string, number>()
  const put = (account: string, cents: number) => moves.set(account, (moves.get(account) ?? 0) + cents)
  put(clearing.ledgerId, line.signed - fee)
  put(h.ledgerId, fee - recorded)
  if (line.signed !== recorded) { requireThat(accountId, 'Give an account for the difference'); put(accountId, recorded - line.signed) }
  const fence = [guard(free('?1'), h.journalId), guard('EXISTS (SELECT 1 FROM pt_journal_entries WHERE id = ? AND reversed_by_id IS NULL)', h.journalId)]
  const lines = [...moves].filter(([, cents]) => cents).map(([account, cents]) => ({ accountId: account, debit: Math.max(cents, 0), credit: Math.max(-cents, 0), memo: `Payout line ${line.id}` }))
  if (!lines.length) return { entryId: h.journalId, day, statements: fence }
  const id = uid(), memo = `Payout line ${line.id} takes the recorded ${h.kind}`.slice(0, 500)
  return { entryId: h.journalId, differenceId: id, day, statements: [...fence,
    ...entryStatements({ id, date: day, memo, sourceKind: 'bank', sourceId: h.id, preparedBy: c.actor.email, preparedKind: 'agent', lines }, c.actor.email), audit(who(c.actor), 'journal.post', 'journal', id, { memo })] }
}

export const intentOf = (refs: string[]) => refundIdentity(refs).intent?.local ?? null

/** Holds only while these customers, or the customers of these invoices, have no newer receipt or refund. Read it before looking for held money:
 *  two calls that cannot see each other then never book the same money. */
export async function moneyFence(db: D1Database, of: string[]): Promise<Sql> {
  const customers = '(SELECT customer_id FROM pt_invoices WHERE id IN (SELECT value FROM json_each(?1)) UNION SELECT value FROM json_each(?1))', ids = JSON.stringify(of)
  const count = `(SELECT COUNT(*) FROM pt_payments WHERE direction = 'received' AND contact_id IN ${customers}) + (SELECT COUNT(*) FROM pt_customer_refunds WHERE customer_id IN ${customers})`
  return guard(`${count} = ?2`, ids, (await one(db, `SELECT ${count} AS n`, ids))!.n)
}

/** Refuses a payout while it is unclear which of its fees Pantry's own Stripe connection books. A fee billed too early would count twice. */
export async function ownFeesKnown(db: D1Database, lines: PayoutLine[]) {
  const charged = lines.filter(l => l.type === 'sale' && l.fee)
  if (!charged.length) return
  const rows = await all(db, `SELECT s.payment_intent, s.amount_cents, s.fee_entry_id, v.id, v.number FROM pt_stripe_payments s JOIN pt_invoices v ON v.id = s.invoice_id
    WHERE (s.status IN ('open', 'processing') AND EXISTS (SELECT 1 FROM pt_stripe WHERE id = 1) OR s.fee_entry_id IS NOT NULL) AND (v.id IN (SELECT value FROM json_each(?1)) OR v.number IN (SELECT value FROM json_each(?1)))`, JSON.stringify(references(charged)))
  const known = new Set(rows.map(r => r.payment_intent))
  for (const line of charged) {
    const intent = intentOf(line.refs), names = references([line])
    if (intent && known.has(intent)) continue
    const own = rows.filter(r => r.amount_cents === line.gross && (names.includes(r.id) || names.includes(r.number)))
    if (own.some(r => !r.payment_intent)) throw new ToolRefusal('books_conflict', 'A payment in this payout is still being recorded', { next: `Pantry’s Stripe connection has a card page or payment for ${own[0].number} that is not settled. Nothing was recorded. Send this payout again once it is.` })
    if (!intent && own.some(r => r.fee_entry_id)) throw new ToolRefusal('books_conflict', 'A line of this payout has no payment ID', { next: `Pantry’s Stripe connection already recorded a payment for ${own[0].number} with its fee. Nothing was recorded. Send line ${line.id} with its payment ID, pi_…, so the fee is not booked twice.` })
  }
}

/** Fees Pantry's own Stripe connection already booked, by line. It books each fee once, so a payout takes only the rest. */
export async function ownFees(db: D1Database, lines: PayoutLine[]): Promise<Map<string, number>> {
  const charged = lines.filter(l => l.type === 'sale' && intentOf(l.refs)), feeOf = new Map(charged.map(l => [intentOf(l.refs), l.fee]))
  if (!charged.length) return new Map()
  const rows = await all(db, `SELECT s.payment_intent, s.status, s.fee_cents, s.updated_at, e.id AS fee_entry FROM pt_stripe_payments s LEFT JOIN pt_journal_entries e ON e.id = s.fee_entry_id AND e.reversed_by_id IS NULL
    WHERE s.payment_intent IN (SELECT value FROM json_each(?))`, JSON.stringify(charged.map(l => intentOf(l.refs))))
  // For three days the connection still looks for a fee Stripe had not settled.
  const looking = new Date(Date.parse(now()) - 3 * 86400000).toISOString()
  requireThat(rows.every(r => r.fee_entry || !feeOf.get(r.payment_intent) || r.status !== 'processing' && !(r.status === 'succeeded' && r.updated_at > looking)), 'Pantry’s Stripe connection has not finished recording a payment in this payout', 409)
  const booked = new Map(rows.filter(r => r.fee_entry).map(r => [r.payment_intent, r.fee_cents as number]))
  return new Map(charged.flatMap(l => { const fee = booked.get(intentOf(l.refs)); return fee ? [[l.id, fee] as const] : [] }))
}
