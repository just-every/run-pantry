// VAT and GST codes, and the tax on a supplier bill. A code belongs to a
// country and says how it treats a sale or purchase. Its rate and posting
// account never change once saved: a new rate is a new code.
import { authority, who } from './access'
import { cents, requireThat, scale, text, uid, type Data } from './core'
import { all, audit, changed, one, q, run, type Sql } from './db'
import { dimensionTags, dimensionValues } from './dimensions'
import type { Context } from './context'
import { taxNameOf } from './tax-names'

export const TAX_NAMES = ['VAT', 'GST'] as const
export const TREATMENTS = ['standard', 'reduced', 'zero', 'exempt', 'reverse-charge'] as const
const UNTAXED = ['zero', 'exempt']
/** Printed supplier tax can be rounded on the whole invoice instead of each line. */
export const ROUNDING = 5

export function rateMilli(value: unknown) {
  const rate = text(String(value ?? ''), 'Rate')
  requireThat(/^\d{1,2}(\.\d{1,3})?$/.test(rate), 'Rate is a percentage with up to three decimals, like 8.875')
  const [whole, fraction = ''] = rate.split('.')
  return Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))
}

export async function parseTaxCode(db: D1Database, b: Data) {
  const country = text(b.country, 'Country', 2).toUpperCase()
  requireThat(/^[A-Z]{2}$/.test(country) && country !== 'US', 'Enter a two-letter country code, like IE or AU. A US sales tax code belongs to a state')
  requireThat(TAX_NAMES.includes(b.taxName), 'The tax is VAT or GST')
  requireThat(TREATMENTS.includes(b.treatment), 'Treatment is standard, reduced, zero, exempt or reverse-charge')
  const given = b.rate !== undefined && b.rate !== null && b.rate !== '', rate = given ? rateMilli(b.rate) : 0
  requireThat(rate <= 30000, 'The rate must be 30% or less')
  requireThat(UNTAXED.includes(b.treatment) ? rate === 0 : rate > 0, UNTAXED.includes(b.treatment)
    ? 'A zero-rated or exempt code has no rate' : 'Enter the rate for this treatment. A reverse-charge code takes the rate the business accounts for itself')
  const accounts = await all(db, "SELECT id FROM pt_accounts WHERE subtype = 'tax' AND active = 1")
  const accountId = b.accountId ? text(b.accountId, 'Tax account') : accounts.length === 1 ? accounts[0].id : null
  requireThat(accounts.some(a => a.id === accountId), 'Choose an active account with the tax role for this code')
  const reverse = b.treatment === 'reverse-charge'
  return { name: text(b.name, 'Tax code name', 100), country, taxName: b.taxName as string, treatment: b.treatment as string,
    accountId: accountId as string, rate: reverse ? 0 : rate, reverseRate: reverse ? rate : 0 }
}

