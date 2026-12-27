// Sales another tool already made, in one plain shape (rer-sales/1, described in
// docs/agent-work.md). Each sale becomes an issued invoice under its own number
// with the tax the shop charged, and each refund a credit against its sale. No
// money is recorded: that comes from the payout. What does not fit is listed.
import { authority } from './access'
import { contactName } from './agent-door/owner-words'
import type { Command, Context } from './context'
import { date, Fault, requireThat, type Data } from './core'
import { all, run, type Sql } from './db'
import { prepareInvoice } from './integrations/postings'
import { planningReads } from './planning-reads'
import { shopRecord } from './processor-payouts/refund-identity'
import { plain, sum } from './processor-payouts/shape'
import { requireEntity } from './settings'
import { followBooked, FOLLOWS } from './stripe-clearing/recorded'
import { rateMilli } from './vat'

export const SALES_FORMAT = 'rer-sales/1'
/** Sales and refunds one call takes. The next page is another call. */
export const RECORDS_PER_CALL = 25
/** D1 runs at most 1,000 statements for one request. A page of long orders stops here and goes on in the next call. */
const STATEMENTS_PER_CALL = 440
const FOLLOW_STATEMENTS = 110

type Codes = { rates: Data[]; given: Map<number, string>; other: Data | 'exempt' | null }
async function taxCodes(db: D1Database, b: Data): Promise<Codes> {
  const rates = await all(db, 'SELECT id, name, rate_milli_percent, treatment FROM pt_tax_codes WHERE active = 1 AND jurisdictions IS NULL')
  const code = (id: string) => { const found = rates.find(r => r.id === id); requireThat(found, 'Line 1: unknown or retired sales tax code'); return found }
  const given = new Map<number, string>((b.taxCodes?.rates ?? []).map((r: Data) => [rateMilli(r.rate), code(r.taxCode).id]))
  const other = b.taxCodes?.other
  return { rates, given, other: !other ? null : other === 'exempt' ? 'exempt' : code(other) }
}

/** The code and the tax inside one line, or why neither is known. */
function lineTax(l: Data, codes: Codes): { taxCode: string; tax: number } {
  if (l.tax !== null && l.taxRate !== null && l.tax !== 0) {
    const rate = rateMilli(String(l.taxRate)), fits = codes.rates.filter(r => r.rate_milli_percent === rate), chosen = codes.given.get(rate) ?? (fits.length === 1 ? fits[0].id : null)
    requireThat(chosen, fits.length ? `More than one tax code has the rate ${l.taxRate}%. Name the one to use in taxCodes.rates.` : `No tax code has the rate ${l.taxRate}%. Add a VAT or GST rate with pantry.tax.code.record. The owner adds a US rate.`)
    return { taxCode: chosen, tax: l.tax }
  }
  requireThat(l.tax === null || l.tax === 0, 'The line has tax without its rate')
  requireThat(codes.other, l.tax === null ? 'The shop recorded no tax for a line. Ask the owner which code its prices include and give it as taxCodes.other, or exempt.' : 'A line was sold without tax. Give its zero-rated or exempt code as taxCodes.other.')
  if (codes.other === 'exempt') return { taxCode: 'exempt', tax: 0 }
  const rate = codes.other.rate_milli_percent
  requireThat(l.tax === null || !rate, 'A line was sold without tax, and taxCodes.other has a rate. Give a zero-rated or exempt code.')
  // The shop's price included the tax, so it comes out of the price and is never added to it.
  return { taxCode: codes.other.id, tax: rate ? Number((BigInt(l.gross) * BigInt(rate) * 2n + BigInt(100000 + rate)) / (2n * BigInt(100000 + rate))) : 0 }
}

type Saved = { id: string; number: string; kind: string; total: number; date: string; customerId: string; target: Data }
const EXPORT_KINDS = { sale: 'invoice', refund: 'credit' } as const

