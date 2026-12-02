// Accounting report exports saved as CSV (QuickBooks Online and Xero alike): a
// few title rows (company, report name, date), one header row, data rows
// (grouped reports put a group heading row before each group and a "Total …"
// row after it), a total row and sometimes a footer. See MOVE-IN.md.
import { cents, Fault, requireThat } from '../core'
import { csvSheet } from './spreadsheet-files'
import { csvRows } from '../statement-files'

export type Row = { row: number; group: string; cells: Record<string, string>; error?: string; links?: string[] }
export type Report = { title: string[]; header: string[]; rows: Row[]; totals: Row[] }

/** Header cells compared without case or the asterisk Xero puts on required columns. */
const lower = (s: string) => s.trim().toLowerCase().replace(/^\*/, '')
const EXPORTED_AT = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), [a-z]+ \d{1,2}, \d{4} \d{1,2}:\d{2} [AP]M(?: .+)?$/i

export function report(source: string, required: (string | string[])[], label: string, hint: string, mode?: 'list' | 'balance' | 'grouped'): Report {
  return reportRows(mode ? csvSheet(source) : csvRows(source).map((cells, i) => ({ cells, row: i + 1 })), required, label, hint, mode)
}

export function reportRows(all: { row: number; cells: string[]; error?: string; links?: string[] }[], required: (string | string[])[], label: string, hint: string, mode?: 'list' | 'balance' | 'grouped'): Report {
  const at = all.findIndex(r => required.every(h => r.cells.some(c => (typeof h === 'string' ? lower(c) === h : h.includes(lower(c))))))
  if (at < 0) throw new Fault(400, `${label}: no header row with ${required.join(', ')}. ${hint}`)
  const header = Array.from(all[at].cells, c => lower(c ?? ''))
  if (mode) {
    const named = header.filter(Boolean)
    requireThat(!all[at].error && new Set(named).size === named.length, `${label}: invalid or duplicate report headers`)
  }
  const rows: Row[] = [], totals: Row[] = []
  let group = ''
  for (let i = at + 1; i < all.length; i++) {
    const { cells: r, row, error, links } = all[i]
    const first = (r[0] ?? '').trim(), rest = r.slice(1).every(c => !c?.trim())
    const footer = rest && (/^(?:cash|accrual) basis\b/i.test(first) && /\d{4}/.test(first) || !!mode && EXPORTED_AT.test(first))
    const grouped = mode === 'grouped'
    const summaryCells = r.slice(1).every((v, i) => !v?.trim() || /amount|balance|debit|credit/i.test(header[i + 1] ?? ''))
    const isSummary = !rest && summaryCells && (mode === 'balance' || grouped) && (
      /^total$/i.test(first) || grouped && group && first.toLowerCase() === 'total for ' + group.toLowerCase()
    )
    if (!mode && !error && !links && /^total\b/i.test(first)) continue
    if (!error && !links && footer) continue
    if (isSummary && grouped && !error && !links) { group = ''; continue }
    if (!error && !links && rest && first && (!mode || grouped && (header[0] !== 'date' || !/^\d{1,4}[-/]/.test(first)))) {
      group = first; continue
    }
    if (!error && !links && r.every(c => !c?.trim())) continue
    const width = Math.max(r.length, header.length)
    const target = isSummary && mode === 'balance' ? totals : rows
    target.push({ row, group, error, links, cells: Object.fromEntries(Array.from({ length: width }, (_, j) => [header[j] || (j === 0 ? '' : `column ${j + 1}`), mode ? (r[j] ?? '') : (r[j] ?? '').trim()])) })
  }
  return { title: all.slice(0, at).map(r => r.cells.join(',').trim()).filter(Boolean), header, rows, totals }
}

/** A report amount: "1,234.56", "$1,234.56", "(1,234.56)" or "-1,234.56"; blank is zero. */
export const amount = (v: string, label: string) => v.trim() === '' ? 0 : cents(v.trim().replace(/^\((.*)\)$/, '-$1').replace(/^(-?)\$(?=\d)/, '$1'), label, { signed: true, zero: true })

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

/** An export's date cell: MM/DD/YYYY (a US company's exports), YYYY-MM-DD, or "31 Aug 2026". */
export function exportDate(value: string, label: string) {
  const v = value.trim()
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  const day = m ? iso(m[3], Number(m[1]) - 1, m[2]) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : written(v)
  requireThat(day && real(day), `${label}: "${v}" is not a date (MM/DD/YYYY, YYYY-MM-DD or 31 Aug 2026)`)
  return day
}
