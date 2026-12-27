// The entries one payout line makes, all through the processor's clearing account.
import { who } from '../access'
import type { Context } from '../context'
import { period, uid, type Data } from '../core'
import { audit, all, changed, one, q, type Sql } from '../db'
import { entry, entryStatements, reversalStatements, type Line } from '../journal'
import { allocationInsert, paymentStatements } from '../payables'
import { recordedRefund } from '../refunds/recorded'
import type { Clearing } from './accounts'
import { takeHeld } from './held'
import type { Target } from './match'
import { refundIdentity } from './refund-identity'
import { plain, type PayoutLine } from './shape'

/** Books a line on its own day, or on the first later day whose month is still open. */
export type Calendar = { on(...days: string[]): string }
export async function calendar(db: D1Database, fallback: string[]): Promise<Calendar> {
  const [locked, entity] = await Promise.all([all(db, "SELECT id FROM pt_periods WHERE status = 'locked'"), one(db, 'SELECT books_start FROM pt_entity WHERE id = 1')])
  const closed = new Set(locked.map(p => p.id))
  return { on(...days) {
    const earliest = [...days].sort().at(-1)!
    return [earliest, ...fallback].find(d => d >= earliest && d >= (entity?.books_start ?? '') && !closed.has(period(d))) ?? earliest
  } }
}

/** One balanced entry between clearing and another account. A positive amount goes into clearing. */
export function clearingEntry(c: Context, clearing: Clearing, day: string, amount: number, accountId: string, memo: string, sourceId: string | null) {
  const entryId = uid(), value = Math.abs(amount), into = amount > 0
  const lines: Line[] = [{ accountId: clearing.ledgerId, debit: into ? value : 0, credit: into ? 0 : value, memo }, { accountId, debit: into ? 0 : value, credit: into ? value : 0, memo }]
  return { entryId, statements: [...entryStatements({ id: entryId, date: day, memo, sourceKind: 'bank', sourceId, preparedBy: c.actor.email, preparedKind: 'agent', lines }, c.actor.email), audit(who(c.actor), 'journal.post', 'journal', entryId, { memo })] }
}

export type Posted = { entryId: string; differenceId?: string; day: string; paymentId?: string; statements: Sql[] }
/** `beside` names the payments written earlier in the same batch. */
type Place = { payoutId: string; clearing: Clearing; days: Calendar; beside?: string[] }

/** Money received or paid through clearing. `bill` was written earlier in the same batch. */
export async function clearingPayment(c: Context, clearing: Clearing, p: { direction: 'received' | 'paid'; contactId: string; day: string; amount: number; reference: string; memo: string; allocations: Data[]; newBill?: string; beside?: string[] }) {
  const { id, journalId, statements } = await paymentStatements(c.db, who(c.actor), { direction: p.direction, contactId: p.contactId, date: p.day, amount: plain(p.amount), bankAccountId: clearing.bankAccountId, reference: p.reference.slice(0, 80), memo: p.memo.slice(0, 500), allocations: p.allocations },
    { account: { id: clearing.bankAccountId, account_id: clearing.ledgerId }, beside: p.beside })
  return { entryId: journalId, paymentId: id, day: p.day, statements: p.newBill ? [...statements, allocationInsert(who(c.actor), id, 'bill', { targetId: p.newBill, amount: p.amount }, p.day)] : statements }
}

