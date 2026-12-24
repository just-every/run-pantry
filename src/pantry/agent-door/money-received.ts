// What customers paid between two days, by the day it arrived. Refunds, fees and
// sales without an invoice keep figures of their own, and beside them stands what
// the bank shows that the books do not, and the days no statement covers.
import { requireThat, type Data } from '../core'
import { exchanged, moneyInEvidence } from '../missing-costs'
import { settlements } from '../currency/foreign'
import { depositCurrencies } from '../customer-deposits/held'
import { all, one } from '../db'
import { matchedPostings } from '../deposit-evidence'
import { requireEntity } from '../settings'
import { missingGrants, reads } from './read-grants'
import { day, id, schema } from './tools'

const LISTED = 200
type Kind = 'payment' | 'deposit' | 'sale-without-invoice' | 'refund' | 'payment-reversed' | 'deposit-reversed' | 'sale-reversed'
type Move = { id: string; kind: Kind; date: string; customer: string | null; currency: string; amount: number; inBook: number; fee?: number; reference?: string; invoices?: string[] }

const back = (journal: string) => `(SELECT x.entry_date FROM pt_journal_entries x WHERE x.id = ${journal})`
/** What the entry put into its bank account, and what it says was kept as a fee. An exchange difference is no fee. */
const banked = (journal: string, account: string, sign = '') => `(SELECT ${sign}SUM(l.debit_cents - l.credit_cents) FROM pt_journal_lines l WHERE l.entry_id = ${journal} AND l.account_id = ${account}) AS bank,
  (SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id AND a.type = 'expense' WHERE l.entry_id = ${journal} AND NOT ${exchanged('l')}) AS fee`

/** A deposit is counted on the day it arrived, so a payment taken from one is not. */
const CAME = `SELECT 'payment' AS kind, p.id, p.payment_date AS day, ${back('p.reversal_id')} AS back, c.name AS customer, p.amount_cents AS cents, p.reference, p.journal_id, ${banked('p.journal_id', 'b.account_id')},
    (SELECT json_group_array(DISTINCT i.number) FROM pt_allocations a JOIN pt_invoices i ON i.id = a.target_id WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'invoice' AND a.voided_by IS NULL) AS invoices
  FROM pt_payments p JOIN pt_contacts c ON c.id = p.contact_id JOIN pt_bank_accounts b ON b.id = p.bank_account_id WHERE p.direction = 'received' AND p.customer_deposit_id IS NULL
  UNION ALL SELECT 'deposit', d.id, d.date, ${back('e.reversed_by_id')}, c.name, d.amount_cents, d.reference, d.journal_id, ${banked('d.journal_id', 'b.account_id')}, '[]'
  FROM pt_customer_deposits d JOIN pt_contacts c ON c.id = d.customer_id JOIN pt_bank_accounts b ON b.id = d.bank_account_id JOIN pt_journal_entries e ON e.id = d.journal_id
  UNION ALL SELECT 'sale-without-invoice', s.id, s.sale_date, ${back('e.reversed_by_id')}, c.name, s.total_cents, s.reference, s.journal_id, s.total_cents, 0, '[]'
  FROM pt_sales_receipts s LEFT JOIN pt_contacts c ON c.id = s.customer_id JOIN pt_journal_entries e ON e.id = s.journal_id`

/** Fees the books show beside the money itself: added when the bank line was matched, or booked with a Stripe payment. */
const LATER_FEES = `SELECT e.id, SUM(j.credit_cents - j.debit_cents) AS cents ${matchedPostings}
    JOIN pt_match_created_entries x ON x.match_id = m.id AND x.entry_id = j.entry_id AND x.payment_id IS NULL JOIN pt_journal_entries e ON e.id = x.entry_id AND e.status = 'posted' AND e.reversed_by_id IS NULL
    WHERE l.id = (SELECT MIN(o.bank_line_id) FROM pt_match_bank_lines o WHERE o.match_id = m.id AND o.active = 1) AND l.amount_cents > 0 AND e.entry_date BETWEEN ?1 AND ?2
      AND EXISTS (SELECT 1 FROM pt_journal_lines k JOIN pt_accounts a ON a.id = k.account_id AND a.type = 'expense' WHERE k.entry_id = e.id AND k.debit_cents > 0)
      AND EXISTS (SELECT 1 FROM pt_match_postings own JOIN pt_journal_lines ol ON ol.id = own.journal_line_id WHERE own.match_id = m.id AND own.active = 1 AND ol.entry_id IN (
        SELECT journal_id FROM pt_payments WHERE direction = 'received' UNION SELECT journal_id FROM pt_customer_deposits UNION SELECT journal_id FROM pt_sales_deposits))
    GROUP BY e.id HAVING cents > 0
  UNION SELECT e.id, s.fee_cents FROM pt_stripe_payments s JOIN pt_journal_entries e ON e.id = s.fee_entry_id WHERE e.status = 'posted' AND e.reversed_by_id IS NULL AND s.fee_cents > 0 AND e.entry_date BETWEEN ?1 AND ?2`

