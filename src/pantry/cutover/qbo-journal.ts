import { Buffer } from 'node:buffer'
import { Fault, requireThat, text, usd, type Data } from '../core'
import { amount, exportDate } from './report'
import { worksheetRows } from './spreadsheet-files'
import type { collector, Package, Parsed } from './source'

const hint = 'Export the Journal report from QuickBooks Online with its title and Date, Transaction Type, Account, Debit and Credit columns.'
const columns = {
  date: ['date', 'transaction date'], type: ['transaction type'], num: ['num', '#'],
  name: ['name'], memo: ['memo/description', 'line description'], account: ['account', 'full name'],
  split: ['split'], debit: ['debit'], credit: ['credit'],
} as const
const required = ['date', 'type', 'account', 'debit', 'credit'] as const
const emptyDash = (value: string) => /^[-–—]$/.test(value) ? '' : value

export function journalUpload(file: Data): Package['files'][string] {
  const name = text(file.name, 'Journal file name', 200)
  if (/\.csv$/i.test(name) && typeof file.content === 'string' && file.base64 == null) return { name, content: file.content }
  const { base64 } = file
  requireThat(/\.(csv|xlsx)$/i.test(name) && file.content == null && typeof base64 === 'string' && base64.length > 0 && base64.length <= Math.ceil(2_000_000 / 3) * 4 && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64), 'Upload the QuickBooks Journal as CSV or Excel .xlsx (up to 2 MB)')
  if (/\.xlsx$/i.test(name)) return { name, content: '', base64 }
  const bytes = Buffer.from(base64, 'base64')
  requireThat(bytes.length <= 2_000_000, 'Journal CSV exceeds 2 MB')
  let content: string
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Fault(400, 'Save the QuickBooks Journal CSV as UTF-8 or upload the Excel .xlsx export') }
  return { name, content, base64 }
}

