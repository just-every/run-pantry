// Finds the sale, refund or bill each payout line belongs to. A line is matched
// by a reference, never by its amount alone: a same-amount record is only named
// as a candidate. What does not fit is returned with the reason and what is missing.
import type { Data } from '../core'
import { all } from '../db'
import { plain, type PayoutLine } from './shape'

type Credit = { id: string; number: string; date: string; available: number; invoiceId: string }
type Money = { paymentId: string; date: string; left: number }
export type Sale = { id: string; number: string; customerId: string; date: string; total: number; open: number
  /** How much of the total credits settled before the customer's own money for it was recorded. */
  credited: number
  /** Card and bank money applied to it, less what already went back. Refunds against a credit cannot pass it. */
  returnable: number
  /** Customer money received for it that no invoice uses. */
  onAccount: Money[] }
export type Bill = { id: string; number: string; vendorId: string; date: string; open: number }
export type Dispute = { lineId: string; amount: number; invoiceId: string }

/** What a line settles. Amounts are positive. */
export type Target =
  | { kind: 'sale'; sale: Sale; apply: number; amount: number }
  | { kind: 'refund'; sale: Sale; source: { kind: 'credit' | 'payment'; id: string; number: string; date: string }; amount: number }
  | { kind: 'bill'; bill: Bill; amount: number }
  | { kind: 'dispute'; sale: Sale; amount: number }
  | { kind: 'dispute_won'; dispute: Dispute; sale: Sale; amount: number }
export type Outcome = { line: PayoutLine } & ({ target: Target } | { waits: string })

const live = "a.voided_by IS NULL AND (a.source_kind <> 'payment' OR (SELECT reversal_id FROM pt_payments WHERE id = a.source_id) IS NULL)"
const RETURNED = "('approved', 'pending', 'succeeded')"

export class Books {
  sales = new Map<string, Sale>()
  credits: Credit[] = []
  bills: Bill[] = []
  disputes: Dispute[] = []
  private named = new Map<string, { sale: Set<string>; credit: Set<string>; bill: Set<string> }>()

