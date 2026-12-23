// Xero's standard exports: the chart of accounts and contacts (CSV exports),
// all sales invoices and all bills (CSV exports, one row per line item), and
// the Trial Balance and Account Transactions reports saved as CSV. Each row is
// parsed into one import record. See MOVE-IN.md.
import { date, requireThat, text, moneyText } from '../core'
import type { Checks } from './plan'
import { amount, asOf, exportDates, periodEnd, report as readReport, type Row } from './report'
import { bankRecords, collector, leftBehind, type Account, type Left, type Package, type Parsed, type Source, type TbRow } from './source'
import { xeroLines } from './xero-lines'
import { homeCurrency } from '../../money'

const FILES = ['accounts', 'contacts', 'trialBalance', 'invoices', 'bills', 'bankTransactions'] as const
const LABELS: Record<string, string> = { accounts: 'Chart of accounts', contacts: 'Contacts', trialBalance: 'Trial Balance', invoices: 'Sales invoices', bills: 'Bills', bankTransactions: 'Account Transactions (bank accounts)' }
/** `flat`: a list, where a row holding only a name is a record and not the heading of a group. */
const report = (source: string, required: string[], label: string, flat = false) => readReport(source, required, label, 'Export it from Xero unchanged as CSV or .xlsx.', flat)

/** Xero account types (as its chart export names them, system accounts included) → Pantry type and role. */
const XERO_TYPES: Record<string, [string, string]> = {
  'bank': ['asset', 'bank'],
  'accounts receivable': ['asset', 'receivable'],
  'current asset': ['asset', 'other'], 'fixed asset': ['asset', 'other'], 'non-current asset': ['asset', 'other'], 'inventory': ['asset', 'other'], 'prepayment': ['asset', 'other'],
  'accounts payable': ['liability', 'payable'],
  'current liability': ['liability', 'other'], 'liability': ['liability', 'other'], 'non-current liability': ['liability', 'other'], 'credit card': ['liability', 'bank'],
  'wages payable': ['liability', 'other'], 'unpaid expense claims': ['liability', 'other'], 'historical adjustment': ['liability', 'other'], 'rounding': ['liability', 'other'], 'tracking transfers': ['liability', 'other'],
  'sales tax': ['liability', 'tax'], 'gst': ['liability', 'tax'], 'vat': ['liability', 'tax'],
  // Payroll accounts an Australian organisation's chart starts with.
  'payg': ['liability', 'other'], 'payg liability': ['liability', 'other'], 'superannuation liability': ['liability', 'other'], 'superannuation expense': ['expense', 'other'], 'wages expense': ['expense', 'other'],
  'equity': ['equity', 'other'], 'retained earnings': ['equity', 'retained'],
  'revenue': ['income', 'other'], 'sales': ['income', 'other'], 'other income': ['income', 'other'],
  'expense': ['expense', 'other'], 'direct costs': ['expense', 'other'], 'overhead': ['expense', 'other'], 'depreciation': ['expense', 'other'],
}
/** Xero's system accounts keep these names unless renamed; an export that shows only their broad type still gets the control role. */
const SYSTEM: Record<string, [string, string]> = { 'accounts receivable': ['current asset', 'receivable'], 'accounts payable': ['current liability', 'payable'], 'retained earnings': ['equity', 'retained'], 'sales tax': ['current liability', 'tax'], 'gst': ['current liability', 'tax'], 'vat': ['current liability', 'tax'] }

type Status = 'open' | 'paid' | 'draft' | 'voided'
const STATUS: Record<string, Status> = { 'awaiting payment': 'open', 'authorised': 'open', 'paid': 'paid', 'draft': 'draft', 'awaiting approval': 'draft', 'submitted': 'draft', 'voided': 'voided', 'deleted': 'voided' }
type Doc = { key: string; party: string; num: string; rows: Row[]; first: Row }

