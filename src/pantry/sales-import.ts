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
import { plain, sum } from './processor-payouts/shape'
import { checkOrigin, originKey, originOf, recordOrigin, shopClaims, shopInvoices, shopMemo, type Origin, type ShopLine } from './sales-origin'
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

type Saved = { id: string; number: string; kind: string; total: number; date: string; customerId: string; target: Data; lines: ShopLine[]; origin: Origin | null; key: string | null; originalPage?: boolean }
const EXPORT_KINDS = { sale: 'invoice', refund: 'credit' } as const

// Compare the same ordered, nonzero lines that go to prepareInvoice. Shop
// quantities are printed in the description and the rate is the whole net.
function shopLines(lines: Data[], accounts: Data, codes: Codes): ShopLine[] {
  return lines.filter(l => l.gross !== 0).map(l => {
    const { taxCode, tax } = lineTax(l, codes)
    const description = `${l.quantity > 1 ? l.quantity + ' × ' : ''}${l.description || l.kind}`.slice(0, 500).trim()
    const accountId = Object.hasOwn(accounts, l.kind) ? accounts[l.kind] : accounts.goods
    return { description, accountId: accountId.trim(), net: l.gross - tax, taxCode, tax }
  })
}

const lineFields = [
  ['tax', 'tax amount'], ['taxCode', 'tax code'], ['net', 'net amount'],
  ['accountId', 'income account'], ['description', 'description or quantity'],
] as const

function checkDetails(held: Saved, lines: ShopLine[], memo: string) {
  const compare = 'Compare the original shop record with the issued document before continuing.'
  requireThat(held.lines.length === lines.length,
    `${held.number} has a different line count in the books (${held.lines.length} booked, ${lines.length} submitted). ${compare}`, 409)
  for (const [i, line] of lines.entries()) {
    for (const [field, label] of lineFields) {
      if (held.lines[i][field] !== line[field]) {
        throw new Fault(409, `${held.number} line ${i + 1} has a different ${label} in the books. ${compare}`)
      }
    }
  }
  requireThat(held.target.memo === memo, `${held.number} has a different shop memo in the books. ${compare}`, 409)
}