/** Money booked straight from a bank account to income: a cash sale typed as an entry, a card sale nobody invoiced, or interest. The books do not say which. */
const STRAIGHT = `SELECT COUNT(DISTINCT e.id) AS count, COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS amount FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id = e.id JOIN pt_accounts a ON a.id = l.account_id AND a.type = 'asset' AND a.subtype = 'bank'
  WHERE e.status = 'posted' AND e.reverses_id IS NULL AND e.reversed_by_id IS NULL AND e.source_kind <> 'opening' AND e.entry_date BETWEEN ? AND ?
    AND EXISTS (SELECT 1 FROM pt_journal_lines k JOIN pt_accounts i ON i.id = k.account_id AND i.type = 'income' WHERE k.entry_id = e.id AND k.credit_cents > k.debit_cents AND NOT ${exchanged('k')})
    AND (SELECT SUM(b.debit_cents - b.credit_cents) FROM pt_journal_lines b JOIN pt_accounts x ON x.id = b.account_id AND x.type = 'asset' AND x.subtype = 'bank' WHERE b.entry_id = e.id) > 0
    AND e.id NOT IN (SELECT journal_id FROM pt_payments UNION SELECT journal_id FROM pt_customer_deposits UNION SELECT journal_id FROM pt_sales_receipts)`

const sum = <T>(rows: T[], of: (row: T) => number) => rows.reduce((n, r) => n + of(r), 0)
const several = (n: number, one: string, many: string) => n === 1 ? `1 ${one}` : `${n} ${many}`