async function planSales(c: Context, b: Data) {
  const sent = b.sales as Data, entity = await requireEntity(c.db), codes = await taxCodes(c.db, b)
  requireThat(sent.format === SALES_FORMAT && sent.unit === 'minor', `Sales come in the shape ${SALES_FORMAT}, in minor units`)
  const records = [...(sent.sales ?? []).map((r: Data) => ({ ...r, kind: 'sale' as const })), ...(sent.refunds ?? []).map((r: Data) => ({ ...r, kind: 'refund' as const }))]
  requireThat(records.length > 0 && records.length <= RECORDS_PER_CALL, `Send 1 to ${RECORDS_PER_CALL} sales and refunds at a time`)
  const numbers = [...new Set(records.flatMap(r => [r.number, r.saleNumber]).filter(Boolean))]
  const rows = await all(c.db, `SELECT i.*, (SELECT COALESCE(SUM(total_cents), 0) FROM pt_invoices x WHERE x.kind = 'credit' AND x.credit_for = i.id AND x.status = 'issued' AND x.void_date IS NULL) AS credited FROM pt_invoices i WHERE i.number IN (SELECT value FROM json_each(?))`, JSON.stringify(numbers))
  const books = new Map<string, Saved>(rows.map(r => [r.number, { id: r.id, number: r.number, kind: r.void_date ? 'void' : r.status === 'issued' ? r.kind : r.status, total: r.total_cents, date: r.issue_date, customerId: r.customer_id, target: r }]))
  const left = new Map<string, number>(rows.map(r => [r.number, r.total_cents - r.credited]))
  const recorded: Data[] = [], existing: Data[] = [], refused: Data[] = [], statements: Sql[] = []
  const one = async (r: Data) => {
    const kind = EXPORT_KINDS[r.kind as 'sale' | 'refund'], held = books.get(r.number)
    if (r.currency !== entity.book_currency) throw new Fault(409, `It is in ${r.currency} and the books are kept in ${entity.book_currency}. Pantry never adds one currency to another.`)
    const lines = r.lines.filter((l: Data) => l.gross !== 0)
    requireThat(sum(r.lines as Data[], l => l.gross) === r.total, `Its lines come to ${plain(sum(r.lines as Data[], l => l.gross))} and its total is ${plain(r.total)}`)
    const seller = sent.seller ?? 'shop', reference = r.payment?.reference?.trim() ?? ''
    const sale = r.kind === 'refund' ? books.get(r.saleNumber) : null
    if (r.kind === 'refund') {
      requireThat(sale, `Its sale ${r.saleNumber} is not in the books. Send the sale first.`, 409)
      requireThat(sale.kind === 'invoice', `Its sale ${r.saleNumber} is ${sale.kind} in the books, so there is nothing to credit.`, 409)
      requireThat(sale.customerId === b.customerId, `Its sale ${r.saleNumber} belongs to another customer`, 409)
      // The number selects the invoice. A supplied shop ID must corroborate it, even on replay.
      const original = shopRecord(sale.target.memo, 'sale')
      requireThat((!original || original.seller === seller) && (r.saleId === undefined || original?.id === r.saleId),
        `Check the seller and full shop sale ID for invoice ${r.saleNumber} with the bookkeeper.`, 409)
      requireThat(!held || held.target.credit_for === sale.id, `${r.number} does not credit invoice ${r.saleNumber}. Check the original sale.`, 409)
    }
    if (held) {
      const imported = shopRecord(held.target.memo, r.kind)
      requireThat(imported && imported.seller === seller && imported.id === r.id && imported.reference === reference,
        `${r.number} is already in the books with different shop or payment details. Check the full IDs with the bookkeeper.`, 409)
      requireThat(held.kind === kind && held.total === r.total && held.customerId === b.customerId, `${r.number} is already in the books as another record: ${held.kind} of ${plain(held.total)}. Compare them before deciding.`, 409)
      existing.push({ kind: r.kind, number: r.number, id: held.id })
      return
    }
    if (sale) {
      requireThat(r.total <= left.get(sale.number)!, `It is more than ${r.saleNumber} has left`, 409)
      requireThat(date(r.date) >= sale.date, 'Its date is before its sale')
    }
    const taxed = lines.map((l: Data) => ({ ...l, ...lineTax(l, codes) }))
    const source = `${seller} ${r.kind} ${r.id}${reference ? ` · payment ${reference}` : ''}${r.reason ? ` · ${r.reason}` : ''}`
    // Ambiguous separators can truncate an ID or make a reason look like a payment.
    const saved = shopRecord(source.trim(), r.kind)
    requireThat(saved && saved.seller === seller && saved.id === r.id && saved.reference === reference,
      `Check the shop, full ID and payment of ${r.number}. They cannot be identified separately.`, 409)
    const prepared = await prepareInvoice(c, { kind, number: r.number, customerId: b.customerId, creditFor: sale?.id, issueDate: r.date, dueDate: r.date, memo: source.slice(0, 1000), post: true,
      lines: taxed.map((l: Data) => {
        const accountId = b.accounts[l.kind] ?? b.accounts.goods
        return { description: `${l.quantity > 1 ? l.quantity + ' × ' : ''}${l.description || l.kind}`.slice(0, 500), rate: plain(l.gross - l.tax), accountId, taxCode: l.taxCode }
      }) }, { charged: taxed.map((l: Data) => l.tax), target: sale?.target })
    statements.push(...prepared.statements)
    const target = { id: prepared.id, kind, status: 'issued', customer_id: b.customerId, issue_date: r.date, total_cents: r.total, early_offer: null, credit_for: sale?.id ?? null, memo: source }
    books.set(r.number, { id: prepared.id, number: r.number, kind, total: r.total, date: r.date, customerId: b.customerId, target })
    if (sale) left.set(sale.number, left.get(sale.number)! - r.total)
    else left.set(r.number, r.total)
    recorded.push({ kind: r.kind, number: r.number, id: prepared.id, total: r.total, tax: sum(taxed as Data[], l => l.tax) })
  }
  // A sale Pantry already booked from its card payment is followed in the same call, which costs statements too.
  const paid = new Set((await all(c.db, "SELECT payment_intent FROM pt_stripe_clearing_items WHERE status = 'posted' AND payment_intent IN (SELECT value FROM json_each(?))", JSON.stringify(records.map(r => r.payment?.reference).filter(Boolean)))).map(r => r.payment_intent))
  let remaining = 0, follows = 0
  for (const r of records) {
    if (statements.length + follows * FOLLOW_STATEMENTS >= STATEMENTS_PER_CALL || follows >= FOLLOWS) { remaining++; continue }
    try { await one(r); if (paid.has(r.payment?.reference)) follows++ } catch (error) {
      if (!(error instanceof Fault)) throw error
      refused.push({ kind: r.kind, number: r.number, reason: error.message })
    }
  }
  return { recorded, existing, refused, remaining, statements }
}

