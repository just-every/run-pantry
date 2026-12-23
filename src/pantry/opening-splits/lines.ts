// The lines of one moved-in item, as the old books or a person gave them,
// brought to the amount that was open at the move.
import { cents, moneyText, optionalText, requireThat, scale, text, type Data } from '../core'
import { shares } from '../shares'
import { ROUNDING } from '../vat'
import type { ItemKind, SplitLine } from './store'

/** The open part of a document's lines. What was paid before the move took its share of every line, by the same rounding a payment uses. */
export function openPart(lines: SplitLine[], total: number, open: number): SplitLine[] {
  if (total === open) return lines
  const part = shares(lines.flatMap(l => [l.net, l.tax]), total, open)
  return lines.map((l, i) => ({ ...l, net: part[2 * i], tax: part[2 * i + 1] }))
}
export const sum = (lines: SplitLine[]) => lines.reduce((n, l) => n + l.net + l.tax, 0)

/** Refuses a code that does not fit the tax a line carries. The tax itself always comes from the old books. */
export function fits(kind: ItemKind, l: SplitLine, codes: Map<string, Data>, label: string) {
  if (l.taxCode === null) return
  if (l.taxCode === 'none') return requireThat(l.tax === 0, `${label} carries tax of ${moneyText(l.tax)}, so it needs a tax code`)
  const code = codes.get(l.taxCode)
  requireThat(code, `${label}: tax code ${l.taxCode} is not in Pantry`)
  requireThat(kind === 'invoice' || code.country, `${label}: a US sales tax code belongs to sales`)
  requireThat(kind === 'invoice' || code.treatment !== 'reverse-charge', `${label}: reverse charge on a bill that moved in open is not worked out here. Leave this item without lines and add both sides of its tax to the return by hand`)
  const expected = scale(Math.abs(l.net), code.rate_milli_percent, 100000), tax = l.net < 0 ? -l.tax : l.tax
  requireThat(Math.abs(tax - expected) <= ROUNDING && (code.rate_milli_percent > 0 || tax === 0), `${label}: tax of ${moneyText(l.tax)} on ${moneyText(l.net)} does not fit ${code.name}`)
}

const NOT_A_LINE = ['receivable', 'payable', 'bank', 'tax', 'retained']
/** Lines as given: every amount in the item's own currency, tax apart from net. */
export function givenLines(kind: ItemKind, number: string, given: Data[], accounts: Map<string, Data>, codes: Map<string, Data>): SplitLine[] {
  return given.map((l, i) => {
    const label = `${number}, line ${i + 1}`, account = l.accountId ? accounts.get(text(l.accountId, `${label} account`)) : null
    requireThat(!l.accountId || account, `${label}: that account is not in the books`)
    requireThat(!account || !NOT_A_LINE.includes(account.subtype), `${label}: ${account?.name} is not an income or cost account. Give tax as tax, not as a line of its own`)
    const line: SplitLine = { description: optionalText(l.description, `${label} description`, 300) || account?.name || `Line ${i + 1}`, accountId: account?.id ?? null,
      net: cents(l.net, `${label} amount before tax`, { signed: true, zero: true }), tax: cents(l.tax ?? '0', `${label} tax`, { signed: true, zero: true }),
      taxName: optionalText(l.taxName, `${label} tax name`, 100), taxCode: l.taxCode ? text(l.taxCode, `${label} tax code`) : null }
    requireThat(line.net || line.tax, `${label} has no amount`)
    fits(kind, line, codes, label)
    return line
  })
}

/** Given lines, as the open amount in book cents. They come to what is open, or to the whole document when it was part-paid before the move. */
export function toOpen(item: Data, lines: SplitLine[]): SplitLine[] {
  const total = sum(lines), open: number = item.foreign_open ?? item.open, unit = item.foreign_currency ? `${item.foreign_currency} ${(open / 100).toFixed(2)}` : moneyText(open)
  const whole = item.foreign_currency || item.kind === 'vendor-credit' ? total > open : String(item.memo).includes(`original amount ${moneyText(total)}`)
  requireThat(total === open || whole, `The lines of ${item.number} come to ${(total / 100).toFixed(2)}. They must come to what was open at the move, ${unit}, or to the whole document as the old books had it`)
  return openPart(openPart(lines, total, open), open, item.open)
}