export async function moneyReceived(db: D1Database, from: string, to: string, granted: readonly string[]) {
  requireThat(from <= to, 'receivedFrom is on or before asOf')
  const { book_currency: book, books_start: start } = await requireEntity(db)
  const [money, refunds, later, straight, settled, held, bank] = await Promise.all([
    all(db, `SELECT * FROM (${CAME}) WHERE day BETWEEN ?1 AND ?2 OR back BETWEEN ?1 AND ?2 ORDER BY day, id`, from, to),
    all(db, `SELECT * FROM (SELECT r.id, r.refund_date AS day, c.name AS customer, r.amount_cents AS cents, ${banked('r.journal_id', 'b.account_id', '-')}
        FROM pt_customer_refunds r JOIN pt_contacts c ON c.id = r.customer_id JOIN pt_bank_accounts b ON b.id = r.bank_account_id WHERE r.status = 'succeeded' AND r.refund_date BETWEEN ?1 AND ?2
      UNION ALL SELECT r.id, r.refund_date, c.name, r.amount_cents, r.amount_cents, 0
        FROM pt_invoice_refunds r JOIN pt_invoices i ON i.id = r.invoice_id JOIN pt_contacts c ON c.id = i.customer_id WHERE r.status = 'recorded' AND r.refund_date BETWEEN ?1 AND ?2) ORDER BY day, id`, from, to),
    all<{ id: string; cents: number }>(db, LATER_FEES, from, to), one<{ count: number; amount: number }>(db, STRAIGHT, from, to), settlements(db), depositCurrencies(db), moneyInEvidence(db, { from, to }),
  ])
  // What the customer paid in their own currency. One payment can settle several invoices.
  const abroad = new Map<string, { currency: string; amount: number }>(held.map(d => [d.id, { currency: d.currency, amount: d.foreign_cents }]))
  for (const e of settled) {
    if (e.source_kind === 'credit' && !e.refund_id) continue
    const key = e.refund_id ?? e.source_id
    abroad.set(key, { currency: e.currency, amount: (abroad.get(key)?.amount ?? 0) + e.foreign_cents })
  }
  // Before a fee, in the books' currency. A refund's fee left the bank on top of what the customer got.
  const move = (r: Data, kind: Kind, date: string): Move => {
    const other = abroad.get(r.id)
    return { id: r.id, kind, date, customer: r.customer, ...(other ?? { currency: book, amount: r.cents }), inBook: other ? kind === 'refund' ? r.bank - r.fee : r.bank + r.fee : r.cents }
  }
  const within = (d: string | null) => !!d && d >= from && d <= to
  const came = money.filter(r => within(r.day) && !within(r.back)), both = money.filter(r => within(r.day) && within(r.back))
  const received = came.map((r): Move => ({ ...move(r, r.kind, r.day), ...(r.fee ? { fee: r.fee } : {}), reference: r.reference, ...(r.kind === 'payment' ? { invoices: JSON.parse(r.invoices) as string[] } : {}) }))
  const givenBack = [...refunds.map((r): Move => ({ ...move(r, 'refund', r.day), ...(r.fee ? { fee: r.fee } : {}) })),
    ...money.filter(r => within(r.back) && !within(r.day)).map(r => move(r, r.kind === 'sale-without-invoice' ? 'sale-reversed' : r.kind + '-reversed' as Kind, r.back))].sort((a, b) => a.date.localeCompare(b.date))
  const currencies = [...new Set([...received, ...givenBack].map(r => r.currency))].sort().map(currency => {
    const [inn, out] = [received, givenBack].map(rows => rows.filter(r => r.currency === currency))
    return { currency, received: sum(inn, r => r.amount), receivedInBook: sum(inn, r => r.inBook), givenBack: sum(out, r => r.amount), givenBackInBook: sum(out, r => r.inBook) }
  })
  const kind = (k: Kind) => sum(received.filter(r => r.kind === k), r => r.inBook)
  const more = { received: Math.max(0, received.length - LISTED), givenBack: Math.max(0, givenBack.length - LISTED) }
  const next = [...(from < start ? [`The books start on ${start}. Money that arrived before then is in the old books and not here.`] : []),
    ...(!bank.accounts ? ['No bank account is set up here, so no statement can show what is missing.'] : []),
    ...(bank.notInBooks.count ? [`The bank also shows ${several(bank.notInBooks.count, 'payment', 'payments')} in on these days that the books do not hold. That money is in no total here and may not be from a customer. Find out what it is, then record or match it.`] : []),
    ...(bank.noStatement.length ? ['No statement covers the days in noStatement for every bank account, so money that arrived then can be missing here. Load the bank’s file before you call this complete.'] : []),
    ...(straight!.count ? ['straightToIncome went from a bank account to income with no invoice or sales receipt: a cash or card sale entered that way, or interest. It is in no total here, so name it beside them.'] : []),
    ...(both.length ? ['reversedSameDays was recorded and taken back within these days, so it is in no total: a mistake put right, or a payment the bank returned.'] : [])]
  return { count: received.length + givenBack.length, result: {
    from, to, currencies, payments: kind('payment'), deposits: kind('deposit'), salesWithoutInvoice: kind('sale-without-invoice'),
    receivedTotal: sum(received, r => r.inBook), givenBackTotal: sum(givenBack, r => r.inBook), feesKept: sum(came, r => r.fee) + sum(refunds, r => r.fee) + sum(later, r => r.cents),
    ...(both.length ? { reversedSameDays: { count: both.length, amount: sum(both, r => move(r, r.kind, r.day).inBook) } } : {}),
    ...(straight!.count ? { straightToIncome: straight! } : {}),
    ...(bank.notInBooks.count ? { notInBooks: bank.notInBooks } : {}), ...(bank.noStatement.length ? { noStatement: bank.noStatement } : {}),
    ...(granted.includes(reads.payment.scope) ? { received: received.slice(0, LISTED), ...(granted.includes(reads.refund.scope) ? { givenBack: givenBack.slice(0, LISTED) } : {}), ...(more.received || more.givenBack ? { more } : {}) } : {}), ...missingGrants(granted, ['payment', 'refund']),
    next: next.join(' ') || null,
  } }
}

const amount = { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }, count = { type: 'integer', minimum: 0 }, text = { type: 'string' }
const row = { id, date: day, customer: { type: ['string', 'null'] }, currency: text, amount, inBook: amount, fee: amount }
const needed = ['id', 'kind', 'date', 'customer', 'currency', 'amount', 'inBook']
export const moneyReceivedSchema = schema({
  from: day, to: day, currencies: { type: 'array', items: schema({ currency: text, received: amount, receivedInBook: amount, givenBack: amount, givenBackInBook: amount }) },
  payments: amount, deposits: amount, salesWithoutInvoice: amount, receivedTotal: amount, givenBackTotal: amount, feesKept: amount,
  reversedSameDays: schema({ count, amount }), straightToIncome: schema({ count, amount }), notInBooks: schema({ count, amount }), noStatement: { type: 'array', items: schema({ from: day, to: day }) },
  received: { type: 'array', items: schema({ ...row, kind: { enum: ['payment', 'deposit', 'sale-without-invoice'] }, reference: text, invoices: { type: 'array', items: text } }, [...needed, 'reference']) },
  givenBack: { type: 'array', items: schema({ ...row, kind: { enum: ['refund', 'payment-reversed', 'deposit-reversed', 'sale-reversed'] } }, needed) },
  more: schema({ received: count, givenBack: count }), missingGrants: { type: 'array', items: schema({ scope: text, for: text }) }, next: { type: ['string', 'null'] },
}, ['from', 'to', 'currencies', 'payments', 'deposits', 'salesWithoutInvoice', 'receivedTotal', 'givenBackTotal', 'feesKept', 'next'])
