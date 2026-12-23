// Finds the sale, refund or bill each payout line belongs to. A line is matched
// by a reference, never by its amount alone: a same-amount record is only named
// as a candidate. What does not fit is returned with the reason and what is missing.
import type { Data } from '../core'
import { all, one, type Sql } from '../db'
import { carries, idsIn, intentOf, isId,moneyFence, readHeld, sameMoney, type Held } from './held'
import { plain, words, type PayoutLine } from './shape'

type Credit = { id: string; number: string; date: string; available: number; invoiceId: string }
type Money = { paymentId: string; date: string; left: number }
export type Sale = { id: string; number: string; customerId: string; date: string; total: number; open: number
  /** How much of the total credits settled before the customer's own money for it was recorded. */
  credited: number
  /** How much of the total was given up as a bad debt. */
  writtenOff: number
  /** Card and bank money applied to it, less what already went back. Refunds against a credit cannot pass it. */
  returnable: number
  /** Customer money received for it that no invoice uses. */
  onAccount: Money[]
  /** Pantry's own Stripe connection has a card page or payment for it that is not settled. */
  unsettled: boolean
  /** The other currency the sale was made in. A payout cannot say how much of that it settled. */
  currency?: string | null }
export type Bill = { id: string; number: string; vendorId: string; date: string; open: number }
export type Dispute = { lineId: string; amount: number; invoiceId: string }