  /** Reads every record these references could name, in a few queries however many lines there are. */
  static async read(db: D1Database, refs: string[], also: { invoices?: string[]; credits?: string[]; bills?: string[] } = {}) {
    const books = new Books(), wanted = JSON.stringify([...new Set(refs)])
    // Inside a memo only an ID-like reference counts, as a whole word.
    const hits = await all(db, `SELECT i.id, i.kind, i.credit_for, t.value AS ref FROM json_each(?1) t JOIN pt_invoices i ON i.number = t.value OR i.id = t.value
        OR (length(t.value) >= 8 AND t.value GLOB '*[0-9]*' AND t.value NOT GLOB '*[ ]*' AND instr(' ' || i.memo || ' ', ' ' || t.value || ' ') > 0) WHERE i.status = 'issued' AND i.void_date IS NULL
      UNION ALL SELECT b.id, 'bill', NULL, t.value FROM json_each(?1) t JOIN pt_bills b ON b.reference = t.value OR b.id = t.value WHERE b.status = 'posted'
      UNION ALL SELECT id, kind, credit_for, id FROM pt_invoices WHERE status = 'issued' AND void_date IS NULL AND id IN (SELECT value FROM json_each(?2))
      UNION ALL SELECT id, 'bill', NULL, id FROM pt_bills WHERE status = 'posted' AND id IN (SELECT value FROM json_each(?3))`,
    wanted, JSON.stringify([...also.invoices ?? [], ...also.credits ?? []]), JSON.stringify(also.bills ?? []))
    for (const hit of hits) {
      const entry = books.named.get(hit.ref) ?? { sale: new Set(), credit: new Set(), bill: new Set() }
      entry[hit.kind === 'credit' ? 'credit' : hit.kind === 'bill' ? 'bill' : 'sale'].add(hit.id)
      books.named.set(hit.ref, entry)
    }
    const invoiceIds = JSON.stringify([...new Set(hits.filter(h => h.kind !== 'bill').map(h => h.kind === 'credit' ? h.credit_for : h.id))])
    const [invoices, credits, money, bills, disputes] = await Promise.all([
      all(db, `SELECT i.id, i.number, i.customer_id, i.issue_date, i.total_cents,
        i.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.target_kind = 'invoice' AND a.target_id = i.id AND ${live}), 0) AS open_cents,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'credit' AND a.target_kind = 'invoice' AND a.target_id = i.id AND a.voided_by IS NULL), 0) AS credited,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.target_kind = 'invoice' AND a.target_id = i.id AND ${live}), 0)
          - COALESCE((SELECT SUM(r.amount_cents) FROM pt_customer_refunds r JOIN pt_invoices c ON c.id = r.source_id WHERE r.source_kind = 'credit' AND c.credit_for = i.id AND r.status IN ${RETURNED}), 0)
          - COALESCE((SELECT SUM(amount_cents) FROM pt_invoice_refunds WHERE invoice_id = i.id AND status IN ('approved', 'recorded')), 0) AS returnable
        FROM pt_invoices i WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.id IN (SELECT value FROM json_each(?))`, invoiceIds),
      all(db, `SELECT c.id, c.number, c.issue_date, c.credit_for, c.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'credit' AND a.source_id = c.id AND a.voided_by IS NULL), 0)
          - COALESCE((SELECT SUM(amount_cents) FROM pt_customer_refunds WHERE source_kind = 'credit' AND source_id = c.id AND status IN ${RETURNED}), 0) AS available
        FROM pt_invoices c WHERE c.kind = 'credit' AND c.status = 'issued' AND c.void_date IS NULL AND c.early_reversal_id IS NULL AND c.credit_for IN (SELECT value FROM json_each(?)) ORDER BY c.issue_date, c.id`, invoiceIds),
      // A payment names its sale in its memo even when a credit left nothing to apply it to.
      all(db, `SELECT p.id, p.payment_date, i.id AS invoice_id, p.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.voided_by IS NULL), 0) AS extra_cents,
        p.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.voided_by IS NULL), 0)
          - COALESCE((SELECT SUM(amount_cents) FROM pt_customer_refunds WHERE source_kind = 'payment' AND source_id = p.id AND status IN ${RETURNED}), 0) AS left_cents
        FROM pt_payments p JOIN json_each(?) t JOIN pt_invoices i ON i.id = t.value WHERE p.direction = 'received' AND p.reversal_id IS NULL AND p.customer_deposit_id IS NULL AND p.contact_id = i.customer_id
          AND (EXISTS (SELECT 1 FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.target_id = i.id AND a.voided_by IS NULL) OR p.memo LIKE '% for ' || i.number)`, invoiceIds),
      all(db, `SELECT b.id, b.reference, b.vendor_id, b.bill_date, b.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.target_kind = 'bill' AND a.target_id = b.id AND ${live}), 0) AS open_cents
        FROM pt_bills b WHERE b.id IN (SELECT value FROM json_each(?))`, JSON.stringify(hits.filter(h => h.kind === 'bill').map(h => h.id))),
      all(db, `SELECT d.id, d.amount_cents, e.source_id FROM pt_stripe_clearing_items d JOIN pt_journal_entries e ON e.id = d.entry_id
        WHERE d.type = 'dispute' AND d.status = 'posted' AND e.reversed_by_id IS NULL AND e.source_id IN (SELECT value FROM json_each(?))`, invoiceIds),
    ])
    for (const i of invoices) books.sales.set(i.id, { id: i.id, number: i.number, customerId: i.customer_id, date: i.issue_date, total: i.total_cents, open: i.open_cents, credited: Math.max(0, i.credited - money.filter(m => m.invoice_id === i.id).reduce((n, m) => n + m.extra_cents, 0)), returnable: i.returnable,
      onAccount: money.filter(m => m.invoice_id === i.id && m.left_cents > 0).map(m => ({ paymentId: m.id, date: m.payment_date, left: m.left_cents })) })
    books.credits = credits.map(c => ({ id: c.id, number: c.number, date: c.issue_date, available: c.available, invoiceId: c.credit_for }))
    books.bills = bills.map(b => ({ id: b.id, number: b.reference, vendorId: b.vendor_id, date: b.bill_date, open: b.open_cents }))
    books.disputes = disputes.map(d => ({ lineId: d.id, amount: -d.amount_cents, invoiceId: d.source_id }))
    return books
  }

  private ids(kind: 'sale' | 'credit' | 'bill', refs: string[]) { return [...new Set(refs.flatMap(ref => [...this.named.get(ref)?.[kind] ?? []]))] }

  /** The one sale a line names. A word in the description counts only when the amount agrees too. */
  private saleFor(line: PayoutLine): Sale | string {
    const own = [...new Set([...this.ids('sale', line.refs), ...this.ids('credit', line.refs).map(id => this.credits.find(c => c.id === id)?.invoiceId ?? '')])].flatMap(id => this.sales.get(id) ?? [])
    const said = this.ids('sale', words(line)).flatMap(id => this.sales.get(id) ?? []), agrees = said.filter(s => [s.total, s.open].includes(Math.abs(line.gross)))
    const found = own.length ? own : agrees.length || !line.paid ? agrees : said
    if (found.length === 1) return found[0]
    if (!found.length && said.length) return `Its description names ${said.map(s => `${s.number} with ${plain(s.open)} open`).join(', ')}, and this line is ${plain(Math.abs(line.gross))}. Settle it with pantry.payout.resolve.`
    if (found.length) return `It names more than one sale: ${found.map(s => s.number).join(', ')}. Choose one with pantry.payout.resolve.`
    const first = line.refs[0]
    return `Missing: its sale. ${first ? 'No invoice in the books has the number or memo reference ' + line.refs.slice(0, 3).join(', ') : 'The line carries no reference'}.`
  }

