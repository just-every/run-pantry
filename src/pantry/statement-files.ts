// Bank statement files: CSV exports with a header row, and OFX 1.x (SGML) or 2.x
// (XML) downloads. Parsing is exact; anything unrecognised is refused, never guessed.
import { homeCurrency } from '../money'
import { cents, requireThat, Fault } from './core'

export type ParsedLine = { date: string; amount: number; description: string; reference: string; fitid?: string }
export type ParsedStatement = {
  format: 'csv' | 'ofx'; lines: ParsedLine[]
  account?: { bankId: string; accountId: string; card: boolean }
  start?: string; end?: string; closing?: number
}

/** RFC 4180 rows: quoted fields, doubled quotes, CRLF or LF. */
export function csvRows(source: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false
  const text = source.replace(/^﻿/, '')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field); rows.push(row); row = []; field = ''
    } else field += ch
  }
  requireThat(!quoted, 'The CSV file ends inside a quoted field')
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows.filter(r => r.some(c => c.trim() !== ''))
}

export function usDate(value: string, label: string) {
  const v = value.trim()
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v)
  const iso = m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '')
  requireThat(realDay(iso), `${label}: "${v}" is not a date (MM/DD/YYYY or YYYY-MM-DD)`)
  return iso
}
/** A single date from somebody's own list. Outside the United States and Canada 05/11/2026 can be read two ways, so it is asked for, not guessed. */
export function plainDate(value: string, label: string) {
  const slashed = /^\s*(\d{1,2})\/(\d{1,2})\/\d{4}\s*$/.exec(value)
  requireThat(!slashed || ['USD', 'CAD'].includes(homeCurrency()), `${label}: "${value.trim()}" can be read two ways. Write it as YYYY-MM-DD`)
  return usDate(value, label)
}
const realDay = (iso: string) => { const day = new Date(iso + 'T00:00:00Z'); return !!iso && !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === iso }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** Every date in one file is written the same way round. A day above 12 shows which; otherwise the books' country does. */
function bankDates(values: string[], usual: 'DMY' | 'MDY') {
  const parts = values.map(v => /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(v.trim())), over = (n: 1 | 2) => parts.some(p => p && Number(p[n]) > 12)
  requireThat(!over(1) || !over(2), 'Some dates in this file only read day first and others only month first. Write them YYYY-MM-DD')
  const dayFirst = over(1) || !over(2) && usual === 'DMY', year = (y: string) => y.length === 2 ? '20' + y : y
  return values.map((value, i) => {
    const v = value.trim(), p = parts[i], named = /^(\d{1,2})[ -]([a-z]{3})[a-z]*[ -](\d{4}|\d{2})$/i.exec(v)
    const [y, m, d] = p ? [year(p[3]), dayFirst ? p[2] : p[1], dayFirst ? p[1] : p[2]] : named ? [year(named[3]), String(MONTHS.indexOf(named[2].toLowerCase()) + 1), named[1]] : ['', '', '']
    const iso = y ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
    requireThat(realDay(iso), `Row ${i + 2}: "${v}" is not a date (${dayFirst ? 'DD/MM/YYYY' : 'MM/DD/YYYY'}, 31 Aug 2026 or YYYY-MM-DD)`)
    return iso
  })
}

const HEADERS = {
  date: ['date', 'posting date', 'posted date', 'transaction date'],
  description: ['description', 'transaction description', 'payee', 'name', 'counter party', 'memo'],
  // What banks in New Zealand, Australia and Ireland call it. Read only when no heading above is there, so a file read before reads the same.
  details: ['details', 'transaction details', 'other party', 'narrative', 'particulars'],
  amount: ['amount', 'value'],
  debit: ['debit', 'debit amount', 'withdrawal', 'withdrawals', 'paid out', 'money out'],
  credit: ['credit', 'credit amount', 'deposit', 'deposits', 'paid in', 'money in'],
  reference: ['check or slip #', 'check number', 'reference', 'ref', 'check #'],
  balance: ['balance', 'running balance', 'account balance'],
}