/** Save a VAT or GST code, correct its name, or retire it. Records that used it keep it. */
export async function saveVatCode(c: Context, b: Data, current: Data | null) {
  if (current) {
    requireThat(current.active, 'This tax code is retired', 409)
    requireThat(b.retire === true || ['country', 'taxName', 'treatment', 'rate', 'accountId'].every(k => b[k] === undefined),
      'A saved rate stays with its code. Retire this code and add another', 409)
    const name = b.retire === true ? `Retired ${uid()}` : text(b.name, 'Tax code name', 100)
    await run(c.db, [authority(c.actor, 'post'),
      b.retire === true ? q('UPDATE pt_tax_codes SET active = 0, retired_name = name, name = ?, revision = ? WHERE id = ? AND revision = ? AND active = 1', name, uid(), current.id, b.revision)
        : q('UPDATE pt_tax_codes SET name = ?, revision = ? WHERE id = ? AND revision = ? AND active = 1', name, uid(), current.id, b.revision), changed(),
      audit(who(c.actor), b.retire === true ? 'tax-code.retire' : 'tax-code.update', 'tax-code', current.id, b.retire === true ? {} : { name })])
    return (await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', current.id))!
  }
  const p = await parseTaxCode(c.db, b), id = uid()
  await run(c.db, [authority(c.actor, 'post'),
    q(`INSERT INTO pt_tax_codes (id, name, rate_milli_percent, account_id, state, active, revision, country, tax_name, treatment, reverse_rate_milli_percent)
      VALUES (?, ?, ?, ?, '', 1, ?, ?, ?, ?, ?)`, id, p.name, p.rate, p.accountId, uid(), p.country, p.taxName, p.treatment, p.reverseRate),
    audit(who(c.actor), 'tax-code.create', 'tax-code', id, p)])
  return (await one(c.db, 'SELECT * FROM pt_tax_codes WHERE id = ?', id))!
}

export type TaxRole = 'net' | 'reverse' | 'tax' | null
export type BillLine = ReturnType<typeof dimensionTags> & {
  description: string; accountId: string; amount: number
  taxCode: string | null; tax: number; taxRole: TaxRole; taxAccountId: string | null
}

/** The tax on one purchase line. `amount` excludes tax. `tax` is the supplier's own figure, when it was read.
 *  `rounding` is wider only where one line adds up many charges the supplier rounded one by one. */
export function purchaseTax(codes: Map<string, Data>, l: Data, amount: number, label: string, rounding = ROUNDING): Pick<BillLine, 'taxCode' | 'tax' | 'taxRole' | 'taxAccountId'> {
  const has = (v: unknown) => v !== undefined && v !== null && v !== ''
  if (!has(l.taxCode)) {
    requireThat(!has(l.tax), `${label}: choose the VAT or GST code for its tax`)
    return { taxCode: null, tax: 0, taxRole: null, taxAccountId: null }
  }
  const code = codes.get(l.taxCode)
  requireThat(code, `${label}: choose an active VAT or GST code. Purchases do not take US sales tax codes`)
  const reverse = code.treatment === 'reverse-charge'
  const computed = scale(amount, reverse ? code.reverse_rate_milli_percent : code.rate_milli_percent, 100000)
  const tax = has(l.tax) ? cents(l.tax, `${label} tax`, { zero: true }) : computed
  requireThat(Math.abs(tax - computed) <= rounding && (computed > 0 || tax === 0), `${label}: the tax does not match its code's rate`)
  return { taxCode: code.id, tax, taxRole: reverse ? 'reverse' : 'net', taxAccountId: code.account_id }
}

export const purchaseCodes = async (db: D1Database) =>
  new Map((await all(db, 'SELECT * FROM pt_tax_codes WHERE country IS NOT NULL AND active = 1')).map(t => [t.id as string, t]))

/** What saved bill lines come to with the tax their supplier charges. Reverse-charge tax is never paid to the supplier. */
export async function linesWithTax(db: D1Database, lines: Data[], label: string) {
  const reverse = new Set((await all(db, "SELECT id FROM pt_tax_codes WHERE treatment = 'reverse-charge'")).map(t => t.id))
  return lines.reduce((sum, l) => sum + cents(l.amount, label, { zero: true }) + (l.tax && !reverse.has(l.taxCode) ? cents(l.tax, label, { zero: true }) : 0), 0)
}

/** Tax charged by the supplier becomes its own lines after the costs, so the bill still adds up to what is owed. */
export const withTaxLines = (costs: BillLine[]): BillLine[] => [...costs, ...costs.filter(l => l.taxRole === 'net' && l.tax > 0)
  .map(l => ({ ...l, description: `Tax on ${l.description}`.slice(0, 500), accountId: l.taxAccountId!, amount: l.tax, taxRole: 'tax' as const }))]

export const billLineStatements = (billId: string, lines: BillLine[]): Sql[] => lines.map((l, i) =>
  q('INSERT INTO pt_bill_lines (id, bill_id, line_no, description, account_id, amount_cents, class_name, location_name, project_name, tax_code, tax_cents, tax_role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    uid(), billId, i + 1, l.description, l.accountId, l.amount, ...dimensionValues(l), l.taxCode, l.tax, l.taxRole))

/** Reverse charge: the business owes the tax and reclaims it, in the same entry. */
export const reverseChargePostings = (lines: Data[]) => lines.filter(l => l.tax_role === 'reverse' && l.tax_cents > 0).flatMap(l => [
  { ...dimensionTags(l), accountId: l.tax_account_id, debit: l.tax_cents, credit: 0, memo: `Reverse charge reclaimed on ${l.description}`.slice(0, 500) },
  { ...dimensionTags(l), accountId: l.tax_account_id, debit: 0, credit: l.tax_cents, memo: `Reverse charge due on ${l.description}`.slice(0, 500) }])

/** The tax's own name on a document: VAT, GST or HST where its codes say so. */
export async function taxLabel(db: D1Database, codes: unknown[]) {
  const rows = await all(db, 'SELECT tax_name, country, rate_milli_percent FROM pt_tax_codes WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(codes.filter(Boolean)))
  return taxNameOf(rows)
}

/** The VAT or GST rate of each code as a document prints it beside the line's amount. A US rate has its own names and stays in the total. */
export async function printedRates(db: D1Database, codes: unknown[]) {
  const rows = await all(db, 'SELECT id, rate_milli_percent, treatment FROM pt_tax_codes WHERE country IS NOT NULL AND id IN (SELECT value FROM json_each(?))', JSON.stringify(codes.filter(Boolean)))
  const rates = new Map(rows.map(r => [r.id, r.treatment === 'reverse-charge' ? 'Reverse charge' : r.treatment === 'exempt' ? 'Exempt' : `${r.rate_milli_percent / 1000}%`]))
  return codes.map(code => code === 'exempt' ? 'Exempt' : rates.get(code) ?? '')
}

/** What a sale's document calls itself. In Australia a customer reclaims the GST only from one that says it is a tax invoice, and corrects it from an adjustment note. */
export async function invoiceTitle(db: D1Database, codes: unknown[], tax: number, credit = false) {
  const australian = tax > 0 && await one(db, "SELECT 1 FROM pt_tax_codes WHERE country = 'AU' AND id IN (SELECT value FROM json_each(?))", JSON.stringify(codes.filter(Boolean)))
  return credit ? australian ? 'Adjustment note' : 'Credit' : australian ? 'Tax invoice' : 'Invoice'
}
