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

function detailDifference(a: ShopLine[], b: ShopLine[], memo: string, otherMemo: string) {
  if (a.length !== b.length) return 'line count'
  for (const [i, line] of a.entries()) {
    for (const [field, label] of lineFields) {
      if (line[field] !== b[i][field]) return `line ${i + 1} ${label}`
    }
  }
  if (memo !== otherMemo) return 'shop memo'
}

type Proposal = { r: Data; origin: Origin; key: string; lines: ShopLine[]; source: string }

// Compare both unique claims before spending any of the page's posting budget.
// A third copy of either version shares the same refusal by number.
function pageConflicts(proposals: Proposal[]) {
  const conflicts = new Map<string, string>()
  const numbers = new Map<string, Proposal>(), ids = new Map<string, string>()
  for (const item of proposals) {
    const { r, origin, key, lines, source } = item
    const number = ids.get(key)
    if (number && number !== r.number) {
      conflicts.set(number, 'document number for the same shop ID')
      conflicts.set(r.number, 'document number for the same shop ID')
    }
    ids.set(key, r.number)
    const prior = numbers.get(r.number)
    if (!prior) { numbers.set(r.number, item); continue }
    const difference = prior.key !== key ? 'shop ID or record kind'
      : prior.origin.paymentReference !== origin.paymentReference ? 'payment reference'
      : prior.origin.saleNumber !== origin.saleNumber ? 'parent sale number'
      : prior.r.date !== r.date ? 'date'
      : prior.r.total !== r.total ? 'total'
      : detailDifference(prior.lines, lines, prior.source, source)
    if (difference) conflicts.set(r.number, difference)
  }
  return conflicts
}

type TaxAmounts = Pick<ShopLine, 'taxCode' | 'net' | 'tax'>
type Amounts = { net: number; tax: number }
type TaxBalance = Map<string, Amounts>

// Keep the actual cents the shop charged. A refund can split or combine
// lines, but cannot borrow taxable net or tax from a different code.
function applyLine(balance: TaxBalance, line: TaxAmounts, sign: 1 | -1) {
  const left = balance.get(line.taxCode) ?? { net: 0, tax: 0 }
  balance.set(line.taxCode, { net: left.net + sign * line.net, tax: left.tax + sign * line.tax })
}

function byCode(lines: ShopLine[]) {
  const balance: TaxBalance = new Map()
  for (const line of lines) applyLine(balance, line, 1)
  return balance
}

function refundTaxIssue(sale: string, left: TaxBalance, requested: TaxBalance, codes: Codes) {
  function compare(amount: Amounts, available: Amounts, label: string) {
    if (amount.net <= available.net && amount.tax <= available.tax) return
    return `Sale ${sale} has ${plain(available.net)} net and ${plain(available.tax)} tax left ${label}. The refund requests ${plain(amount.net)} net and ${plain(amount.tax)} tax.`
  }
  for (const [code, amount] of requested) {
    const name = codes.rates.find(rate => rate.id === code)?.name ?? code
    const issue = compare(amount, left.get(code) ?? { net: 0, tax: 0 }, `for ${name}`)
    if (issue) return issue
  }
  // A previous credit may have used a code missing from the sale. It still
  // reduced the invoice, even though it did not use up the requested code.
  function total(balance: TaxBalance) {
    const amounts = [...balance.values()]
    return { net: sum(amounts, a => a.net), tax: sum(amounts, a => a.tax) }
  }
  return compare(total(requested), total(left), 'across all codes')
}

async function refundable(db: D1Database, sales: Saved[]) {
  const balances = new Map(sales.map(sale => [sale.id, {
    gross: sale.total - sale.target.credited, byCode: byCode(sale.lines),
  }]))
  if (!balances.size) return balances
  // Count every issued credit against its parent, including ones entered
  // outside the shop import and ones still on account.
  const credits = await all<TaxAmounts & { parent: string }>(db, `SELECT c.credit_for AS parent, l.tax_code AS taxCode,
      SUM(l.amount_cents) AS net, SUM(l.tax_cents) AS tax
    FROM pt_invoices c JOIN pt_invoice_lines l ON l.invoice_id=c.id
    WHERE c.credit_for IN (SELECT value FROM json_each(?)) AND c.kind='credit' AND c.status='issued' AND c.void_date IS NULL
    GROUP BY c.credit_for, l.tax_code`, JSON.stringify([...balances.keys()]))
  for (const line of credits) applyLine(balances.get(line.parent)!.byCode, line, -1)
  return balances
}