export function parseCsvStatement(source: string): ParsedStatement {
  // The order of the company's own banks, used only when no date in the file settles it.
  const usual = ['USD', 'CAD'].includes(homeCurrency()) ? 'MDY' : 'DMY'
  const rows = csvRows(source)
  requireThat(rows.length, 'The CSV file is empty')
  // "Amount (GBP)" and "Paid in £" are the same columns as without their currency.
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/\s*(\([a-z£$€]+\)|[£$€])$/, ''))
  const find = (names: string[]) => head.findIndex(h => names.includes(h)), described = find(HEADERS.description)
  const col = { date: find(HEADERS.date), description: described < 0 ? find(HEADERS.details) : described, amount: find(HEADERS.amount), debit: find(HEADERS.debit), credit: find(HEADERS.credit), reference: find(HEADERS.reference), balance: find(HEADERS.balance) }
  if (col.date < 0 || col.description < 0 || (col.amount < 0 && (col.debit < 0 || col.credit < 0)))
    throw new Fault(400, `Unrecognized statement columns (${rows[0].join(', ')}). Pantry reads a header with a date (Date, Posting Date), a description (Description, Details, Payee) and either Amount or Debit and Credit columns, also as Paid out and Paid in.`)
  const dates = bankDates(rows.slice(1).map(r => r[col.date] ?? ''), usual), plain = (value: string) => value?.trim().replace(/^(-?)£/, '$1')
  const read = rows.slice(1).map((r, i): PrintedRow => {
    const label = `Row ${i + 2}`, stated = col.balance >= 0 ? r[col.balance]?.trim() : ''
    const balance = stated ? cents(plain(stated), `${label} balance`, { signed: true, zero: true }) : null
    const amount = balance !== null && [col.amount, col.debit, col.credit].every(n => n < 0 || !r[n]?.trim()) ? 0 : col.amount >= 0
      ? cents(plain(r[col.amount]), `${label} amount`, { signed: true })
      : (r[col.credit]?.trim() ? cents(plain(r[col.credit]), `${label} credit`) : 0) - (r[col.debit]?.trim() ? cents(plain(r[col.debit]), `${label} debit`) : 0)
    requireThat(amount !== 0 || balance !== null, `${label}: amount is zero`)
    return { label, amount, balance, line: { date: dates[i], amount, description: (r[col.description] ?? '').trim() || '(no description)', reference: col.reference >= 0 ? (r[col.reference] ?? '').trim() : '' } }
  })
  read.forEach((row, i) => requireThat(row.amount !== 0 || onlyBalance(read, i), `${row.label} has no amount, but the balance moves there`))
  // No lines is a fact too: the bank's file for a month in which nothing moved holds its header alone.
  return { format: 'csv', lines: read.filter(row => row.amount !== 0).map(row => row.line) }
}

type PrintedRow = { label: string; amount: number; balance: number | null; line: ParsedLine }
/** Banks print rows such as "Balance brought forward" that hold a balance and no money. One is
 *  left out only when the balances around it, oldest or newest first, show that nothing moved. */
function onlyBalance(rows: PrintedRow[], i: number) {
  const row = rows[i], follows = (later: PrintedRow | undefined, earlier: PrintedRow | undefined) =>
    !later || !earlier || later.balance === null || earlier.balance === null || later.balance === earlier.balance + later.amount
  return follows(row, rows[i - 1]) && follows(rows[i + 1], row) || follows(row, rows[i + 1]) && follows(rows[i - 1], row)
}

const tag = (block: string, name: string) => new RegExp(`<${name}>([^<\\r\\n]*)`, 'i').exec(block)?.[1]?.trim() ?? ''
const ofxDate = (v: string, label: string) => {
  requireThat(/^\d{8}/.test(v), `${label} is not an OFX date`)
  return usDate(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`, label)
}

export function parseOfxStatement(source: string): ParsedStatement {
  requireThat(/<OFX>/i.test(source), 'This is not an OFX file')
  const accounts = [...source.matchAll(/<(BANKACCTFROM|CCACCTFROM)>([\s\S]*?)(?:<\/\1>|<BANKTRANLIST>)/gi)]
  requireThat(accounts.length === 1, 'Choose an OFX statement for exactly one bank or credit-card account')
  const [, accountTag, from] = accounts[0]
  const card = accountTag.toUpperCase() === 'CCACCTFROM'
  const accountId = tag(from, 'ACCTID')
  requireThat(accountId, 'The OFX statement is missing its account ID')
  const list = /<BANKTRANLIST>([\s\S]*?)<\/BANKTRANLIST>/i.exec(source)?.[1]
  requireThat(list !== undefined, 'The OFX file has no list of transactions')
  const blocks = [...list.matchAll(/<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|$)/gi)].map(m => m[1])
  const lines = blocks.map((b, i) => {
    const label = `Transaction ${i + 1}`, fitid = tag(b, 'FITID')
    requireThat(fitid, `${label} has no FITID`)
    const amount = cents(tag(b, 'TRNAMT'), `${label} amount`, { signed: true })
    return { date: ofxDate(tag(b, 'DTPOSTED'), `${label} date`), amount, description: [tag(b, 'NAME'), tag(b, 'MEMO')].filter(Boolean).join(' — ') || '(no description)', reference: tag(b, 'CHECKNUM') || tag(b, 'REFNUM'), fitid }
  })
  const ledger = /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/STMTRS>)/i.exec(source)?.[1] ?? ''
  const balance = tag(ledger, 'BALAMT')
  return {
    format: 'ofx', lines, account: { bankId: tag(from, 'BANKID'), accountId, card },
    start: tag(list, 'DTSTART') ? ofxDate(tag(list, 'DTSTART'), 'Statement start') : undefined,
    end: tag(list, 'DTEND') ? ofxDate(tag(list, 'DTEND'), 'Statement end') : undefined,
    closing: balance ? cents(balance, 'Ledger balance', { signed: true, zero: true }) : undefined,
  }
}
