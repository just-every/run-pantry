// Money customers paid ahead that no invoice has taken yet. A deposit in another
// currency also keeps the amount the customer paid, so an invoice in the same
// currency takes exactly that part of it.
import { CurrencyRefusal, decimal, exchangeAccount, partOf, plainRate, settlementEvent, SETTLEMENT, share, type Rate } from '../currency/foreign'
import type { Data } from '../core'
import { all, audit, type AuditActor, type Sql } from '../db'
import type { Line } from '../journal'

export const DEPOSIT_CURRENCY = 'customer-deposit-currency'
export type DepositCurrency = { currency: string; foreign: number; home: number; rate: Rate }

export const depositCurrencyEvent = (by: AuditActor, id: string, c: DepositCurrency): Sql =>
  audit(by, 'customer-deposit.currency', DEPOSIT_CURRENCY, id, { currency: c.currency, foreign_cents: c.foreign, home_cents: c.home, rate: c.rate.value, rateSource: c.rate.source })

export type Held = { depositId: string; customer: string; date: string; reference: string; remaining: number; currency?: string; foreignRemaining?: number; rate?: string }

/** What is still held at the end of a day, by deposit. */
export async function heldDeposits(db: D1Database, asOf: string, id: string | null = null): Promise<Held[]> {
  const live = `a.deposit_id=d.id AND a.date<=?1 AND (p.reversal_id IS NULL OR (SELECT entry_date FROM pt_journal_entries WHERE id=p.reversal_id)>?1)`
  const rows = await all(db, `SELECT * FROM (SELECT d.id, c.name AS customer, d.date, d.reference, d.created_at,
      d.amount_cents-COALESCE((SELECT SUM(a.amount_cents) FROM pt_customer_deposit_applications a JOIN pt_payments p ON p.id=a.payment_id WHERE ${live}),0) AS remaining,
      json_extract(v.detail,'$.currency') AS currency, json_extract(v.detail,'$.rate') AS rate,
      json_extract(v.detail,'$.foreign_cents')-COALESCE((SELECT SUM(json_extract(s.detail,'$.foreign_cents')) FROM pt_customer_deposit_applications a JOIN pt_payments p ON p.id=a.payment_id
        JOIN pt_record_revisions sr ON sr.subject_kind='${SETTLEMENT}' AND sr.subject_id=a.invoice_id||':'||a.payment_id JOIN pt_audit s ON s.id=sr.revision WHERE ${live}),0) AS foreign_remaining
    FROM pt_customer_deposits d JOIN pt_contacts c ON c.id=d.customer_id JOIN pt_journal_entries e ON e.id=d.journal_id
      LEFT JOIN pt_record_revisions vr ON vr.subject_kind='${DEPOSIT_CURRENCY}' AND vr.subject_id=d.id LEFT JOIN pt_audit v ON v.id=vr.revision
    WHERE d.date<=?1 AND (?2 IS NULL OR d.id=?2) AND (e.reversed_by_id IS NULL OR (SELECT entry_date FROM pt_journal_entries WHERE id=e.reversed_by_id)>?1))
    WHERE remaining>0 ORDER BY date,created_at,id`, asOf, id)
  return rows.map(r => ({ depositId: r.id, customer: r.customer, date: r.date, reference: r.reference, remaining: r.remaining,
    ...(r.currency ? { currency: r.currency, foreignRemaining: r.foreign_remaining, rate: plainRate(r.rate) } : {}) }))
}

/** What customers paid ahead in other currencies, by deposit. */
export const depositCurrencies = (db: D1Database) => all<{ id: string; currency: string; foreign_cents: number }>(db, `SELECT r.subject_id AS id, json_extract(a.detail,'$.currency') AS currency, json_extract(a.detail,'$.foreign_cents') AS foreign_cents
  FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision WHERE r.subject_kind='${DEPOSIT_CURRENCY}'`)

/** How a deposit in another currency meets an invoice in the same one: each gives up its own book amount, and the difference is an exchange gain or loss. */
export type DepositExchange = { deposit: number; invoice: number; lines: Line[]; settled: (by: AuditActor, payment: string) => Sql }

export async function depositExchange(db: D1Database, held: Held, inv: Data, doc: Data, foreign: number, day: string, accountId?: string): Promise<DepositExchange> {
  if (foreign > held.foreignRemaining!) throw new CurrencyRefusal('more_than_held', 'The deposit has less left than this amount.', 'Read what is held under depositsHeld in pantry.receivables.aging, and apply no more than that.')
  const part = await partOf(db, doc, inv, foreign), deposit = share(held.remaining, foreign, held.foreignRemaining!), gain = deposit - part.home
  const account = gain ? await exchangeAccount(db, accountId) : null
  const rate = { value: Math.round(Number(held.rate) * 1e8), source: 'The rate the deposit arrived at' }
  return { deposit, invoice: part.home,
    lines: gain ? [{ accountId: account!, debit: Math.max(0, -gain), credit: Math.max(0, gain), memo: `Exchange ${gain > 0 ? 'gain' : 'loss'} · ${doc.currency} ${decimal(foreign)}` }] : [],
    settled: (by, payment) => settlementEvent(by, { target: inv.id, sourceKind: 'payment', source: payment, day, currency: doc.currency, foreign, home: part.home, gain, rate, accountId: account }) }
}
