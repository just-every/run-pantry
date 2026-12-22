// A refund the customer already has back, however it was sent. The update fires
// the native availability and credit cash cap triggers. No approval is
// manufactured or consumed, and there is no provider branch.
import { who, type Actor } from '../access'
import { now, uid } from '../core'
import { audit, changed, q, type AuditActor, type Sql } from '../db'
import type { Line } from '../journal'
import { refundJournal } from './posting'

export type RecordedRefund = {
  source: { kind: 'credit' | 'payment'; id: string }; customerId: string; invoiceId: string | null
  amount: number; date: string; bankAccountId: string; reason: string
  /** The account's ledger account, when the same batch opens it. */
  ledgerId?: string
  /** For a refund in another currency: what the bank moved and the difference lines. */
  exchange?: { bank: number; lines: Line[] }
}

export async function recordedRefund(db: D1Database, actor: Actor | AuditActor, r: RecordedRefund): Promise<{ id: string; journalId: string; statements: Sql[] }> {
  const id = uid(), journalId = uid()
  return { id, journalId, statements: [
    q(`INSERT INTO pt_customer_refunds (id,source_kind,source_id,customer_id,invoice_id,payment_id,amount_cents,
      refund_date,bank_account_id,method,reason,status,revision,prepared_by,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,'recorded',?,'draft',?,?,?,?)`,
    id, r.source.kind, r.source.id, r.customerId, r.invoiceId, r.source.kind === 'payment' ? r.source.id : null, r.amount, r.date, r.bankAccountId, r.reason, uid(), actor.email, now(), now()),
    ...await refundJournal(db, { id, customer_id: r.customerId, amount_cents: r.amount, refund_date: r.date, bank_account_id: r.bankAccountId, bank_ledger_id: r.ledgerId, reason: r.reason }, journalId, actor.email, actor.kind === 'system' ? 'import' : 'agent', r.exchange),
    q("UPDATE pt_customer_refunds SET status='succeeded',journal_id=?,revision=? WHERE id=? AND status='draft'", journalId, uid(), id),
    changed(), audit(who(actor), 'customer-refund.outcome', 'customer-refund', id, { status: 'succeeded', journalId, method: 'recorded' })] }
}