async function planSales(c: Context, b: Data) {
  const sent = b.sales as Data, entity = await requireEntity(c.db), codes = await taxCodes(c.db, b)
  requireThat(sent.format === SALES_FORMAT && sent.unit === 'minor', `Sales come in the shape ${SALES_FORMAT}, in minor units`)
  const records: Data[] = [...(sent.sales ?? []).map((r: Data) => ({ ...r, kind: 'sale' as const })), ...(sent.refunds ?? []).map((r: Data) => ({ ...r, kind: 'refund' as const }))]
  requireThat(records.length > 0 && records.length <= RECORDS_PER_CALL, `Send 1 to ${RECORDS_PER_CALL} sales and refunds at a time`)
  const rows = await shopInvoices(c.db, b, records)
  const books = new Map<string, Saved>(rows.map(({ row: r, ...source }) => [r.number, {
    id: r.id, number: r.number, kind: r.void_date ? 'void' : r.status === 'issued' ? r.kind : r.status,
    total: r.total_cents, date: r.issue_date, customerId: r.customer_id, target: r, ...source,
  }]))
  const left = new Map<string, number>(rows.map(({ row: r }) => [r.number, r.total_cents - r.credited]))
  const page = await Promise.all(records.map(async r => {
    const origin = originOf(sent.seller, r)
    return { r, origin, key: await originKey(origin) }
  }))
  const claimed = await shopClaims(c.db, page, rows)
  const refusedSales = new Set<string>()
  const recorded: Data[] = [], existing: Data[] = [], refused: Data[] = [], statements: Sql[] = []
  const one = async ({ r, key, origin }: typeof page[number]) => {
    const kind = EXPORT_KINDS[origin.kind], held = books.get(r.number)
    if (r.currency !== entity.book_currency) throw new Fault(409, `It is in ${r.currency} and the books are kept in ${entity.book_currency}. Pantry never adds one currency to another.`)
    requireThat(sum(r.lines as Data[], l => l.gross) === r.total, `Its lines come to ${plain(sum(r.lines as Data[], l => l.gross))} and its total is ${plain(r.total)}`)
    requireThat(!claimed.has(key) || claimed.get(key) === held?.id, 'This shop ID may already be recorded under another number. Compare the shop records before continuing.', 409)
    const sale = r.kind === 'refund' ? books.get(r.saleNumber) : null
    if (r.kind === 'refund') {
      requireThat(sale, `Its sale ${r.saleNumber} is not in the books. Send the sale first.`, 409)
      requireThat(sale.kind === 'invoice', `Its sale ${r.saleNumber} is ${sale.kind} in the books, so there is nothing to credit.`, 409)
      requireThat(sale.customerId === b.customerId, `Its sale ${r.saleNumber} belongs to another customer`, 409)
      requireThat(!refusedSales.has(r.saleNumber.trim()), `The sale ${r.saleNumber} was refused on this page. Resolve it before crediting it.`, 409)
      requireThat(sale.origin?.kind === 'sale' && sale.key && claimed.get(sale.key) === sale.id,
        `Cannot verify a unique shop sale for ${r.saleNumber}. Resend the original sales page unchanged or ask the owner to compare the records.`, 409)
      requireThat(sale.origin.seller === origin.seller, 'The sale belongs to a different shop. Check the seller and saleNumber.', 409)
      if (r.saleId !== undefined) {
        requireThat(sale.origin.sourceId === r.saleId,
          `Cannot verify saleId against the shop sale for ${r.saleNumber}. Check the seller, saleId and saleNumber.`, 409)
      }
      if (held) requireThat(held.target.credit_for === sale.id, `${r.number} does not credit ${r.saleNumber}. Compare the original credit and sale.`, 409)
    }
    if (held) {
      requireThat(held.kind === kind && held.total === r.total && held.customerId === b.customerId && held.date === r.date,
        `${r.number} is already in the books as another record: ${held.kind} of ${plain(held.total)} on ${held.date}. Compare them before deciding.`, 409)
      checkOrigin(r.number, held.origin, origin)
    } else if (sale) {
      requireThat(r.total <= left.get(sale.number)!, `It is more than ${r.saleNumber} has left`, 409)
      requireThat(date(r.date) >= sale.date, 'Its date is before its sale')
    }
    const lines = shopLines(r.lines, b.accounts, codes), source = shopMemo(origin, r.reason).trim()
    if (held) {
      checkDetails(held, lines, source)
      existing.push({ ...origin, number: r.number, id: held.id, ...(held.originalPage && { verifiedFrom: 'originalPage' }) })
      return
    }
    const prepared = await prepareInvoice(c, { kind, number: r.number, customerId: b.customerId, creditFor: sale?.id, issueDate: r.date, dueDate: r.date, memo: source, post: true,
      lines: lines.map(l => ({ description: l.description, rate: plain(l.net), accountId: l.accountId, taxCode: l.taxCode })) }, { charged: lines.map(l => l.tax), target: sale?.target })
    statements.push(...prepared.statements, recordOrigin(c, key, prepared.id, origin))
    claimed.set(key, prepared.id)
    const target = { id: prepared.id, kind, status: 'issued', customer_id: b.customerId, issue_date: r.date, total_cents: r.total, early_offer: null, credit_for: sale?.id ?? null, memo: source }
    books.set(r.number, { id: prepared.id, number: r.number, kind, total: r.total, date: r.date, customerId: b.customerId, target, lines, origin, key })
    if (sale) left.set(sale.number, left.get(sale.number)! - r.total)
    else left.set(r.number, r.total)
    recorded.push({ ...origin, number: r.number, id: prepared.id, total: r.total, tax: sum(lines, l => l.tax) })
  }
  // A sale Pantry already booked from its card payment is followed in the same call, which costs statements too.
  const paid = new Set((await all(c.db, "SELECT payment_intent FROM pt_stripe_clearing_items WHERE status = 'posted' AND payment_intent IN (SELECT value FROM json_each(?))", JSON.stringify(records.map(r => r.payment?.reference).filter(Boolean)))).map(r => r.payment_intent))
  let remaining = 0, follows = 0
  for (const item of page) {
    if (statements.length + follows * FOLLOW_STATEMENTS >= STATEMENTS_PER_CALL || follows >= FOLLOWS) { remaining++; continue }
    const { r, origin } = item
    try { await one(item); if (paid.has(r.payment?.reference)) follows++ } catch (error) {
      if (!(error instanceof Fault)) throw error
      if (r.kind === 'sale') refusedSales.add(r.number.trim())
      refused.push({ ...origin, number: r.number, reason: error.message })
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