/** One invoice or bill per document: line rows grouped by number (and supplier, for bills). */
function documents(rows: Row[], bills: boolean): Doc[] {
  const by = new Map<string, Doc>()
  for (const r of rows) {
    const party = r.cells['contactname'] ?? '', num = r.cells['invoicenumber'] ?? ''
    // A bill's number is optional in Xero; one without is told apart by its date and total.
    const key = bills ? `${party.toLowerCase()}|${num || `${r.cells['invoicedate']}|${r.cells['total']}`}` : num.toLowerCase()
    const d = by.get(key) ?? { key, party, num, rows: [], first: r }
    d.rows.push(r); by.set(key, d)
  }
  return [...by.values()]
}

/** A contact's postal address as it stands on a letter. */
function postalAddress(cells: Row['cells']) {
  const at = (...keys: string[]) => keys.map(k => cells[`po${k}`]).filter(Boolean)
  return [...at('addressline1', 'addressline2', 'addressline3', 'addressline4'), at('city', 'region', 'postalcode').join(' '), ...at('country')].filter(Boolean).join('\n').slice(0, 500)
}

/** Days a contact has to pay: 30 where Xero holds no terms of its own, undefined where it counts them from a month. */
function termsDays(cells: Row['cells'], kind: 'customer' | 'vendor') {
  const side = kind === 'customer' ? 'duedatesales' : 'duedatebill', days = cells[`${side}day`] ?? '', from = (cells[`${side}term`] ?? '').toUpperCase()
  if (!days || !from) return 30
  return from === 'DAYSAFTERBILLDATE' && /^\d{1,3}$/.test(days) && Number(days) <= 365 ? Number(days) : undefined
}