export function parseJournal(file: Package['files'][string], cutoverDate: string, c: ReturnType<typeof collector>) {
  const { rows } = worksheetRows(file)
  const cellText = (value?: string) => (value ?? '').trim()
  const title = rows.findIndex(r => r.cells.some(v => /^journal(?: report)?$/i.test(cellText(v))) && r.cells.filter(v => cellText(v)).length === 1)
  const header = rows.findIndex((r, i) => i > title && required.every(key => r.cells.some(v => (columns[key] as readonly string[]).includes(cellText(v).toLowerCase()))))
  requireThat(title >= 0 && header > title && !rows[header].error, hint)
  const names = Array.from(rows[header].cells, cellText)
  const nonempty = names.filter(Boolean).map(v => v.toLowerCase())
  requireThat(names.length <= 100 && new Set(nonempty).size === nonempty.length && rows.length <= 10_001, 'The Journal needs unique column headings and may have up to 10,000 rows and 100 columns')
  const indexes = Object.fromEntries(Object.entries(columns).map(([key, aliases]) => [key, names.findIndex(n => (aliases as readonly string[]).includes(n.toLowerCase()))]))
  const mapped = new Set(Object.values(indexes))
  const omitted = new Map<string, number>()

  let entry: { date: string; type: string; num: string } | undefined
  let lines = 0, debits = 0, credits = 0, groupDebit = 0, groupCredit = 0, groupLines = 0, totalSeen = false
  const checkTotals = (row: number, label: string, debit: number, credit: number, expectedDebit: number, expectedCredit: number) => {
    if (debit !== expectedDebit || credit !== expectedCredit || debit !== credit) {
      c.refuse('history', 'journal', row, `${label} is ${usd(debit)} debit and ${usd(credit)} credit; its posting lines sum to ${usd(expectedDebit)} debit and ${usd(expectedCredit)} credit`)
    }
  }

  for (const r of rows.slice(header + 1)) {
    const value = (key: keyof typeof columns) => emptyDash(cellText(r.cells[indexes[key]]))
    const labels = r.cells.filter((v, i) => i !== indexes.debit && i !== indexes.credit && emptyDash(cellText(v))).map(cellText)
    const label = labels.length === 1 ? labels[0] : ''
    const account = value('account'), rawDebit = value('debit'), rawCredit = value('credit')
    const grandTotal = !account && /^total$/i.test(label)
    const subtotal = !account && (/^total for\s+.+/i.test(label) || (!labels.length && !!(rawDebit || rawCredit)))
    if (totalSeen && !account && labels.length === 1 && !rawDebit && !rawCredit && /\d{4}.*\d{1,2}:\d{2}/.test(label)) continue
    if (!account && !rawDebit && !rawCredit && /^\d+(?:\s*\(\d+\))?$/.test(label)) { entry = undefined; continue }
    if (!labels.length && !rawDebit && !rawCredit && !r.error) continue

    if (grandTotal || subtotal) {
      // Excel may calculate report summaries. Reconcile against the posting
      // lines and never use a formula's cached value as an imported amount.
      if (!((grandTotal || label) && r.error?.startsWith('Formula cell'))) {
        try {
          requireThat(!r.error, r.error ?? '')
          const whole = grandTotal || !groupLines
          checkTotals(r.row, whole ? 'Journal total' : 'Transaction subtotal', amount(rawDebit, 'Debit'), amount(rawCredit, 'Credit'), whole ? debits : groupDebit, whole ? credits : groupCredit)
        } catch (error) { c.refuse('history', 'journal', r.row, (error as Error).message) }
      }
      totalSeen ||= grandTotal
      entry = undefined
      groupDebit = groupCredit = groupLines = 0
      continue
    }

    const day = value('date'), type = value('type'), num = value('num')
    if (day || type) entry = undefined
    c.attempt('history', 'journal', r.row, () => {
      requireThat(!r.error, r.error ?? '')
      requireThat(!totalSeen, 'A posting line appears after the Journal total')
      const txn = day || type ? { date: exportDate(day, 'Transaction date'), type: text(type, 'Transaction type', 120), num } : entry
      requireThat(txn && (!num || num === txn.num), 'A continuation line needs a preceding transaction date and type')
      requireThat(txn.date <= cutoverDate, `Dated after the cutover date ${cutoverDate}`)
      const postingAccount = text(account, 'Posting account', 200)
      requireThat(rawDebit || rawCredit, 'A posting line needs a Debit or Credit amount')
      const debit = amount(rawDebit, 'Debit'), credit = amount(rawCredit, 'Credit')
      requireThat(Number.isSafeInteger(debits + debit) && Number.isSafeInteger(credits + credit) && Number.isSafeInteger(debit - credit), 'The Journal amount is too large')
      const row = r.row
      for (const [i, v] of r.cells.entries()) {
        if (!mapped.has(i) && emptyDash(cellText(v))) {
          const field = names[i] || `Unlabelled column ${i + 1}`
          omitted.set(field, (omitted.get(field) ?? 0) + 1)
        }
      }
      entry = txn
      lines++; groupLines++; debits += debit; credits += credit; groupDebit += debit; groupCredit += credit
      return { ...txn, account: postingAccount, name: value('name'), memo: value('memo'), split: value('split'), amount: debit - credit, row }
    }, () => String(r.row))
  }

  const extraChecks: Parsed['extraChecks'] = [{ key: 'journal', title: 'Journal debits equal credits', ok: debits === credits, detail: `Debits ${usd(debits)}, credits ${usd(credits)}` }]
  const notImported: Parsed['notImported'] = [
    { what: 'Journal postings as ledger entries', count: lines, why: 'Posting lines stay in read-only history. The trial balance carries their effect, so posting them again would count it twice.' },
    { what: 'Journal report headings, groups, subtotals and footer', count: 0, why: 'These describe the export. The original file retains them alongside its posting lines and separate Debit and Credit columns.' },
    ...[...omitted].map(([field, count]) => ({ what: `Journal column: ${field}`, count, why: 'Pantry has no field for this column in read-only history. The original report retains it.' })),
  ]
  return { extraChecks, notImported }
}
