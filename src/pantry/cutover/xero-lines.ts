// What an open invoice or bill is made of, from the line rows of Xero's sales
// invoice and bill exports: each line's account, amount, tax rate name and tax.
// These column names come from Xero's published import template and synthetic
// files. They were never checked against a real export. A file that does not add
// up gives no lines, and the item stays named as one whose tax is not known.
import { openPart, sum } from '../opening-splits/lines'
import type { SplitLine } from '../opening-splits/store'
import { amount, type Row } from './report'
import type { Account } from './source'

type Line = Omit<SplitLine, 'accountId'> & { account: string | null }

/** The open part of the document's lines, or why they cannot be read. */
export function xeroLines(rows: Row[], total: number, open: number, home: string, lookup: (code: string) => Account | undefined): { lines: Line[] } | { unread: string } {
  const cell = (r: Row, k: string) => (r.cells[k] ?? '').trim(), currency = cell(rows[0], 'currency')
  if (currency && currency.toUpperCase() !== home) return { unread: `it is in ${currency}` }
  const used = rows.filter(r => cell(r, 'lineamount'))
  if (!used.length) return { unread: 'the file has no LineAmount' }
  let taxTotal: number, read: { row: Row; value: number; tax: number }[]
  try {
    taxTotal = amount(cell(rows[0], 'taxtotal'), 'TaxTotal')
    read = used.map(row => ({ row, value: amount(cell(row, 'lineamount'), 'LineAmount'), tax: amount(cell(row, 'taxamount') || '0', 'TaxAmount') }))
  } catch (e) { return { unread: (e as Error).message } }
  const lines = read.reduce((n, l) => n + l.value, 0), tax = read.reduce((n, l) => n + l.tax, 0)
  if (tax !== taxTotal) return { unread: 'the tax on its lines does not come to its TaxTotal' }
  // LineAmount is before tax on a document written without tax, and includes it on one written with tax.
  const inside = lines === total && taxTotal !== 0
  if (!inside && lines + taxTotal !== total) return { unread: 'its lines do not come to its Total' }
  const whole = read.filter(l => l.value || l.tax).map(({ row, value, tax }) => {
    const code = cell(row, 'accountcode'), account = code ? lookup(code) : undefined, name = cell(row, 'taxtype')
    return { description: (cell(row, 'description') || account?.name || `Row ${row.row}`).slice(0, 300), account: account?.subtype === 'other' ? account.name : null, accountId: null, net: inside ? value - tax : value, tax, taxName: name.slice(0, 100), taxCode: !name && !tax ? 'none' : null }
  })
  if (sum(whole) !== total) return { unread: 'its lines do not come to its Total' }
  return { lines: openPart(whole, total, open).map(({ accountId: _none, ...l }) => l as Line) }
}
