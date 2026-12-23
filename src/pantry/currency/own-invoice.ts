// The invoice a customer abroad reads: every amount in the currency the sale was
// agreed in. The saved document names that currency, so an invoice saved before
// this, or made by a billing tool or a move, is still known to show the books'.
import { allocationPeriods } from '../allocation-dates'
import { moneyText, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { formatMoney, moneyForCurrency } from '../../money'
import type { InvoiceDocument } from '../invoice-pdf'
import { currencyDocument, foreignStanding, rateWords, settlements, type ForeignTotal } from './foreign'

export type Written = { currency: string; home: string; rate: { value: number; source: string }; memo: string
  lines: { description: string; qty: number; amount: number }[]; subtotal: number; tax: number; total: number }
type Parsed = { subtotal: number; tax: number; total: number; discounts: unknown[]; deposit: unknown; offer: unknown; lines: { description: string; qty: number; amount: number }[] }

/** The sale as agreed. A discount, deposit or early-payment offer is worked out in book money, so such a sale has none. */
export const writtenSale = (p: Parsed, memo: unknown, of: ForeignTotal): Written | undefined =>
  p.discounts.length || p.deposit || p.offer ? undefined
    : { currency: of.currency, home: of.home, rate: { value: of.rate.value, source: of.rate.source }, memo: String(memo ?? ''), subtotal: p.subtotal, tax: p.tax, total: p.total,
      lines: p.lines.map(({ description, qty, amount }) => ({ description, qty, amount })) }

/** Tax is due in the company's own currency, so an invoice that charges it says how much that is. */
export const homeTaxNote = (w: Written, taxName: string, homeTax: number) =>
  homeTax ? [`${taxName} in ${w.home}: ${formatMoney(homeTax)}, at ${rateWords(w.currency, w.rate.value, w.home)} (${w.rate.source}).`] : []

export type CustomerMoney = { text: (cents: number) => string; total: number; open: number | null; foreign: boolean }

/** What the customer owes, in the currency their invoice shows. `open` is null when that is not known. */
export async function customerMoney(db: D1Database, inv: Data, doc: InvoiceDocument): Promise<CustomerMoney> {
  if (!doc.currency) return { text: moneyText, total: inv.total_cents, open: inv.open_cents, foreign: false }
  const held = await currencyDocument(db, 'invoice', inv.id)
  requireThat(held?.currency === doc.currency, 'The invoice and its amount in another currency do not agree', 409)
  return { text: moneyForCurrency(doc.currency), total: held!.foreign_cents, open: (await foreignStanding(db, held!, inv)).foreign, foreign: true }
}

/** How much of what is no longer open was credited, in the currency the invoice shows. Payments took the rest. */
export async function creditedMoney(db: D1Database, inv: Data, foreign: boolean): Promise<number> {
  const credits = await all(db, `SELECT source_id, sum(amount_cents) AS amount FROM (${allocationPeriods('invoice')} AND a.target_id=?1)
    WHERE supported AND source_kind='credit' AND starts<=?2 AND ends>?2 GROUP BY source_id`, inv.id, '9999-12-31')
  if (!foreign) return credits.reduce((n, c) => n + c.amount, 0)
  return (await settlements(db, inv.id)).filter(e => credits.some(c => c.source_id === e.source_id)).reduce((n, e) => n + e.foreign_cents, 0)
}

/** What a payment settled on this invoice and what it leaves, in the currency the customer pays. `home` is the payment in book money. */
export async function paidMoney(db: D1Database, inv: Data, paymentId: string | null, home: number): Promise<{ paid: string; left: string }> {
  const held = await currencyDocument(db, 'invoice', inv.id)
  if (!held) return { paid: moneyText(home), left: moneyText(inv.open_cents) }
  const own = (await settlements(db, inv.id)).filter(e => e.source_id === paymentId), { foreign } = await foreignStanding(db, held, inv)
  requireThat(own.length && foreign !== null, 'How much this payment settled in the invoice’s own currency is not known, so no mail can name it', 409)
  const text = moneyForCurrency(held.currency)
  return { paid: text(own.reduce((n, e) => n + e.foreign_cents, 0)), left: text(foreign!) }
}

/** Whether the saved invoice shows another currency than the one the sale was agreed in. */
export async function showsWrongCurrency(db: D1Database, invoiceId: string) {
  return !!await one(db, `SELECT 1 FROM pt_currency_documents d LEFT JOIN pt_invoice_documents i ON i.invoice_id=d.target_id
    WHERE d.kind='invoice' AND d.target_id=? AND (i.document IS NULL OR json_extract(i.document,'$.currency') IS NOT d.currency)`, invoiceId)
}

/** Payments and credits against an invoice in another currency, each in that currency. The bank's own amounts stay in the books. */
export async function foreignHistory(db: D1Database, invoiceId: string) {
  const rows = await all(db, `SELECT p.payment_date AS day, 'payment' AS kind, p.id, '' AS number FROM pt_allocations a JOIN pt_payments p ON p.id=a.source_id AND a.source_kind='payment'
      WHERE a.target_kind='invoice' AND a.target_id=?1 AND p.reversal_id IS NULL
    UNION SELECT a.allocation_date, 'credit', c.id, c.number FROM pt_allocations a JOIN pt_invoices c ON c.id=a.source_id AND a.source_kind='credit'
      WHERE a.target_kind='invoice' AND a.target_id=?1 AND a.voided_by IS NULL ORDER BY 1, 3`, invoiceId)
  const events = await settlements(db, invoiceId)
  return rows.map(r => {
    const own = events.filter(e => e.source_id === r.id && (r.kind === 'payment' || e.day === r.day))
    return { day: r.day as string, foreign: own.length ? own.reduce((n, e) => n + e.foreign_cents, 0) : null, words: r.kind === 'credit' ? `Credit ${r.number}` : 'Payment received' }
  })
}