function parse(p: Package): Parsed {
  const c = collector(), { attempt, refuse } = c
  const left: Left[] = [], splits: NonNullable<Parsed['splits']> = []
  const leave = (what: string, count: number, why: string) => { if (count) left.push({ what, count, why }) }

  const chart = report(p.files.accounts.content, ['code', 'name', 'type'], 'Chart of accounts')
  const accountNames = new Map<string, Account>(), byCode = new Map<string, Account>()
  for (const r of chart.rows) attempt('account', 'accounts', r.row, () => {
    const name = text(r.cells['name'], 'Account name', 200), code = (r.cells['code'] ?? '').trim(), type = (r.cells['type'] ?? '').trim().toLowerCase()
    const system = SYSTEM[name.toLowerCase()]
    const mapped = system && system[0] === type ? [XERO_TYPES[type][0], system[1]] : XERO_TYPES[type]
    requireThat(mapped, `Account type "${r.cells['type']}" is not a Xero account type Pantry maps`)
    const a = { name, code, type: mapped[0], subtype: mapped[1], detail: r.cells['type'], description: r.cells['description'] ?? '' }
    accountNames.set(name.toLowerCase(), a)
    if (code) { byCode.set(code.toLowerCase(), a); accountNames.set(`${name} (${code})`.toLowerCase(), a) }
    return a
  }, () => r.cells['code'] || r.cells['name'])
  /** "Sales (400)", a bare name, or a code column: the account a report row names. */
  const lookup = (label: string, code = '') => {
    const m = /^(.*) \(([^()]+)\)$/.exec(label.trim())
    return byCode.get((code || m?.[2] || '').toLowerCase()) ?? accountNames.get(label.trim().toLowerCase()) ?? (m ? accountNames.get(m[1].toLowerCase()) : undefined)
  }

  const tb = report(p.files.trialBalance.content, ['debit', 'credit'], 'Trial Balance')
  const cutoverDate = p.cutoverDate ? date(p.cutoverDate, 'Cutover date') : asOf(tb.title)
  requireThat(cutoverDate, 'The Trial Balance names no "As at" date; enter the cutover date')
  const tbRows: TbRow[] = []
  const nameColumn = tb.header.includes('account') ? 'account' : tb.header[0]
  for (const r of tb.rows) {
    const name = (r.cells[nameColumn] ?? '').trim() || r.group
    try {
      const account = lookup(name, r.cells['account code'])
      requireThat(account, `Trial balance account "${name}" is not in the chart of accounts`)
      const debit = amount(r.cells['debit'] ?? '', 'Debit'), credit = amount(r.cells['credit'] ?? '', 'Credit')
      requireThat(debit >= 0 && credit >= 0 && (debit === 0 || credit === 0), 'A trial balance row has a debit or a credit')
      if (debit || credit) tbRows.push({ account: account.name, debit, credit, row: r.row })
    } catch (e) { refuse('trial-balance', 'trialBalance', r.row, (e as Error).message, { account: name }) }
  }

  // Invoices and bills first: Xero counts a contact as a customer or supplier by the documents that name it.
  const contactRows = report(p.files.contacts.content, ['contactname'], 'Contacts', true)
  const known = new Set(contactRows.rows.map(r => (r.cells['contactname'] ?? '').trim().toLowerCase()))
  // Someone who asked for no reminders comes in as a customer even with nothing open, or the choice would be lost.
  const used = { customer: new Set((p.stop ?? []).map(n => String(n).trim().toLowerCase())), vendor: new Set<string>() }
  const documentRows = (file: 'invoices' | 'bills') => report(p.files[file].content, ['contactname', 'invoicenumber', 'invoicedate'], LABELS[file])
  const reports = { invoices: documentRows('invoices'), bills: documentRows('bills') }
  // Account Transactions: per account, an opening balance, its lines, and a closing balance that must meet the trial balance.
  const at = report(p.files.bankTransactions.content, ['date', 'debit', 'credit'], 'Account Transactions')
  const exportDate = exportDates([...reports.invoices.rows, ...reports.bills.rows, ...at.rows].flatMap(r => [r.cells['invoicedate'], r.cells['duedate'], r.cells['date']].filter(Boolean)))
  const items = (file: 'invoices' | 'bills', kind: 'invoice' | 'bill') => {
    const what = kind === 'invoice' ? 'invoices' : 'bills', rep = reports[file]
    const count: Record<string, number> = { paid: 0, draft: 0, voided: 0, after: 0, credits: 0 }, taxInside: string[] = [], unread: string[] = []
    for (const d of documents(rep.rows, kind === 'bill')) attempt(kind, file, d.first.row, () => {
      const cell = (k: string) => d.first.cells[k] ?? ''
      requireThat(d.party, `${kind === 'invoice' ? 'Invoice' : 'Bill'} on row ${d.first.row} names no contact`)
      for (const r of d.rows) for (const k of ['contactname', 'invoicedate', 'duedate', 'total', 'invoiceamountdue', 'status', 'type'])
        requireThat((r.cells[k] ?? '') === cell(k), `Row ${r.row} disagrees with row ${d.first.row} of the same ${kind} on ${k}`)
      used[kind === 'invoice' ? 'customer' : 'vendor'].add(d.party.toLowerCase())
      const status = STATUS[cell('status').toLowerCase()]
      requireThat(status, `Status "${cell('status')}" is not a Xero ${kind} status`)
      const day = exportDate(cell('invoicedate'), 'Date'), due = amount(cell('invoiceamountdue'), 'Amount due'), total = amount(cell('total'), 'Total')
      const credit = /credit/i.test(cell('type'))
      if (credit && (status !== 'open' || due === 0)) { count.credits++; return { skip: 'credit' } }
      if (status !== 'open' || due === 0) { count[status === 'open' ? 'paid' : status]++; return { skip: status } }
      if (day > cutoverDate) { count.after++; return { skip: 'after' } }
      requireThat(known.has(d.party.toLowerCase()), `Contact "${d.party}" is not in the Contacts export`)
      requireThat(due > 0 && due <= total, `Amount due ${moneyText(due)} must be above zero and at most the total ${moneyText(total)}`)
      const num = text(d.num || `${day} ${moneyText(total)}`, `${kind === 'invoice' ? 'Invoice' : 'Bill'} number`, 80)
      const label = `${kind === 'bill' ? `${d.party} ` : ''}${num}`, read = xeroLines(d.rows, total, due, homeCurrency(), code => byCode.get(code.toLowerCase()))
      if ('unread' in read) unread.push(`${label}, because ${read.unread}`)
      else {
        const tax = read.lines.reduce((n, l) => n + l.tax, 0)
        if (tax) taxInside.push(`${label} ${moneyText(credit ? -tax : tax)} of ${moneyText(due)}`)
        splits.push({ kind, credit, party: d.party, num, open: due, lines: read.lines, evidence: `Xero’s ${LABELS[file]} export, ${d.rows.length === 1 ? 'row' : 'rows'} ${d.rows.map(r => r.row).join(', ')}`.slice(0, 1000) })
      }
      return { party: d.party, num, date: day, due: cell('duedate') ? exportDate(cell('duedate'), 'Due date') : day, open: due, original: total, ...(credit ? { credit: 'Credit note' } : {}) }
    }, () => d.key)
    leave(`Paid ${what}`, count.paid, 'Settled before you moved; their effect is in the trial balance, and they stay in Xero.')
    leave(`Draft ${what}`, count.draft, 'Never approved in Xero, so not in its books; create any you still need in Pantry.')
    leave(`Voided ${what}`, count.voided, 'Voided or deleted in Xero.')
    leave(`${what[0].toUpperCase()}${what.slice(1)} dated after the cutover date`, count.after, 'Not part of the books at cutover; enter them in Pantry.')
    leave(`Tax inside open ${what}`, taxInside.length, `It is part of the balances, and the lines behind it come in beside the items. A company that counts tax when it is paid matches the old tax names to its tax codes after the import. Pantry then counts this tax in the period of each payment: ${taxInside.slice(0, 200).join('; ')}${taxInside.length > 200 ? '; the rest are in the export' : ''}.`)
    leave(`Lines of open ${what} that could not be read`, unread.length, `Nobody has said what these are made of, so a company that counts tax when it is paid has to give their amounts before tax, tax and accounts: ${unread.slice(0, 100).join('; ')}${unread.length > 100 ? '; and others' : ''}.`)
    leave(`Credit notes on ${what}`, count.credits, 'Fully applied or refunded in Xero; their effect is in the trial balance.')
  }
  items('invoices', 'invoice')
  items('bills', 'bill')
  // An entry from the loops above that is not an open item leaves the plan: it was only read for counts and contact roles.
  for (let i = c.out.length - 1; i >= 0; i--) if (c.out[i].payload.skip) c.out.splice(i, 1)

  const names = new Set<string>()
  const monthly: string[] = []
  let unused = 0
  for (const r of contactRows.rows) {
    const name = (r.cells['contactname'] ?? '').trim(), email = (r.cells['emailaddress'] ?? '').trim().toLowerCase()
    if (!name) { refuse('customer', 'contacts', r.row, 'Contact name is required'); continue }
    if (names.has(name.toLowerCase())) { refuse('customer', 'contacts', r.row, `${name} appears twice`); continue }
    names.add(name.toLowerCase())
    const kinds = (['customer', 'vendor'] as const).filter(k => used[k].has(name.toLowerCase()))
    if (!kinds.length) unused++
    const phone = (r.cells['mobilenumber'] || r.cells['phonenumber'] || '').slice(0, 40), address = postalAddress(r.cells)
    for (const kind of kinds) {
      const terms = termsDays(r.cells, kind)
      if (terms === undefined) monthly.push(name)
      c.out.push({ kind, sourceId: name, payload: { name, email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : '', ...(phone ? { phone } : {}), ...(address ? { address } : {}), ...(terms === undefined ? {} : { terms }) }, artifact: 'contacts', row: r.row })
    }
  }
  leave('Payment terms counted from a month', monthly.length, `Pantry counts due days from the invoice or bill date, so these contacts have 30 days: ${[...new Set(monthly)].slice(0, 20).join('; ')}${new Set(monthly).size > 20 ? '; and others' : ''}. Set their due date on each invoice or bill, or change their days.`)
  leave('Contacts on no invoice or bill', unused, 'Xero makes a contact a customer or supplier only once an invoice or bill names them; add them in Pantry when you first need them.')

  bankRecords(c, p.banks, accountNames, 'Xero', cutoverDate)

  const end = periodEnd(at.title)
  const flow = new Map<string, { opening: number; moves: number; closing: number | null; lines: number }>()
  let history = 0
  for (const r of at.rows) {
    const account = lookup(r.group)
    const label = (r.cells['date'] || r.cells['source'] || '').toLowerCase()
    const balance = () => r.cells['running balance'] ? amount(r.cells['running balance'], 'Running balance') : amount(r.cells['debit'] ?? '', 'Debit') - amount(r.cells['credit'] ?? '', 'Credit')
    if (!account) { refuse('history', 'bankTransactions', r.row, `Account heading "${r.group}" is not in the chart of accounts`); continue }
    const f = flow.get(account.name) ?? { opening: 0, moves: 0, closing: null, lines: 0 }
    flow.set(account.name, f)
    try {
      if (label === 'opening balance') { f.opening = balance(); continue }
      if (label === 'closing balance') { f.closing = balance(); continue }
    } catch (e) { refuse('history', 'bankTransactions', r.row, (e as Error).message); continue }
    history++
    attempt('history', 'bankTransactions', r.row, () => {
      const value = amount(r.cells['debit'] ?? '', 'Debit') - amount(r.cells['credit'] ?? '', 'Credit')
      f.moves += value; f.lines++
      return { account: account.name, date: exportDate(r.cells['date'], 'Date'), type: r.cells['source'] ?? '', num: r.cells['reference'] ?? '', name: r.cells['description'] ?? '', memo: '', split: '', amount: value, row: r.row }
    }, () => String(r.row))
  }
  const extraChecks: Checks = []
  for (const t of tbRows.filter(x => { const a = accountNames.get(x.account.toLowerCase()); return a?.subtype === 'bank' && a.type === 'asset' })) {
    const f = flow.get(t.account), book = t.debit - t.credit
    const reaches = f ? f.opening + f.moves : 0
    const ok = !!f && reaches === book && (f.closing === null || f.closing === book) && end === cutoverDate
    extraChecks.push({ key: `history:${t.account}`, title: `${t.account} transactions run to its trial balance`, ok,
      detail: !f ? 'Include this account in the Account Transactions export'
        : end !== cutoverDate ? `The export runs to ${end ?? 'no date'}; run it to the cutover date ${cutoverDate}`
        : `Opening ${moneyText(f.opening)} + ${f.lines} ${f.lines === 1 ? 'line' : 'lines'} ${moneyText(f.moves)} = ${moneyText(reaches)}${f.closing === null ? '' : `; closing ${moneyText(f.closing)}`}; trial balance ${moneyText(book)}` })
  }
  leave('Bank transactions as ledger entries', history, 'They come in as read-only history lines for reference; the trial balance carries their effect, so posting them again would count them twice.')
  left.push(...leftBehind('Xero', 'These six exports', { list: c.out, cutoverDate, tbRows, accountNames }))
  left.push({ what: 'Attachments', count: 0, why: 'Xero’s exports carry none. After importing, connect Xero to bring over the files on open invoices and bills.' })

  c.out.push({ kind: 'cutover', sourceId: cutoverDate, payload: { date: cutoverDate, rows: tbRows }, artifact: 'trialBalance', row: 0 })
  return { list: c.out, cutoverDate, tbRows, accountNames, extraChecks, splits, notImported: left,
    unlisted: 'Often this is an overpayment or prepayment, which Xero keeps out of these exports. Allocate or refund it in Xero as of the cutover date, then export again' }
}

export const xero: Source = {
  key: 'xero', name: 'Xero', prefix: 'xero', namespace: 'xero-cutover', files: FILES, labels: LABELS, parse,
  missingDocuments: n => `Xero’s exports carry no attachments: ${n} open invoices and bills arrive without their files. After importing, connect Xero to carry their attachments over, or upload them in Documents.`,
}
