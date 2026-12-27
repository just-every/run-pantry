// Finds the sale, refund or bill each payout line belongs to. A line is matched
// by a reference, never by its amount alone: a same-amount record is only named
// as a candidate. What does not fit is returned with the reason and what is missing.
import type { Data } from '../core'
import { all, one, type Sql } from '../db'
import { recoveryParents } from '../sales-ledger/links'
import { carries, idsIn, intentOf, isId, moneyFence, readHeld, sameMoney, type Held } from './held'
import { claimOf, ofSeller, refundIdentity, refundRefs, reviewRefund, reviewSale, shopRecord, shopReference, stripeId, type Claim } from './refund-identity'
import { matchingPayments, paymentLimit, readPayments, type Receipt, type Returned } from './payment-evidence'
import { plain, words, type PayoutLine } from './shape'

type Shop = ReturnType<typeof shopRecord>
type Credit = { id: string; number: string; date: string; available: number; total: number; invoiceId: string; shop: Shop
  /** How much of it customers already have back. */
  returned: number }
type Money = { paymentId: string; date: string; left: number }
export type Sale = { id: string; number: string; customerId: string; date: string; total: number; open: number
  shop?: Shop
  /** The Stripe payments its recorded receipts carry. The shop's own payment ID is only what the shop says. */
  payments: Receipt[]
  returned: Returned[]
  /** How much of the total credits settled before the customer's own money for it was recorded. */
  credited: number
  /** How much of the total was given up as a bad debt. */
  writtenOff: number
  /** The original invoice, only for a recovery recorded by the billing tool. */
  recoveryOf?: string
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
export type Outcome = { line: PayoutLine } & ({ target: Target } | { waits: string; refundConflict?: boolean })

/** The exact record shown to the person approving a match. */
export function targetId(target: Target) {
  if (target.kind === 'held') return target.held.id
  if (target.kind === 'refund') return target.source.id
  return target.kind === 'bill' ? target.bill.id : target.sale.id
}

const live = "a.voided_by IS NULL AND (a.source_kind <> 'payment' OR (SELECT reversal_id FROM pt_payments WHERE id = a.source_id) IS NULL)"
const RETURNED = "('approved', 'pending', 'succeeded')"

type Hit = { kind: 'sale' | 'credit' | 'bill'; id: string; account?: string }

export class Books {
  sales = new Map<string, Sale>()
  credits: Credit[] = []
  bills: Bill[] = []
  disputes: Dispute[] = []
  held: Held[] = []
  /** Refunds other payout lines stand for. */
  claims: Claim[] = []
  /** Goes right after the authority in the batch that uses what was read here. */
  fence!: Sql
  private clearingLedger: string | null = null
  private named = new Map<string, Hit[]>()

  /** Reads every record these references could name, in a few queries however many lines there are. */
  static async read(db: D1Database, key: string, refs: string[], also: { invoices?: string[]; credits?: string[]; bills?: string[]; held?: string[]; payout?: string } = {}) {
    const books = new Books()
    refs = refundRefs(refs)
    const wanted = JSON.stringify(refs)
    // A payment is named by its reference, or by the processor's payment ID on the payout line that booked it.
    const named = `SELECT id, reference AS ref FROM pt_payments WHERE id IN (SELECT value FROM json_each(?5)) OR ${carries('reference', 'SELECT value FROM json_each(?4)')}
        UNION ALL SELECT paid.id, COALESCE(c.source_id, x.value) FROM json_each(?4) x JOIN pt_stripe_clearing_items c ON x.value IN (c.payment_intent, c.source_id) JOIN pt_payments paid ON paid.journal_id = c.entry_id WHERE c.type = 'sale' AND c.status = 'posted'`
    // Find the parents even when the only reference is the recorded refund's own ID.
    const refunds = `SELECT r.invoice_id, r.source_kind, r.source_id FROM pt_customer_refunds r WHERE r.id IN (SELECT value FROM json_each(?5))
      OR ${carries('r.provider_id', 'SELECT value FROM json_each(?4)')}`
    // D1 permits five terms per compound SELECT. Group the explicit resolution choices separately.
    const hits = await all(db, `WITH chosen AS (
        SELECT id, kind, credit_for FROM pt_invoices WHERE status = 'issued' AND void_date IS NULL AND id IN (SELECT value FROM json_each(?2))
        UNION ALL SELECT id, 'bill', NULL FROM pt_bills WHERE status = 'posted' AND id IN (SELECT value FROM json_each(?3))
      )
      SELECT i.id, i.kind, i.credit_for, t.value AS ref,
          CASE WHEN i.number <> t.value AND i.id <> t.value THEN i.memo END AS memo
        FROM json_each(?1) t JOIN pt_invoices i ON i.number = t.value OR i.id = t.value
        OR substr(substr(i.memo, 1, instr(i.memo || ' · ', ' · ') - 1), -length(t.value) - 1) = ' ' || t.value
          AND (instr(i.memo, ' sale ') > 0 OR instr(i.memo, ' refund ') > 0)
        OR (t.value NOT GLOB '*[ ]*' AND (
          ${shopReference('i.memo', 't.value')}
          OR length(t.value) >= 8 AND t.value GLOB '*[0-9]*' AND instr(' ' || i.memo || ' ', ' ' || t.value || ' ') > 0))
        WHERE i.status = 'issued' AND i.void_date IS NULL
      UNION ALL SELECT b.id, 'bill', NULL, t.value, NULL FROM json_each(?1) t JOIN pt_bills b ON b.reference = t.value OR b.id = t.value WHERE b.status = 'posted'
      UNION ALL SELECT i.id, i.kind, NULL, n.ref, NULL FROM (${named}) n JOIN pt_payments p ON p.id = n.id JOIN pt_allocations a ON a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'invoice'
          AND (a.voided_by IS NULL OR NOT EXISTS (SELECT 1 FROM pt_allocations x WHERE x.source_id = p.id AND x.voided_by IS NULL)) JOIN pt_invoices i ON i.id = a.target_id
        WHERE p.direction = 'received' AND p.reversal_id IS NULL AND i.void_date IS NULL
      UNION ALL SELECT id, kind, credit_for, id, NULL FROM chosen
      UNION ALL SELECT i.id, i.kind, i.credit_for, NULL, NULL FROM (${refunds}) r
        LEFT JOIN pt_allocations a ON r.source_kind = 'payment' AND a.source_kind = 'payment' AND a.source_id = r.source_id AND a.target_kind = 'invoice'
        JOIN pt_invoices i ON i.id = r.invoice_id OR i.id = a.target_id OR (r.source_kind = 'credit' AND i.id = r.source_id)`,
    wanted, JSON.stringify([...also.invoices ?? [], ...also.credits ?? []]), JSON.stringify(also.bills ?? []), JSON.stringify(refs.filter(isId)), JSON.stringify(also.held ?? []))
    for (const hit of hits) {
      if (!hit.ref) continue
      let reference = hit.ref
      // A reason may mention another refund. Only the payment field identifies this one.
      const id = stripeId(reference)
      if (hit.memo) {
        const shop = shopRecord(hit.memo, hit.kind === 'credit' ? 'refund' : 'sale')
        // A word in a shop's name, order ID or reason is never the whole field.
        if (shop && shop.id !== reference) {
          if (!id || shop.payment?.local !== id.local) continue
          reference = shop.payment.full
        } else if (!shop && (id?.local.startsWith('re_') || !hit.memo.split(' ').includes(reference))) continue
      }
      const kind = hit.kind === 'credit' ? 'credit' : hit.kind === 'bill' ? 'bill' : 'sale'
      for (const ref of idsIn(reference)) {
        const entry = books.named.get(ref) ?? []
        entry.push({ kind, id: hit.id, account: stripeId(reference)?.account })
        books.named.set(ref, entry)
      }
    }
    const saleIds: string[] = [...new Set(hits.filter(h => h.kind !== 'bill').map(h => h.kind === 'credit' ? h.credit_for : h.id))], invoiceIds = JSON.stringify(saleIds)
    books.fence = await moneyFence(db, saleIds)
    const [invoices, credits, money, bills, disputes, held, clearing, claims] = await Promise.all([
      all(db, `SELECT i.id, i.number, i.customer_id, i.issue_date, i.total_cents, i.memo, i.write_off,
        i.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.target_kind = 'invoice' AND a.target_id = i.id AND ${live}), 0) AS open_cents,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a JOIN pt_invoices c ON c.id = a.source_id AND c.write_off = 0 WHERE a.source_kind = 'credit' AND a.target_kind = 'invoice' AND a.target_id = i.id AND a.voided_by IS NULL), 0) AS credited,
        COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a JOIN pt_invoices c ON c.id = a.source_id AND c.write_off = 1 WHERE a.source_kind = 'credit' AND a.target_kind = 'invoice' AND a.target_id = i.id AND a.voided_by IS NULL), 0) AS written_off,
        EXISTS (SELECT 1 FROM pt_stripe_payments s WHERE s.invoice_id = i.id AND s.status IN ('open', 'processing') AND EXISTS (SELECT 1 FROM pt_stripe WHERE id = 1)) AS unsettled,
        (SELECT d.currency FROM pt_currency_documents d WHERE d.kind = 'invoice' AND d.target_id = i.id) AS currency
        FROM pt_invoices i WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.id IN (SELECT value FROM json_each(?))`, invoiceIds),
      all(db, `SELECT c.id, c.number, c.issue_date, c.credit_for, c.memo, c.total_cents, c.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.source_kind = 'credit' AND a.source_id = c.id AND a.voided_by IS NULL), 0) AS unapplied,
          COALESCE((SELECT SUM(amount_cents) FROM pt_customer_refunds WHERE source_kind = 'credit' AND source_id = c.id AND status IN ${RETURNED}), 0) AS returned
        FROM pt_invoices c WHERE c.kind = 'credit' AND c.status = 'issued' AND c.void_date IS NULL AND c.early_reversal_id IS NULL AND c.credit_for IN (SELECT value FROM json_each(?)) ORDER BY c.issue_date, c.id`, invoiceIds),
      readPayments(db, invoiceIds),
      all(db, `SELECT b.id, b.reference, b.vendor_id, b.bill_date, b.total_cents - COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a WHERE a.target_kind = 'bill' AND a.target_id = b.id AND ${live}), 0) AS open_cents
        FROM pt_bills b WHERE b.id IN (SELECT value FROM json_each(?))`, JSON.stringify(hits.filter(h => h.kind === 'bill').map(h => h.id))),
      all(db, `SELECT d.id, d.amount_cents, e.source_id FROM pt_stripe_clearing_items d JOIN pt_journal_entries e ON e.id = d.entry_id
        WHERE d.type = 'dispute' AND d.status = 'posted' AND e.reversed_by_id IS NULL AND e.source_id IN (SELECT value FROM json_each(?))`, invoiceIds),
      readHeld(db, refs, JSON.parse(invoiceIds), also.held), one(db, 'SELECT ledger_account_id FROM pt_stripe_clearing_snapshot WHERE account_id = ?', key),
      // Settled in any payout. Lines of this payout count while they wait too.
      all(db, `SELECT r.id, r.source_id, r.payment_intent FROM pt_stripe_clearing_items r LEFT JOIN pt_journal_entries e ON e.id = r.entry_id WHERE r.type = 'refund' AND r.account_id LIKE 'payouts:%'
        AND ${carries('r.source_id', 'SELECT value FROM json_each(?1)')} AND (e.id IS NOT NULL AND e.reversed_by_id IS NULL OR r.payout_id = ?2)`, JSON.stringify(refs), also.payout ?? null),
    ])
    const parents = await recoveryParents(db, invoices.filter(i => i.write_off).map(i => i.id))
    for (const i of invoices) {
      const { extra, ...paid } = money(i.id)
      books.sales.set(i.id, { id: i.id, number: i.number, customerId: i.customer_id, date: i.issue_date, total: i.total_cents,
        open: i.open_cents, credited: Math.max(0, i.credited - extra), writtenOff: i.written_off, unsettled: !!i.unsettled,
        recoveryOf: parents.get(i.id), currency: i.currency, shop: shopRecord(i.memo, 'sale'), ...paid })
    }
    books.credits = credits.map(c => ({ id: c.id, number: c.number, date: c.issue_date, available: c.unapplied - c.returned, returned: c.returned, total: c.total_cents, invoiceId: c.credit_for,
      shop: shopRecord(c.memo, 'refund') }))
    books.bills = bills.map(b => ({ id: b.id, number: b.reference, vendorId: b.vendor_id, date: b.bill_date, open: b.open_cents }))
    books.disputes = disputes.map(d => ({ lineId: d.id, amount: -d.amount_cents, invoiceId: d.source_id }))
    books.held = held
    books.claims = claims.flatMap(c => claimOf(c.id, [c.source_id, c.payment_intent ?? '']))
    books.clearingLedger = clearing?.ledger_account_id ?? null
    return books
  }

  private ids(kind: Hit['kind'], refs: string[], account?: string) {
    const hits = refs.flatMap(ref => ofSeller((this.named.get(ref) ?? []).filter(h => h.kind === kind), h => h.account, account))
    return [...new Set(hits.map(h => h.id))]
  }

  /** Keep even short and all-letter document references before their imports.
   *  Do not copy unrelated processor metadata into the audit. */
  lasting(line: PayoutLine) {
    if (line.type !== 'sale' && line.type !== 'refund') return []
    return line.refs.filter(ref => stripeId(ref) || this.named.has(ref) || !line.metadata?.includes(ref))
  }

  private saleIds(refs: string[], account?: string) {
    const lookup = refundRefs(refs)
    return [...new Set([...this.ids('sale', lookup, account), ...this.ids('credit', lookup, account).map(id => this.credits.find(c => c.id === id)?.invoiceId ?? '')])]
  }

  /** A receipt found by its processor ID still has to agree with the invoices
   *  named on the charge. The same checks apply to a bookkeeper's choice. */
  saleConflict(refs: string[], amount: number, sale?: Sale, held?: Held) {
    const identity = refundIdentity([...refs, ...(held?.refs ?? [])])
    const names = this.saleIds(refs, identity.account)
    if (identity.conflict || !held && !sale && names.length > 1) return true
    const targets = held?.invoices ?? (sale ? [sale.id] : names)
    const invoices = [...targets]
    // The processor can still name the written-off invoice. Only its own
    // recovery can stand for it, and a held receipt must actually pay that recovery.
    for (const id of targets) {
      const recovery = this.sales.get(id)
      if (!recovery?.recoveryOf || !names.includes(recovery.recoveryOf)) continue
      const original = this.sales.get(recovery.recoveryOf)
      if (!original?.writtenOff || original.customerId !== recovery.customerId) continue
      if (held && !recovery.payments.some(p => p.id === held.id && p.applied > 0)) continue
      invoices.push(original.id)
    }
    if (names.some(id => !invoices.includes(id))) return true
    // A local ID alone cannot give a different shop's bare receipt a seller
    // and then serve as the proof for a refund of that same charge.
    const account = identity.account
    if (account && (invoices.length || held)) {
      const documents = this.saleIds(refs.filter(ref => !stripeId(ref)))
      const proven = invoices.some(id => {
        const original = this.sales.get(id)
        return original?.shop?.payment?.account === account || original && matchingPayments(original, identity).some(p => p.identity.account === account && !p.identity.conflict)
      })
      if (!documents.length && !proven && refundIdentity(held?.refs ?? []).account !== account) return true
    }
    return invoices.some(id => {
      const original = this.sales.get(id), shop = original?.shop?.payment
      if (shop?.account && identity.account && identity.account !== shop.account) return true
      // A shop can name the first of several instalments. A single charge
      // covering the entire sale cannot be a different instalment.
      return shop && identity.intent && original?.total === amount && identity.intent.local !== shop.local
    })
  }

  /** The one sale a line names. A word in the description counts only when the amount agrees too. */
  private saleFor(line: PayoutLine, account?: string): Sale | string {
    const own = this.saleIds(line.refs, account).flatMap(id => this.sales.get(id) ?? [])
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
    if (line.type === 'refund') return this.refund(line, amount, paid)
    const kind = line.type === 'sale' ? 'receipt' : null, account = refundIdentity(line.refs).account
    const receipts = kind ? this.receiptsFor(line.refs) : [], known = receipts[0]
    const sale = this.saleFor(line, account)
    if (kind && (receipts.length > 1 || this.saleConflict(line.refs, amount, typeof sale === 'string' ? undefined : sale, known))) return waits(reviewSale)
    if (known) return known.amount === amount ? { line, target: { kind: 'held', held: known, amount } } : waits(`The books hold a ${kind} of ${plain(known.amount)} for it and this line is ${plain(amount)}.${paid} Give its ${kind}Id, ${known.id}, and an account for the difference to pantry.payout.resolve.`)
    if (typeof sale === 'string') return waits(sale + paid)
    const recorded = kind ? sameMoney(this.held, kind, line, sale.id, this.clearingLedger).filter(h => !this.saleConflict(line.refs, amount, sale, h)) : []
    if (recorded.length > 1) return waits(reviewSale)
    if (recorded.length) return { line, target: { kind: 'held', held: recorded[0], amount } }
    if (line.type === 'sale') return this.sale(line, sale, amount, paid)
    if (line.type === 'dispute') return { line, target: { kind: 'dispute', sale, amount } }
    const dispute = this.disputes.find(d => d.invoiceId === sale.id && d.amount === amount)
    return dispute ? { line, target: { kind: 'dispute_won', dispute, sale, amount } } : waits(`Missing: the dispute it returns. No open dispute of ${plain(amount)} is recorded for ${sale.number}.`)
  }

  /** The one record that carries an ID of this line. An invoice number in a receipt's reference names the sale, not the money. */
  receiptsFor(refs: string[]) {
    const ids = refundRefs(refs).filter(ref => isId(ref) && ![...this.sales.values()].some(s => s.number === ref))
    const found = this.held.filter(h => h.kind === 'receipt' && h.refs.some(ref => ids.includes(ref)))
    return ofSeller(found, h => refundIdentity(h.refs).account, refundIdentity(refs).account)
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

  /** Matching and resolution must agree about the credit, the money already returned and its parent sale.
   *  `disagrees` stays with the bookkeeper. `doubt` waits for a record that proves it. */
  refundEvidence(refs: string[], lineId: string, choice: { creditId?: string; held?: Held } = {}) {
    const own = refundIdentity(refs), { refund, account } = own
    const lookup = refundRefs(refs), sellerOf = (h: Held) => h.refundAccount ?? refundIdentity(h.refs).account
    const records = ofSeller(this.held.filter(h => h.kind === 'refund' && h.refs.some(r => isId(r) && lookup.includes(r))), sellerOf, account)
    const held = choice.held ?? records[0]
    const credits = new Set(this.ids('credit', lookup, account))
    if (choice.creditId) credits.add(choice.creditId)
    if (held?.creditId) credits.add(held.creditId)
    const credit = this.credits.find(c => credits.has(c.id))
    const parents = new Set(this.ids('sale', lookup, account))
    if (credit) parents.add(credit.invoiceId)
    for (const invoice of held?.invoices ?? []) parents.add(invoice)
    const sale = this.sales.get([...parents][0])
    // The shop may have named only the first instalment. Check the seller
    // here, then use the actual receipt to identify the refunded payment.
    const evidence = refundIdentity([...refs, ...(held?.refs ?? []), held?.refundIntent ?? '', credit?.shop?.payment?.full ?? ''])
    const shop = sale?.shop?.payment
    const payments = sale ? matchingPayments(sale, evidence) : []
    const ambiguous = credits.size > 1 || parents.size > 1 || records.some(r => r !== held)
    const wrongParent = credits.size > 0 && !credit || parents.size > 0 && !sale
      || shop?.account && evidence.account && shop.account !== evidence.account
      || (evidence.refund || evidence.intent) && credit?.shop && sale?.shop && credit.shop.seller !== sale.shop.seller
    const wrongRecord = held && (credit && held.creditId !== credit.id
      || held.refundAccount && evidence.account && held.refundAccount !== evidence.account
      || refund && held.refs.length && !held.refs.includes(refund.local))
    // One refund ID settles one line, in whichever payout. Without both sellers the same local ID may be another refund.
    const others = this.claims.filter(c => c.id !== lineId && c.local === refund?.local)
    const repeated = others.some(c => c.account === account)
    const proven = !!account && (credit?.shop?.payment?.account === account || !!held && sellerOf(held) === account
      || shop?.account === account || payments.some(p => p.identity.account === account && !p.identity.conflict))
    const doubt = account && !proven ? 'The books do not confirm the seller on this refund.'
      : !proven && others.some(c => !c.account !== !account) ? 'Another payout line has this refund ID, and one of them does not name its seller.'
      : sale && sale.payments.length && !payments.length ? `The payments recorded for ${sale.number} have another payment ID.`
      : held?.creditId && sale ? paymentLimit(sale, evidence, held.amount, held.id) : undefined
    return { refund, account, credit, sale, held, identity: evidence, doubt,
      disagrees: Boolean(repeated || ambiguous || wrongParent || wrongRecord || evidence.conflict) }
  }

  private contradicted(line: PayoutLine, held: Held) {
    const { disagrees, doubt } = this.refundEvidence(line.refs, line.id, { held })
    return disagrees || !!doubt
  }

  private refund(line: PayoutLine, amount: number, paid: string): Outcome {
    const { refund, account, credit, sale: parent, held: known, identity, doubt, disagrees } = this.refundEvidence(line.refs, line.id)
    if (disagrees) return { line, refundConflict: true, waits: reviewRefund }
    const ref = refund?.full
    const wait = (why: string): Outcome => ({ line, refundConflict: true,
      waits: `Refund${ref ? ' ' + ref : ''}: ${why} Check the processor’s refund ID and the original sale. Import any missing shop refund with pantry.sales.record before trying this payout again.` })
    if (doubt) return wait(doubt)
    if (known) {
      if (!refund && credit?.shop?.payment) return wait('The recorded refund conflicts with this line.')
      return known.amount === amount ? { line, target: { kind: 'held', held: known, amount } } : wait(`The recorded refund is ${plain(known.amount)} and this line is ${plain(amount)}.${paid}`)
    }
    const sale = parent ?? this.saleFor(line, account)
    if (typeof sale === 'string') return ref ? wait('The references do not identify one sale.') : { line, waits: sale + paid }
    const issued = this.credits.filter(c => c.invoiceId === sale.id)
    const held = this.held.filter(h => h.kind === 'refund' && h.invoices.includes(sale.id))
    const exact = refund && credit?.shop?.payment?.local === refund.local ? credit : undefined
    // A payment can have several refunds. Neither a nearby recorded refund
    // nor money left on account may stand in for an identified credit.
    const identified = issued.some(c => c.shop?.payment) || held.some(h => refundIdentity(h.refs).refund)
    if (!ref && (identified || sale.shop?.payment)) return wait(`The line has no Stripe refund ID (re_…) for ${sale.number}.`)
    if (ref && credit && !exact) return wait(`The credits of ${sale.number} do not identify one refund.`)
    if (exact && exact.total !== amount) return wait(`Credit ${exact.number} is ${plain(exact.total)} and this line is ${plain(amount)}.`)
    const recorded = sameMoney(held, 'refund', line, sale.id, this.clearingLedger).filter(h => {
      if (h.refs.length || this.contradicted(line, h)) return false
      if (exact) return h.creditId === exact.id
      // A billing tool can send the money back without a processor ID.
      return !identified && (!ref || h.toolDate) && (!credit || h.creditId === credit.id)
    })
    if (recorded.length > 1) return wait(`Several recorded refunds fit ${sale.number}.`)
    if (recorded.length) return { line, target: { kind: 'held', held: recorded[0], amount } }
    if (ref && !exact) return wait(`No matching credit or recorded refund for ${sale.number}.`)
    if (exact && exact.available !== amount) return wait(`Credit ${exact.number} has ${plain(exact.available)} open and this line is ${plain(amount)}.`)
    const credits = exact ? [exact] : issued.filter(c => credit ? c.id === credit.id : c.available === amount)
    const fits = credits.filter(c => c.available >= amount)
    if (sale.currency) return { line, waits: `${sale.number} was sold in ${sale.currency}, and a payout cannot say how much of that went back.${this.perhaps('refund', sale, amount, line) || ` Record the refund with pantry.refund.record against its credit, amount ${plain(amount)} and foreignAmount in ${sale.currency}, then give its refundId to pantry.payout.resolve.`}` }
    if (fits.length > 1) return { line, waits: `${sale.number} has more than one credit of ${plain(amount)}: ${fits.map(c => c.number).join(', ')}. Choose one with pantry.payout.resolve.` }
    const limit = fits.length && paymentLimit(sale, identity, amount)
    if (limit) return wait(limit)
    if (fits.length && sale.returnable >= amount) return { line, target: { kind: 'refund', sale, source: { kind: 'credit', id: fits[0].id, number: fits[0].number, date: fits[0].date }, amount } }
    if (fits.length) return { line, waits: `Credit ${fits[0].number} is in the books, but the money received for ${sale.number} is less than this refund. Missing: the sale’s own payment.` }
    if (credit) return wait('The named credit cannot cover this refund.')
    const payments = matchingPayments(sale, identity)
    const available = sale.onAccount.filter(m => payments.some(p => p.id === m.paymentId && !p.identity.conflict) && m.left >= amount)
    if (available.length > 1) return wait(`Several receipts could cover this refund of ${sale.number}.`)
    const money = available[0]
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
  settle(target: Target, posted: { paymentId?: string; line: PayoutLine; day: string }) {
    const { line } = posted, identity = refundIdentity(line.refs)
    const received = target.kind === 'sale' ? [target.sale.id] : target.kind === 'held' && target.held.kind === 'receipt' ? target.held.invoices : []
    for (const id of received) {
      for (const ref of identity.intent ? idsIn(identity.intent.full) : []) {
        const hits = this.named.get(ref) ?? []
        hits.push({ kind: 'sale', id, account: identity.account })
        this.named.set(ref, hits)
      }
    }
    if (target.kind === 'held') {
      const held = target.held
      this.held = this.held.filter(h => h !== held)
      for (const id of held.invoices) {
        const sale = this.sales.get(id)
        const record = held.kind === 'receipt' ? sale?.payments.find(p => p.id === held.id) : sale?.returned.find(r => r.id === held.id)
        if (record) record.identity = refundIdentity([...line.refs, ...held.refs, held.refundIntent ?? ''])
      }
    } else if (target.kind === 'sale') {
      target.sale.payments.push({ id: posted.paymentId!, applied: target.apply, identity })
      target.sale.open -= target.apply
      target.sale.returnable += target.apply
      target.sale.credited -= target.amount - target.apply
      if (target.amount > target.apply) target.sale.onAccount.push({ paymentId: posted.paymentId!, date: posted.day, left: target.amount - target.apply })
    } else if (target.kind === 'refund') {
      if (target.source.kind === 'credit') {
        const credit = this.credits.find(c => c.id === target.source.id)!
        credit.available -= target.amount
        credit.returned += target.amount
        target.sale.returnable -= target.amount
        target.sale.returned.push({ id: line.id, amount: target.amount, identity })
      } else target.sale.onAccount.find(m => m.paymentId === target.source.id)!.left -= target.amount
    } else if (target.kind === 'bill') target.bill.open -= target.amount
    else if (target.kind === 'dispute') this.disputes.push({ lineId: line.id, amount: target.amount, invoiceId: target.sale.id })
    else this.disputes = this.disputes.filter(d => d.lineId !== target.dispute.lineId)
  }
}