export const recordSales: Command = { need: 'post', async run(c, b) {
  const { statements, ...result } = await planSales({ ...c, db: planningReads(c.db) }, b)
  if (statements.length) await run(c.db, [authority(c.actor, 'post'), ...statements])
  // A sale Pantry already booked from its card payment gives way to the invoice that names it.
  await followBooked(c.db)
  return { unit: 'minor', ...result, total: { sales: sum(result.recorded.filter(r => r.kind === 'sale'), r => r.total), refunds: sum(result.recorded.filter(r => r.kind === 'refund'), r => r.total) } }
} }

export async function describeSales(c: Context, b: Data) {
  const plan = await planSales({ ...c, db: planningReads(c.db) }, b), of = (kind: string) => plan.recorded.filter(r => r.kind === kind)
  return { count: Math.max(1, plan.recorded.length), value: sum(plan.recorded, r => r.total), source: [plan.recorded.map(r => [r.number, r.total, r.tax]), plan.existing.length, plan.refused],
    description: 'Record a shop’s sales and refunds', party: await contactName(c.db, b.customerId), sumLabel: 'Sales and refunds together',
    facts: [b.sales.seller ? `The file names its shop “${b.sales.seller}”` : 'The file names no shop', `Sales: ${of('sale').length}, ${plain(sum(of('sale'), r => r.total))}`, `Refunds: ${of('refund').length}, ${plain(sum(of('refund'), r => r.total))}`,
      `Already recorded: ${plan.existing.length}, left out: ${plan.refused.length}`, plan.remaining && `For the next call: ${plan.remaining}`, 'Nothing is sent and no money moves'] }
}