export async function postTarget(c: Context, { payoutId, clearing, days, beside }: Place, line: PayoutLine, target: Target): Promise<Posted> {
  if (target.kind === 'held') return takeHeld(c, clearing, target.held, { id: line.id, signed: line.gross }, days.on(line.date, target.held.date))
  if (target.kind === 'sale') {
    return clearingPayment(c, clearing, { direction: 'received', contactId: target.sale.customerId, day: days.on(line.date), amount: target.amount, reference: line.id, memo: `Payout ${payoutId} for ${target.sale.number}`,
      allocations: target.apply ? [{ targetId: target.sale.id, amount: plain(target.apply) }] : [], beside })
  }
  if (target.kind === 'bill') return clearingPayment(c, clearing, { direction: 'paid', contactId: target.bill.vendorId, day: days.on(line.date), amount: target.amount, reference: line.id, memo: `Payout ${payoutId} for ${target.bill.number}`, allocations: [{ targetId: target.bill.id, amount: plain(target.amount) }] })
  if (target.kind === 'refund') {
    // Money cannot go back before the credit or payment it comes from.
    const day = days.on(line.date, target.source.date)
    const refund = await recordedRefund(c.db, c.actor, { source: target.source, customerId: target.sale.customerId, invoiceId: target.sale.id, amount: target.amount, date: day, bankAccountId: clearing.bankAccountId, ledgerId: clearing.ledgerId, reason: `Refund ${line.id} in payout ${payoutId} for ${target.sale.number}` })
    return { entryId: refund.journalId, day, statements: refund.statements }
  }
  const day = days.on(line.date), won = target.kind === 'dispute_won'
  const entry = clearingEntry(c, clearing, day, won ? target.amount : -target.amount, clearing.disputesId, `${won ? 'Dispute won on' : 'Dispute opened on'} ${target.sale.number} · ${line.id}`, target.sale.id)
  return { ...entry, day, statements: [...entry.statements, ...(won ? closeDispute(target.dispute.lineId, entry.entryId) : [])] }
}

/** A dispute is over when its money came back, or when a person's decision settled it. */
export const closeDispute = (lineId: string, entryId: string): Sql[] => [
  q("UPDATE pt_stripe_clearing_items SET status = 'adopted', fee_entry_id = ? WHERE id = ? AND type = 'dispute' AND status = 'posted'", entryId, lineId), changed()]

/** A line whose entry was reversed is booked again. The entry booked beside it, such as an exchange cost or a move into clearing, goes back first. */
export async function undoDifference(c: Context, row: Data | undefined, day: string): Promise<Sql[]> {
  if (!row?.fee_entry_id || !row.reversed_by_id || row.type === 'dispute') return []
  const difference = await entry(c.db, row.fee_entry_id)
  return difference.reversed_by_id ? [] : (await reversalStatements(c.db, who(c.actor), difference, day, `Payout line ${row.id} is booked again`)).statements
}

/** One line, once. A line that waited keeps its row and takes its entry when it is settled, with the entry of any difference. */
export const lineRow = (key: string, payoutId: string, l: Pick<PayoutLine, 'id' | 'date' | 'gross' | 'fee'> & { type: string; refs?: string[] }, currency: string, posted: { entryId: string; differenceId?: string } | null, reason: string): Sql[] => {
  const identity = refundIdentity(l.refs ?? [])
  const sale = l.type === 'sale' ? identity.intent : undefined
  const refund = l.type === 'refund' ? identity : undefined
  return [q(`INSERT INTO pt_stripe_clearing_items (id, account_id, type, event_date, currency, amount_cents, net_cents, fee_cents, payment_intent, source_id, payout_id, status, reason, entry_id, fee_entry_id, seen_scan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'payout')
    ON CONFLICT (id) DO UPDATE SET status = excluded.status, reason = excluded.reason, entry_id = excluded.entry_id, fee_entry_id = excluded.fee_entry_id,
      payment_intent = excluded.payment_intent, source_id = excluded.source_id
    WHERE pt_stripe_clearing_items.account_id = excluded.account_id AND pt_stripe_clearing_items.payout_id = excluded.payout_id AND pt_stripe_clearing_items.amount_cents = excluded.amount_cents
      AND pt_stripe_clearing_items.type = excluded.type
      AND (pt_stripe_clearing_items.entry_id IS NULL OR EXISTS (SELECT 1 FROM pt_journal_entries e WHERE e.id = pt_stripe_clearing_items.entry_id AND e.reversed_by_id IS NOT NULL))`,
  l.id, key, l.type, l.date, currency.toLowerCase(), l.gross, l.gross - l.fee, l.fee, sale?.local ?? refund?.intent?.full ?? null,
  // The payment column holds the bare ID other records are found by. A sale's seller stays beside it.
  refund?.refund?.full ?? (sale?.account ? sale.full : null), payoutId, posted ? 'posted' : 'held', reason, posted?.entryId ?? null, posted?.differenceId ?? null), changed()]
}
