// The tax a journal line books. A line on a tax account can carry the tax code,
// the side it counts on and the amount before tax, so the VAT, GST and sales tax
// reports count it on the entry date. A tax line without them is still allowed,
// and the reports list it as left out.
import { cents, requireThat, scale, text, type Data } from './core'
import { all } from './db'
import { ROUNDING } from './vat'

export const TAX_SIDES = ['sales', 'purchases'] as const
export type LineTax = { taxCode: string; taxSide: typeof TAX_SIDES[number]; taxNet: number }

/** How to count the tax of a posted entry, also when its month is locked. The balance stays as it is. */
export const COUNT_LATER = 'post one journal in an open month with two lines for that tax on the same tax account: one that undoes the original debit or credit, without a code, and one that repeats it with taxCode, taxSide and taxNet. The balance stays the same and the tax counts in that open month.'

export function lineTax(l: Data, label: string): Partial<LineTax> {
  const given = (['taxCode', 'taxSide', 'taxNet'] as const).filter(k => l[k] !== undefined && l[k] !== null && l[k] !== '')
  if (!given.length) return {}
  requireThat(given.length === 3, `${label}: a tax line needs its code, its side and the amount before tax together`)
  requireThat(TAX_SIDES.includes(l.taxSide), `${label}: the tax side is sales or purchases`)
  return { taxCode: text(l.taxCode, `${label} tax code`), taxSide: l.taxSide, taxNet: cents(l.taxNet, `${label} amount before tax`) }
}

/** The code is active, charges tax, posts to the line's own account and fits the line's amounts. */
export async function checkLineTax(db: D1Database, lines: ({ accountId: string; debit: number; credit: number } & Partial<LineTax>)[]) {
  if (!lines.some(l => l.taxCode)) return
  const codes = new Map((await all(db, 'SELECT * FROM pt_tax_codes WHERE active = 1')).map(t => [t.id as string, t]))
  for (const [i, l] of lines.entries()) {
    if (!l.taxCode) continue
    const label = `Line ${i + 1}`, code = codes.get(l.taxCode)
    requireThat(code && (code.country || l.taxSide === 'sales'), `${label}: choose an active tax code. Purchases take a VAT or GST code`)
    requireThat(code.rate_milli_percent > 0, `${label}: ${code.name} charges no tax, so no tax line can carry it`)
    requireThat(l.accountId === code.account_id, `${label}: put the tax on the account of its code`)
    const tax = l.debit + l.credit, computed = scale(l.taxNet!, code.rate_milli_percent, 100000)
    // One line may add up a day or month of sales, each rounded on its own.
    requireThat(Math.abs(tax - computed) <= Math.max(ROUNDING, Math.round(computed / 100)), `${label}: the tax does not fit its amount before tax at the rate of ${code.name}`)
  }
}