/** What a line settles. Amounts are positive. */
export type Target =
  | { kind: 'sale'; sale: Sale; apply: number; amount: number }
  | { kind: 'refund'; sale: Sale; source: { kind: 'credit' | 'payment'; id: string; number: string; date: string }; amount: number }
  | { kind: 'bill'; bill: Bill; amount: number }
  | { kind: 'held'; held: Held; amount: number }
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
  held: Held[] = []
  /** Goes right after the authority in the batch that uses what was read here. */
  fence!: Sql
  private clearingLedger: string | null = null
  private named = new Map<string, { sale: Set<string>; credit: Set<string>; bill: Set<string> }>()

  /** Reads every record these references could name, in a few queries however many lines there are. */
  static async read(db: D1Database, key: string, refs: string[], also: { invoices?: string[]; credits?: string[]; bills?: string[]; held?: string[] } = {}) {
    const books = new Books(), wanted = JSON.stringify([...new Set(refs)])
    // A payment is named by its reference, or by the processor's payment ID on the payout line that booked it.
    const named = `SELECT id, reference AS ref FROM pt_payments WHERE ${carries('reference', 'SELECT value FROM json_each(?4)')}
        UNION ALL SELECT paid.id, c.payment_intent FROM pt_stripe_clearing_items c JOIN pt_payments paid ON paid.journal_id = c.entry_id WHERE c.type = 'sale' AND c.status = 'posted' AND c.payment_intent IN (SELECT value FROM json_each(?4))`
    // Inside a memo only an ID-like reference counts, as a whole word.
    const hits = await all(db, `SELECT i.id, i.kind, i.credit_for, t.value AS ref FROM json_each(?1) t JOIN pt_invoices i ON i.number = t.value OR i.id = t.value
        OR (length(t.value) >= 8 AND t.value GLOB '*[0-9]*' AND t.value NOT GLOB '*[ ]*' AND instr(' ' || i.memo || ' ', ' ' || t.value || ' ') > 0) WHERE i.status = 'issued' AND i.void_date IS NULL
      UNION ALL SELECT b.id, 'bill', NULL, t.value FROM json_each(?1) t JOIN pt_bills b ON b.reference = t.value OR b.id = t.value WHERE b.status = 'posted'
      UNION ALL SELECT i.id, i.kind, NULL, n.ref FROM (${named}) n JOIN pt_payments p ON p.id = n.id JOIN pt_allocations a ON a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'invoice'
          AND (a.voided_by IS NULL OR NOT EXISTS (SELECT 1 FROM pt_allocations x WHERE x.source_id = p.id AND x.voided_by IS NULL)) JOIN pt_invoices i ON i.id = a.target_id
        WHERE p.direction = 'received' AND p.reversal_id IS NULL AND i.void_date IS NULL
      UNION ALL SELECT id, kind, credit_for, id FROM pt_invoices WHERE status = 'issued' AND void_date IS NULL AND id IN (SELECT value FROM json_each(?2))
      UNION ALL SELECT id, 'bill', NULL, id FROM pt_bills WHERE status = 'posted' AND id IN (SELECT value FROM json_each(?3))`,
    wanted, JSON.stringify([...also.invoices ?? [], ...also.credits ?? []]), JSON.stringify(also.bills ?? []), JSON.stringify(refs.filter(isId)))
    for (const hit of hits) for (const ref of idsIn(hit.ref)) {
      const entry = books.named.get(ref) ?? { sale: new Set(), credit: new Set(), bill: new Set() }
      entry[hit.kind === 'credit' ? 'credit' : hit.kind === 'bill' ? 'bill' : 'sale'].add(hit.id)
      books.named.set(ref, entry)
    }
    const saleIds: string[] = [...new Set(hits.filter(h => h.kind !== 'bill').map(h => h.kind === 'credit' ? h.credit_for : h.id))], invoiceIds = JSON.stringify(saleIds)
    books.fence = await moneyFence(db, saleIds)
    const [invoices, credits, money, bills, disputes, held, clearing] = await Promise.all([
      all(db, `SELECT i.id, i.number, i.customer_id, i.issue_date, i.total_cents,
        i.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.target_kind = 'invoice' AND a.target_id = i.id AND ${live}), 0) AS open_cents,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a JOIN pt_invoices c ON c.id = a.source_id AND c.write_off = 0 WHERE a.source_kind = 'credit' AND a.target_kind = 'invoice' AND a.target_id = i.id AND a.voided_by IS NULL), 0) AS credited,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a JOIN pt_invoices c ON c.id = a.source_id AND c.write_off = 1 WHERE a.source_kind = 'credit' AND a.target_kind = 'invoice' AND a.target_id = i.id AND a.voided_by IS NULL), 0) AS written_off,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.target_kind = 'invoice' AND a.target_id = i.id AND ${live}), 0)
          - COALESCE((SELECT SUM(r.amount_cents) FROM pt_customer_refunds r JOIN pt_invoices c ON c.id = r.source_id WHERE r.source_kind = 'credit' AND c.credit_for = i.id AND r.status IN ${RETURNED}), 0)
          - COALESCE((SELECT SUM(amount_cents) FROM pt_invoice_refunds WHERE invoice_id = i.id AND status IN ('approved', 'recorded')), 0) AS returnable,
        EXISTS (SELECT 1 FROM pt_stripe_payments s WHERE s.invoice_id = i.id AND s.status IN ('open', 'processing') AND EXISTS (SELECT 1 FROM pt_stripe WHERE id = 1)) AS unsettled,
        (SELECT d.currency FROM pt_currency_documents d WHERE d.kind = 'invoice' AND d.target_id = i.id) AS currency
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
      readHeld(db, refs, JSON.parse(invoiceIds), also.held), one(db, 'SELECT ledger_account_id FROM pt_stripe_clearing_snapshot WHERE account_id = ?', key),
    ])
    for (const i of invoices) books.sales.set(i.id, { id: i.id, number: i.number, customerId: i.customer_id, date: i.issue_date, total: i.total_cents, open: i.open_cents, credited: Math.max(0, i.credited - money.filter(m => m.invoice_id === i.id).reduce((n, m) => n + m.extra_cents, 0)), writtenOff: i.written_off, returnable: i.returnable, unsettled: !!i.unsettled, currency: i.currency,
      onAccount: money.filter(m => m.invoice_id === i.id && m.left_cents > 0).map(m => ({ paymentId: m.id, date: m.payment_date, left: m.left_cents })) })
    books.credits = credits.map(c => ({ id: c.id, number: c.number, date: c.issue_date, available: c.available, invoiceId: c.credit_for }))
    books.bills = bills.map(b => ({ id: b.id, number: b.reference, vendorId: b.vendor_id, date: b.bill_date, open: b.open_cents }))
    books.disputes = disputes.map(d => ({ lineId: d.id, amount: -d.amount_cents, invoiceId: d.source_id }))
    books.held = held
    books.clearingLedger = clearing?.ledger_account_id ?? null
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
    const kind = line.type === 'sale' ? 'receipt' : line.type === 'refund' ? 'refund' : null, known = kind && this.byId(kind, line)
    if (known) return known.amount === amount ? { line, target: { kind: 'held', held: known, amount } } : waits(`The books hold a ${kind} of ${plain(known.amount)} for it and this line is ${plain(amount)}.${paid} Give its ${kind}Id, ${known.id}, and an account for the difference to pantry.payout.resolve.`)
    const sale = this.saleFor(line)
    if (typeof sale === 'string') return waits(sale + paid)
    const recorded = kind && sameMoney(this.held, kind, line, sale.id, this.clearingLedger)
    if (recorded) return { line, target: { kind: 'held', held: recorded, amount } }
    if (line.type === 'sale') return this.sale(line, sale, amount, paid)
    if (line.type === 'refund') return this.refund(line, sale, amount, paid)
    if (line.type === 'dispute') return { line, target: { kind: 'dispute', sale, amount } }
    const dispute = this.disputes.find(d => d.invoiceId === sale.id && d.amount === amount)
    return dispute ? { line, target: { kind: 'dispute_won', dispute, sale, amount } } : waits(`Missing: the dispute it returns. No open dispute of ${plain(amount)} is recorded for ${sale.number}.`)
  }

  /** The one record that carries an ID of this line. An invoice number in a receipt's reference names the sale, not the money. */
  private byId(kind: Held['kind'], line: PayoutLine) {
    const refs = line.refs.filter(ref => isId(ref) && ![...this.sales.values()].some(s => s.number === ref)), found = this.held.filter(h => h.kind === kind && h.refs.some(ref => refs.includes(ref)))
    return found.length === 1 ? found[0] : null
  }

  /** A record of the same amount that nothing ties to the processor. One that carries another payment's ID is other money. */
  private perhaps(kind: Held['kind'], sale: Sale, amount: number, line: PayoutLine) {
    const intent = intentOf(line.refs), other = (h: Held) => { const theirs = intentOf(h.refs); return !!intent && !!theirs && theirs !== intent }
    const same = this.held.find(h => h.kind === kind && h.amount === amount && h.invoices.includes(sale.id) && !other(h))
    return same ? ` A ${kind} of ${plain(amount)} on ${same.date} is recorded for it. If that is this money, give its ${kind}Id, ${same.id}, to pantry.payout.resolve.` : ''
  }

  private sale(line: PayoutLine, sale: Sale, amount: number, paid: string): Outcome {
    if (sale.unsettled) return { line, waits: `Pantry’s Stripe connection has a card page or payment for ${sale.number} that is not settled. Record this payout again once it is.` }
    if (paid && amount !== sale.open && amount !== sale.total) return { line, waits: `${sale.number} has ${plain(sale.open)} open and this settled as ${plain(amount)}.${paid} Give the invoice and an account for the exchange difference to pantry.payout.resolve.` }
    const perhaps = this.perhaps('receipt', sale, amount, line), room = amount <= sale.open + sale.credited
    if (sale.currency && sale.open > 0) return { line, waits: `${sale.number} was sold in ${sale.currency}, and a payout cannot say how much of that it settled.${perhaps || ` Record the receipt with pantry.receipt.record, amount ${plain(amount)} and foreignAmount in ${sale.currency}, then give its receiptId to pantry.payout.resolve.`}` }
    // The invoice still has room, but this money may be the receipt already there. Booking it would count it twice.
    if (perhaps && room) return { line, waits: `${sale.number} has ${plain(sale.open)} open.${perhaps} If it is other money, give the invoiceId, ${sale.id}, instead.` }
    // A credit issued before the money was recorded already lowered what is open. The rest waits on the customer's account for the refund.
    if (room) return { line, target: { kind: 'sale', sale, apply: Math.min(amount, sale.open), amount } }
    if (sale.writtenOff && !perhaps) return { line, waits: `${sale.number} has ${plain(sale.open)} open and ${plain(sale.writtenOff)} of it was given up as a bad debt. Record the recovery first, then settle this line with the recovery’s invoice in pantry.payout.resolve.` }
    return { line, waits: sale.open === 0 ? `${sale.number} is already paid.${perhaps || ' Check for a second payment.'}` : `${sale.number} has only ${plain(sale.open)} open and this line is ${plain(amount)}.` }
  }

  private refund(line: PayoutLine, sale: Sale, amount: number, paid: string): Outcome {
    const own = this.ids('credit', line.refs), credits = this.credits.filter(c => c.invoiceId === sale.id && (own.length ? own.includes(c.id) : c.available === amount))
    const fits = credits.filter(c => c.available >= amount)
    if (sale.currency) return { line, waits: `${sale.number} was sold in ${sale.currency}, and a payout cannot say how much of that went back.${this.perhaps('refund', sale, amount, line) || ` Record the refund with pantry.refund.record against its credit, amount ${plain(amount)} and foreignAmount in ${sale.currency}, then give its refundId to pantry.payout.resolve.`}` }
    if (fits.length > 1) return { line, waits: `${sale.number} has more than one credit of ${plain(amount)}: ${fits.map(c => c.number).join(', ')}. Choose one with pantry.payout.resolve.` }
    if (fits.length && sale.returnable >= amount) return { line, target: { kind: 'refund', sale, source: { kind: 'credit', id: fits[0].id, number: fits[0].number, date: fits[0].date }, amount } }
    if (fits.length) return { line, waits: `Credit ${fits[0].number} is in the books, but the money received for ${sale.number} is less than this refund. Missing: the sale’s own payment.` }
    const money = sale.onAccount.find(m => m.left >= amount)
    if (money) return { line, target: { kind: 'refund', sale, source: { kind: 'payment', id: money.paymentId, number: sale.number, date: money.date }, amount } }
    const perhaps = this.perhaps('refund', sale, amount, line)
    if (perhaps) return { line, waits: `Missing: a credit of ${plain(amount)} for ${sale.number}.${perhaps}` }
    return { line, waits: `Missing: a credit of ${plain(amount)} for ${sale.number}.${paid} Issue it with pantry.sales.record or pantry.credit.issue, then record this payout again.` }
  }

  private billFor(line: PayoutLine, amount: number): Outcome | null {
    if (line.gross >= 0) return null
    const ids = this.ids('bill', [...line.refs, ...words(line)]), found = this.bills.filter(b => ids.includes(b.id) && b.open >= amount)
    return found.length === 1 ? { line, target: { kind: 'bill', bill: found[0], amount } } : null
  }

  /** Later lines see what earlier lines in the same payout settled. */
  settle(target: Target, posted: { paymentId?: string; lineId: string; day: string }) {
    if (target.kind === 'held') this.held = this.held.filter(h => h !== target.held)
    else if (target.kind === 'sale') {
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