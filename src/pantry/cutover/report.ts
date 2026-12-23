// Accounting report exports saved as CSV (QuickBooks Online and Xero alike): a
// few title rows (company, report name, date), one header row, data rows
// (grouped reports put a group heading row before each group and a "Total …"
// row after it), a total row and sometimes a footer. See MOVE-IN.md.
import { cents, Fault, requireThat } from '../core'
import { csvRows } from '../statement-files'
import { homeCurrency } from '../../money'

/** `path`: the headings above the row from the outermost, joined as QuickBooks writes a sub-customer's full name ("Oak Street:Unit 4"). */
export type Row = { row: number; group: string; path: string; cells: Record<string, string> }
export type Report = { title: string[]; header: string[]; rows: Row[] }

/** Header cells compared without case or the asterisk Xero puts on required columns. */
const lower = (s: string) => s.trim().toLowerCase().replace(/^\*/, '')

export function report(source: string, required: string[], label: string, hint: string, flat = false): Report {
  const all = csvRows(source)
  const at = all.findIndex(r => required.every(h => r.some(c => lower(c) === h)))
  if (at < 0) throw new Fault(400, `${label}: no header row with ${required.join(', ')}. ${hint}`)
  const header = all[at].map(lower)
  const rows: Row[] = []
  // Headings still open, outermost first: after "Total for" a sub-customer, rows belong to the customer above it again.
  // With none left open the last one stands, for a closing balance printed after its account's total.
  const open: string[] = []
  let group = ''
  const close = (name: string) => {
    const at = open.findLastIndex(g => name === g.toLowerCase() || name.startsWith(`${g.toLowerCase()} with sub`))
    if (at >= 0) open.length = at
    group = open.at(-1) ?? group
  }
  for (let i = at + 1; i < all.length; i++) {
    const r = all[i], first = (r[0] ?? '').trim(), rest = r.slice(1).every(c => c.trim() === '')
    // "Total for Oak Street" closes a group; "Total Tents" can be a customer.
    if (/^total( for .*)?$/i.test(first) || (/^total\b/i.test(first) && group && !rest)) { close(first.replace(/^total( for)?\s*/i, '').toLowerCase()); continue }
    // A plain list has no groups: a row with only a name is a record. Its footer is the time of the export.
    if (rest && first && flat) { if (/\b\w+day, \w+ \d{1,2}, \d{4}\b/i.test(first)) continue }
    else if (rest && first) {
      if (/basis/i.test(first) && /\d{4}/.test(first)) continue // QuickBooks' footer: "Accrual Basis Wednesday, October 1, 2026 09:12 AM"
      open.push(first); group = first; continue
    }
    if (r.every(c => c.trim() === '')) continue
    rows.push({ row: i + 1, group, path: open.join(':') || group, cells: Object.fromEntries(header.map((h, j) => [h, (r[j] ?? '').trim()])) })
  }
  return { title: all.slice(0, at).map(r => r.join(',').trim()).filter(Boolean), header, rows }
}

/** A report amount: "1,234.56", "$1,234.56", "(1,234.56)" or "-1,234.56"; blank is zero. */
export const amount = (v: string, label: string) => v.trim() === '' ? 0 : cents(v.replace(/\$/g, '').replace(/^\((.*)\)$/, '-$1'), label, { signed: true, zero: true })

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const month = (name: string) => MONTHS.findIndex(m => m === name.toLowerCase() || (name.length === 3 && m.startsWith(name.toLowerCase())))
const iso = (y: string, m: number, d: string) => `${y}-${String(m + 1).padStart(2, '0')}-${d.padStart(2, '0')}`
const real = (x: string) => { const t = new Date(x + 'T00:00:00Z'); return !isNaN(t.getTime()) && t.toISOString().slice(0, 10) === x }

/** A date written as "August 31, 2026" or "31 August 2026" (or "31 Aug 2026"), or null. */
function written(s: string): string | null {
  let m = /^(\w+) (\d{1,2}), (\d{4})$/.exec(s.trim())
  if (m && month(m[1]) >= 0) return iso(m[3], month(m[1]), m[2])
  m = /^(\d{1,2}) (\w+),? (\d{4})$/.exec(s.trim())
  if (m && month(m[2]) >= 0) return iso(m[3], month(m[2]), m[1])
  return null
}

/** The as-of date in a report's title rows: "As of August 31, 2026" (QuickBooks, Xero US) or "As at 31 August 2026" (Xero). */
export function asOf(title: string[]): string | null {
  for (const t of title) {
    const m = /as (?:of|at) ([\w ,]+\d{4})/i.exec(t)
    const day = m && written(m[1])
    if (day) return day
  }
  return null
}

/** The last day of "For the period 1 August 2026 to 31 August 2026" in a report's title rows. */
export function periodEnd(title: string[]): string | null {
  for (const t of title) {
    const m = / to ([\w ,]+\d{4})\s*$/i.exec(t.replace(/^"|"$/g, ''))
    const day = m && written(m[1])
    if (day) return day
  }
  return null
}

const slashed = (value: string) => /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim())

/** Reads one organisation's date cells: DD/MM/YYYY or MM/DD/YYYY, YYYY-MM-DD, or "31 Aug 2026".
 * All its exports are written the same way round. A day above 12 anywhere in them shows which; otherwise the books' country does. */
export function exportDates(values: string[]) {
  const over = (part: 1 | 2) => values.find(v => Number(slashed(v)?.[part]) > 12)
  const day = over(1), month = over(2)
  requireThat(!day || !month, `"${day}" only reads day first and "${month}" only month first. Export every file with the same date format`)
  const dayFirst = !!day || !month && !['USD', 'CAD'].includes(homeCurrency())
  return (value: string, label: string) => {
    const v = value.trim(), m = slashed(v), [d, n] = dayFirst ? [1, 2] : [2, 1]
    const read = m ? iso(m[3], Number(m[n]) - 1, m[d]) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : written(v)
    requireThat(read && real(read), `${label}: "${v}" is not a date (${dayFirst ? 'DD/MM/YYYY' : 'MM/DD/YYYY'}, YYYY-MM-DD or 31 Aug 2026)`)
    return read
  }
}