  match(line: PayoutLine): Outcome {
    const waits = (reason: string): Outcome => ({ line, waits: reason }), amount = Math.abs(line.gross)
    const paid = line.paid ? ` The customer paid in ${line.paid.currency}${line.paid.amount ? ' ' + line.paid.amount : ''}.` : ''
    if (line.type === 'fee') return waits('The fee waits for its bill.')
    if (line.type === 'other') return this.billFor(line, amount) ?? waits(`Missing: what this is. The processor calls it “${line.description || 'other'}”. Settle it with pantry.payout.resolve.`)
    const sale = this.saleFor(line)
    if (typeof sale === 'string') return waits(sale + paid)
    if (line.type === 'sale') return this.sale(line, sale, amount, paid)
    if (line.type === 'refund') return this.refund(line, sale, amount, paid)
    if (line.type === 'dispute') return { line, target: { kind: 'dispute', sale, amount } }
    const dispute = this.disputes.find(d => d.invoiceId === sale.id && d.amount === amount)
    return dispute ? { line, target: { kind: 'dispute_won', dispute, sale, amount } } : waits(`Missing: the dispute it returns. No open dispute of ${plain(amount)} is recorded for ${sale.number}.`)
  }

  private sale(line: PayoutLine, sale: Sale, amount: number, paid: string): Outcome {
    if (paid && amount !== sale.open && amount !== sale.total) return { line, waits: `${sale.number} has ${plain(sale.open)} open and this settled as ${plain(amount)}.${paid} Give the invoice and an account for the exchange difference to pantry.payout.resolve.` }
    // A credit issued before the money was recorded already lowered what is open. The rest waits on the customer's account for the refund.
    if (amount <= sale.open + sale.credited) return { line, target: { kind: 'sale', sale, apply: Math.min(amount, sale.open), amount } }
    return { line, waits: sale.open === 0 ? `${sale.number} is already paid. Check for a second payment, or a receipt recorded for the same money.` : `${sale.number} has only ${plain(sale.open)} open and this line is ${plain(amount)}.` }
  }

  private refund(line: PayoutLine, sale: Sale, amount: number, paid: string): Outcome {
    const own = this.ids('credit', line.refs), credits = this.credits.filter(c => c.invoiceId === sale.id && (own.length ? own.includes(c.id) : c.available === amount))
    const fits = credits.filter(c => c.available >= amount)
    if (fits.length > 1) return { line, waits: `${sale.number} has more than one credit of ${plain(amount)}: ${fits.map(c => c.number).join(', ')}. Choose one with pantry.payout.resolve.` }
    if (fits.length && sale.returnable >= amount) return { line, target: { kind: 'refund', sale, source: { kind: 'credit', id: fits[0].id, number: fits[0].number, date: fits[0].date }, amount } }
    if (fits.length) return { line, waits: `Credit ${fits[0].number} is in the books, but the money received for ${sale.number} is less than this refund. Missing: the sale’s own payment.` }
    const money = sale.onAccount.find(m => m.left >= amount)
    if (money) return { line, target: { kind: 'refund', sale, source: { kind: 'payment', id: money.paymentId, number: sale.number, date: money.date }, amount } }
    return { line, waits: `Missing: a credit of ${plain(amount)} for ${sale.number}.${paid} Issue it with pantry.sales.record or pantry.credit.issue, then record this payout again.` }
  }

  private billFor(line: PayoutLine, amount: number): Outcome | null {
    if (line.gross >= 0) return null
    const ids = this.ids('bill', [...line.refs, ...words(line)]), found = this.bills.filter(b => ids.includes(b.id) && b.open >= amount)
    return found.length === 1 ? { line, target: { kind: 'bill', bill: found[0], amount } } : null
  }

  /** Later lines see what earlier lines in the same payout settled. */
  settle(target: Target, posted: { paymentId?: string; lineId: string; day: string }) {
    if (target.kind === 'sale') {
      target.sale.open -= target.apply
      target.sale.returnable += target.apply
      target.sale.credited -= target.amount - target.apply
      if (target.amount > target.apply) target.sale.onAccount.push({ paymentId: posted.paymentId!, date: posted.day, left: target.amount - target.apply })
    } else if (target.kind === 'refund') {
      if (target.source.kind === 'credit') { this.credits.find(c => c.id === target.source.id)!.available -= target.amount; target.sale.returnable -= target.amount }
      else target.sale.onAccount.find(m => m.paymentId === target.source.id)!.left -= target.amount
    } else if (target.kind === 'bill') target.bill.open -= target.amount
    else if (target.kind === 'dispute') this.disputes.push({ lineId: posted.lineId, amount: target.amount, invoiceId: target.sale.id })
    else this.disputes = this.disputes.filter(d => d.lineId !== target.dispute.lineId)
  }
}

/** Words in a processor's description that could be an invoice or bill number. */
export const words = (line: PayoutLine) => line.description.split(/[\s,;()]+/).map(w => w.replace(/^[#:.]+|[:.]+$/g, '')).filter(w => /\d/.test(w))
export const references = (lines: PayoutLine[]) => lines.flatMap(l => [...l.refs, ...words(l)])