async function planSales(c: Context, b: Data) {
  const sent = b.sales as Data, entity = await requireEntity(c.db), codes = await taxCodes(c.db, b)
  requireThat(sent.format === SALES_FORMAT && sent.unit === 'minor', `Sales come in the shape ${SALES_FORMAT}, in minor units`)
  const records: Data[] = [...(sent.sales ?? []).map((r: Data) => ({ ...r, kind: 'sale' as const })), ...(sent.refunds ?? []).map((r: Data) => ({ ...r, kind: 'refund' as const }))]
  requireThat(records.length > 0 && records.length <= RECORDS_PER_CALL, `Send 1 to ${RECORDS_PER_CALL} sales and refunds at a time`)
  // Invoice numbers are trimmed on issue. Keep the original request intact for legacy verification.
  for (const r of records) {
    r.number = r.number.trim()
    if (r.kind === 'refund') r.saleNumber = r.saleNumber.trim()
  }
  const rows = await shopInvoices(c.db, b, records)
  const books = new Map<string, Saved>(rows.map(({ row: r, ...source }) => [r.number, {
    id: r.id, number: r.number, kind: r.void_date ? 'void' : r.status === 'issued' ? r.kind : r.status,
    total: r.total_cents, date: r.issue_date, customerId: r.customer_id, target: r, ...source,
  }]))
  const parents = new Set(records.filter(r => r.kind === 'refund').map(r => r.saleNumber))
  const left = await refundable(c.db, [...books.values()].filter(s => parents.has(s.number) && s.kind === 'invoice'))
  const taxIssues: string[] = []
  const page = await Promise.all(records.map(async r => {
    const origin = originOf(sent.seller, r)
    return { r, origin, key: await originKey(origin) }
  }))
  const claimed = await shopClaims(c.db, page, rows)
  const refusedSales = new Set<string>()
  const recorded: Data[] = [], existing: Data[] = [], refused: Data[] = [], statements: Sql[] = []
  function checkParent(sale: Saved, { r, origin }: typeof page[number]) {
    requireThat(sale.kind === 'invoice', `Its sale ${r.saleNumber} is ${sale.kind} in the books, so there is nothing to credit.`, 409)
    requireThat(sale.customerId === b.customerId, `Its sale ${r.saleNumber} belongs to another customer`, 409)
    requireThat(sale.origin?.kind === 'sale' && sale.key && claimed.get(sale.key) === sale.id,
      `Cannot verify a unique shop sale for ${r.saleNumber}. Resend the original sales page unchanged or ask the owner to compare the records.`, 409)
    requireThat(sale.origin.seller === origin.seller, 'The sale belongs to a different shop. Check the seller and saleNumber.', 409)
    if (r.saleId !== undefined) {
      requireThat(sale.origin.sourceId === r.saleId,
        `Cannot verify saleId against the shop sale for ${r.saleNumber}. Check the seller, saleId and saleNumber.`, 409)
    }
  }
  // A bad parent reference cannot compete with a valid refund. Compare
  // versions before reserving any credit, so continuation sees the same clash.
  const candidates: Proposal[] = []
  function hasParent(item: typeof page[number]) {
    const { r } = item, sale = books.get(r.saleNumber)
    if (sale) {
      checkParent(sale, item)
      return true
    }
    return candidates.some(p => p.origin.kind === 'sale' && p.r.number === r.saleNumber &&
      (r.saleId === undefined || p.origin.sourceId === r.saleId))
  }
  const inputs = page.map(item => {
    const { r, origin, key } = item
    try {
      requireThat(r.number, 'Number is required')
      if (r.currency !== entity.book_currency) throw new Fault(409, `It is in ${r.currency} and the books are kept in ${entity.book_currency}. Pantry never adds one currency to another.`)
      const gross = sum(r.lines as Data[], l => l.gross)
      requireThat(gross === r.total, `Its lines come to ${plain(gross)} and its total is ${plain(r.total)}`)
      requireThat(!claimed.has(key) || claimed.get(key) === books.get(r.number)?.id, 'This shop ID may already be recorded under another number. Compare the shop records before continuing.', 409)
      const proposed = { ...item, lines: shopLines(r.lines, b.accounts, codes), source: shopMemo(origin, r.reason).trim() }
      // Only unbooked records compete. Replays must match the issued document.
      if (!books.has(r.number) && (r.kind === 'sale' || hasParent(item))) candidates.push(proposed)
      return proposed
    } catch (error) {
      if (!(error instanceof Fault)) throw error
      return { ...item, error }
    }
  })
  const conflicts = pageConflicts(candidates)
  const one = async (item: Proposal) => {
    const { r, key, origin, lines, source } = item
    const kind = EXPORT_KINDS[origin.kind], held = books.get(r.number)
    const sale = r.kind === 'refund' ? books.get(r.saleNumber) : null
    if (r.kind === 'refund') {
      requireThat(sale, `Its sale ${r.saleNumber} is not in the books. Send the sale first.`, 409)
      checkParent(sale, item)
      if (held) requireThat(held.target.credit_for === sale.id, `${r.number} does not credit ${r.saleNumber}. Compare the original credit and sale.`, 409)
    }
    if (held) {
      requireThat(held.kind === kind && held.total === r.total && held.customerId === b.customerId && held.date === r.date,
        `${r.number} is already in the books as another record: ${held.kind} of ${plain(held.total)} on ${held.date}. Compare them before deciding.`, 409)
      checkOrigin(r.number, held.origin, origin)
      const difference = detailDifference(held.lines, lines, held.target.memo, source)
      requireThat(!difference, `${r.number} has a different ${difference} in the books. Compare the original shop record with the issued document before continuing.`, 409)
      existing.push({ ...origin, number: r.number, id: held.id, ...(held.originalPage && { verifiedFrom: 'originalPage' }) })
      return
    }
    const balance = sale && left.get(sale.id)
    if (sale) {
      requireThat(balance, 'Cannot verify the remaining credit for this sale', 409)
      requireThat(r.total <= balance.gross, `It is more than ${r.saleNumber} has left`, 409)
      requireThat(date(r.date) >= sale.date, 'Its date is before its sale')
      const issue = refundTaxIssue(sale.number, balance.byCode, byCode(lines), codes)
      if (issue) {
        taxIssues.push(`Left out ${r.number}. ${issue}`)
        throw new Fault(409, `${issue} Check the refund’s tax code and amounts against the sale and earlier credits.`)
      }
    }
    const prepared = await prepareInvoice(c, { kind, number: r.number, customerId: b.customerId, creditFor: sale?.id, issueDate: r.date, dueDate: r.date, memo: source, post: true,
      lines: lines.map(l => ({ description: l.description, rate: plain(l.net), accountId: l.accountId, taxCode: l.taxCode })) }, { charged: lines.map(l => l.tax), target: sale?.target })
    statements.push(...prepared.statements, recordOrigin(c, key, prepared.id, origin))
    claimed.set(key, prepared.id)
    const target = { id: prepared.id, kind, status: 'issued', customer_id: b.customerId, issue_date: r.date, total_cents: r.total, early_offer: null, credit_for: sale?.id ?? null, memo: source }
    books.set(r.number, { id: prepared.id, number: r.number, kind, total: r.total, date: r.date, customerId: b.customerId, target, lines, origin, key })
    // Only a newly prepared credit consumes the balance for the next row.
    if (balance) {
      balance.gross -= r.total
      for (const line of lines) applyLine(balance.byCode, line, -1)
    } else if (parents.has(r.number)) {
      left.set(prepared.id, { gross: r.total, byCode: byCode(lines) })
    }
    recorded.push({ ...origin, number: r.number, id: prepared.id, total: r.total, tax: sum(lines, l => l.tax) })
  }
  // A sale Pantry already booked from its card payment is followed in the same call, which costs statements too.
  const paid = new Set((await all(c.db, "SELECT payment_intent FROM pt_stripe_clearing_items WHERE status = 'posted' AND payment_intent IN (SELECT value FROM json_each(?))", JSON.stringify(records.map(r => r.payment?.reference).filter(Boolean)))).map(r => r.payment_intent))
  let remaining = 0, follows = 0
  for (const item of inputs) {
    const { r, origin } = item, conflict = conflicts.get(r.number)
    try {
      if (conflict) throw new Fault(409, `Conflicting ${conflict} on this page for ${r.number}. Check the shop records and resend one correct version.`)
      if (r.kind === 'refund' && refusedSales.has(r.saleNumber)) throw new Fault(409, `The sale ${r.saleNumber} was refused on this page. Resolve it before crediting it.`)
      if (statements.length + follows * FOLLOW_STATEMENTS >= STATEMENTS_PER_CALL || follows >= FOLLOWS) { remaining++; continue }
      if ('error' in item) throw item.error
      await one(item)
      if (paid.has(r.payment?.reference)) follows++
    } catch (error) {
      if (!(error instanceof Fault)) throw error
      if (r.kind === 'sale') refusedSales.add(r.number)
      refused.push({ ...origin, number: r.number, reason: error.message })
    }
  }
  return { recorded, existing, refused, remaining, statements, conflicts, taxIssues }
}

export const recordSales: Command = { need: 'post', async run(c, b) {
  const { statements, conflicts, taxIssues, ...result } = await planSales({ ...c, db: planningReads(c.db) }, b)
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
      `Already recorded: ${plan.existing.length}, left out: ${plan.refused.length}`,
      ...Array.from(plan.conflicts, ([number, field]) => `Left out ${number} because the records disagree on the ${field}`),
      ...plan.taxIssues,
      plan.remaining && `For the next call: ${plan.remaining}`, 'Nothing is sent and no money moves'] }
}
