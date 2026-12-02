// QuickBooks Online's cutover package: seven Excel or CSV report exports.
import { homeCurrency } from '../../money'
import { date, Fault, requireThat, text } from '../core'
import { usDate } from '../statement-files'
import { amount, asOf, report as readReport, reportRows, type Row } from './report'
import { workbookRows } from './spreadsheet-files'
import { bankRecords, collector, type Account, type Package, type Parsed, type Left, type Source, type TbRow } from './source'
import { parseQboSnapshot } from './qbo-snapshot'

const FILES = ['accounts', 'customers', 'vendors', 'trialBalance', 'openInvoices', 'unpaidBills', 'generalLedger'] as const
const LABELS: Record<string, string> = { accounts: 'Account List', customers: 'Customer Contact List', vendors: 'Vendor Contact List', trialBalance: 'Trial Balance', openInvoices: 'Open Invoices', unpaidBills: 'Unpaid Bills', generalLedger: 'General Ledger' }
const hint = 'Export the report from QuickBooks Online unchanged.'
function loadReport(p: Package, file: string, required: (string | string[])[], mode: 'list' | 'balance' | 'grouped') {
  const input = p.files[file]
  return input.base64 ? reportRows(workbookRows(input, true), required, LABELS[file], hint, mode) : readReport(input.content, required, LABELS[file], hint, mode)
}

const inactive = / \(deleted\)$/i
const field = (r: Row, ...headers: string[]) => headers.map(h => r.cells[h]).find(v => v?.trim()) ?? ''
const accountName = (r: Row) => field(r, 'full name', 'account', 'name')


/** QuickBooks Online account types → Pantry type and role. */
const ACCOUNT_TYPES: Record<string, [string, string]> = {
  'bank': ['asset', 'bank'],
  'accounts receivable (a/r)': ['asset', 'receivable'],
  'other current assets': ['asset', 'other'],
  'fixed assets': ['asset', 'other'],
  'other assets': ['asset', 'other'],
  'accounts payable (a/p)': ['liability', 'payable'],
  'credit card': ['liability', 'other'],
  'other current liabilities': ['liability', 'other'],
  'long term liabilities': ['liability', 'other'],
  'equity': ['equity', 'other'],
  'income': ['income', 'other'],
  'other income': ['income', 'other'],
  'cost of goods sold': ['expense', 'other'],
  'expenses': ['expense', 'other'],
  'other expense': ['expense', 'other'],
}

function parse(p: Package): Parsed {
  if (p.files.apiSnapshot) return parseQboSnapshot(p)
  const c = collector(), { attempt, refuse } = c, notImported: Left[] = []
  const inputCounts: Record<string, number> = { bankAccounts: p.banks.length }
  const extraChecks: Parsed['extraChecks'] = []
  let company: string | undefined
  const report = (file: string, required: (string | string[])[], mode: 'list' | 'balance' | 'grouped') => {
    const result = loadReport(p, file, required, mode)
    inputCounts[file === 'generalLedger' ? 'historyLines' : file] = result.rows.length
    // QBO puts the report and company in either order above the table.
    const titles = result.title.map(t => t.replace(/^,+|,+$/g, '').trim()).filter(Boolean)
    const titleAt = titles.findIndex(t => Object.values(LABELS).some(label => label.toLowerCase() === t.toLowerCase()))
    if (titleAt >= 0 && titles[titleAt].toLowerCase() !== LABELS[file].toLowerCase()) {
      extraChecks.push({ key: 'report:' + file, title: 'Report matches ' + LABELS[file], ok: false,
        detail: `${p.files[file].name} identifies itself as ${titles[titleAt]}` })
    }
    const companyName = titleAt === 1 ? titles[0] : titleAt === 0 ? titles[1] : undefined
    if (companyName && !/^as (?:of|at) /i.test(companyName)) {
      company ??= companyName
      extraChecks.push({ key: 'company:' + file, title: LABELS[file] + ' company', ok: companyName.toLowerCase() === company.toLowerCase(),
        detail: companyName === company ? company : `${companyName} (expected ${company})` })
    }
    return result
  }
  const left = (dataset: string, r: Row, what: string, why: string, sourceId: string) =>
    notImported.push({ what, count: 1, why, dataset, row: r.row, sourceId })
  const read = (file: string, r: Row, consumed: string[], id: string) => {
    requireThat(!r.error, r.error ?? 'Invalid row')
    const currencyFields = Object.keys(r.cells).filter(k => /^(?:(?:home|transaction|account|customer|vendor) )?currency(?: code)?$/.test(k))
    for (const k of currencyFields) {
      const currency = r.cells[k].trim().toUpperCase()
      requireThat(!currency || currency === homeCurrency(), `${k} is ${currency}; the books use ${homeCurrency()}. Foreign-currency records require a separate reconciliation.`)
    }
    const fields = Object.keys(r.cells).filter(k => r.cells[k]?.trim() && !consumed.includes(k) && !currencyFields.includes(k))
    if (fields.length) left(file, r, 'Report fields', `Retained in the source file only: ${fields.join(', ')}.`, id)
    if (r.links?.length) left(file, r, 'Workbook links', `Links in ${r.links.join(', ')} stay in the source file; they do not grant access in Pantry.`, id)
  }

  const accounts = report('accounts', ['type', 'detail type'], 'list')
  const accountNames = new Map<string, Account>(), accountCodes = new Set<string>()
  for (const r of accounts.rows) attempt('account', 'accounts', r.row, () => {
    const name = text(accountName(r), 'Account name', 200)
    requireThat(!accountNames.has(name.toLowerCase()), 'Duplicate account name')
    const mapped = ACCOUNT_TYPES[(r.cells['type'] ?? '').trim().toLowerCase()]
    requireThat(mapped, `Account type "${r.cells['type']}" is not a QuickBooks Online account type Pantry maps`)
    const detail = r.cells['detail type'] ?? ''
    const subtype = mapped[0] === 'equity' && /retained earnings/i.test(detail) ? 'retained' : mapped[0] === 'liability' && /sales tax payable/i.test(detail) ? 'tax' : mapped[1]
    const code = (r.cells['account #'] ?? '').trim()
    requireThat(!code || !accountCodes.has(code), 'Duplicate account number')
    read('accounts', r, ['full name', 'account', 'name', 'type', 'detail type', 'account #', 'description'], name)
    if (code) accountCodes.add(code)
    else left('accounts', r, 'Missing account number', 'Pantry assigns a number because the report has none.', name)
    const a = { name, code, type: mapped[0], subtype, detail, description: r.cells['description'] ?? '', active: inactive.test(name) ? 0 : 1 }
    accountNames.set(name.toLowerCase(), a)
    if (code) accountNames.set(`${code} ${name}`.toLowerCase(), a)
    return a
  }, () => accountName(r))

  const contacts = (file: 'customers' | 'vendors', kind: 'customer' | 'vendor') => {
    const aliases = kind === 'customer' ? ['customer', 'customer full name', 'customer full name (customer)'] : ['vendor', 'vendor full name', 'vendor full name (vendor)']
    const rep = report(file, [aliases], 'list')
    // Report layouts vary between classic and modern QuickBooks.
    const nameColumn = rep.header.find(k => aliases.includes(k))
    requireThat(nameColumn, `${LABELS[file]}: no ${kind} name column`)
    const names = new Set<string>()
    const emailColumns = ['email', 'email address', `email address (${kind})`]
    const phoneColumns = ['phone numbers', 'phone', 'telephone', `telephone (${kind})`]
    const billColumns = ['billing address', 'address', `billing address (${kind})`]
    const shipColumns = ['shipping address', 'shipping address (customer)']
    for (const r of rep.rows) attempt(kind, file, r.row, () => {
      const name = text(r.cells[nameColumn], `${kind} name`, 200)
      requireThat(!names.has(name.toLowerCase()), 'Duplicate contact name')
      const provided = field(r, ...emailColumns), first = provided.split(/[;,]/)[0].trim()
      const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(first) ? first : ''
      const phone = field(r, ...phoneColumns), address = field(r, ...billColumns), serviceAddress = kind === 'customer' ? field(r, ...shipColumns) : ''
      const used = [emailColumns, phoneColumns, billColumns, ...(kind === 'customer' ? [shipColumns] : [])]
        .map(cols => cols.find(col => r.cells[col]?.trim()) ?? '')
      read(file, r, [nameColumn, ...used], name)
      if (provided && !email) left(file, r, 'Email', 'No valid primary email address in this report row.', name)
      else if (provided.includes(';') || provided.includes(',')) left(file, r, 'Additional email addresses', 'Only the primary report address is mapped to the Pantry email field.', name)
      names.add(name.toLowerCase())
      return { name, email, phone, address, serviceAddress, active: inactive.test(name) ? 0 : 1 }
    }, () => r.cells[nameColumn])
    return names
  }
  const customers = contacts('customers', 'customer'), vendors = contacts('vendors', 'vendor')

  const tb = report('trialBalance', ['debit', 'credit'], 'balance')
  const reportedDate = asOf(tb.title)
  const cutoverDate = p.cutoverDate ? date(p.cutoverDate, 'Cutover date') : reportedDate
  requireThat(!reportedDate || reportedDate === cutoverDate, 'The Trial Balance date differs from the requested cutover')
  requireThat(cutoverDate, 'The Trial Balance names no "As of" date; enter the cutover date')
  const tbRows: TbRow[] = []
  for (const r of tb.rows) {
    const name = (r.cells[tb.header[0]] ?? '').trim() || r.group
    try {
      const account = accountNames.get(name.toLowerCase())
      requireThat(account, `Trial balance account "${name}" is not in the Account List`)
      const debit = amount(r.cells['debit'] ?? '', 'Debit'), credit = amount(r.cells['credit'] ?? '', 'Credit')
      requireThat(debit >= 0 && credit >= 0 && (debit === 0 || credit === 0), 'A trial balance row has a debit or a credit')
      read('trialBalance', r, [tb.header[0], 'debit', 'credit'], name)
      if (debit || credit) tbRows.push({ account: account.name, debit, credit, row: r.row })
      else left('trialBalance', r, 'Zero balance row', 'A zero balance creates no opening journal line; the account is carried separately.', name)
    } catch (e) { refuse('trial-balance', 'trialBalance', r.row, (e as Error).message, { account: name }) }
  }

  const debitTotal = tbRows.reduce((sum, r) => sum + BigInt(r.debit), 0n)
  const creditTotal = tbRows.reduce((sum, r) => sum + BigInt(r.credit), 0n)
  for (const total of tb.totals) {
    let ok = false
    let detail = total.error || `Debit ${total.cells.debit}, credit ${total.cells.credit}`
    try {
      ok = !total.error && debitTotal === BigInt(amount(total.cells.debit, 'Debit total')) &&
        creditTotal === BigInt(amount(total.cells.credit, 'Credit total'))
    } catch (error) {
      if (!(error instanceof Fault)) throw error
      detail = error.message
    }
    extraChecks.push({ key: 'trialBalance:total:' + total.row, title: 'Trial balance agrees with the report total', ok,
      detail: `${p.files.trialBalance.name}, row ${total.row}: ${detail}` })
  }

  const items = (file: 'openInvoices' | 'unpaidBills', kind: 'invoice' | 'bill', known: Set<string>) => {
    const rep = report(file, ['date', 'num', 'open balance'], 'grouped')
    const numbers = new Set<string>()
    const reportedDate = asOf(rep.title)
    requireThat(!reportedDate || reportedDate === cutoverDate, `${LABELS[file]} date differs from the trial balance`)
    const partyColumn = kind === 'invoice' ? 'customer' : 'vendor'
    const partyName = (r: Row) => field(r, partyColumn).trim() || r.group
    for (const r of rep.rows) attempt(kind, file, r.row, () => {
      const party = partyName(r)
      requireThat(!r.group || !field(r, partyColumn) || party.toLowerCase() === r.group.toLowerCase(), 'The report heading and transaction name identify different contacts')
      requireThat(party && known.has(party.toLowerCase()), `${kind === 'invoice' ? 'Customer' : 'Vendor'} "${party}" is not in the contact list`)
      const num = text(r.cells['num'], `${kind === 'invoice' ? 'Invoice' : 'Bill'} number`, 80)
      requireThat(r.cells.amount?.trim(), 'The original transaction amount is missing from the report')
      const open = amount(r.cells['open balance'], 'Open balance'), original = amount(r.cells.amount, 'Amount')
      requireThat(open > 0 && original >= open, 'Open balance must be positive and no larger than the original amount')
      const transactionType = r.cells['transaction type']?.trim().toLowerCase()
      requireThat(!transactionType || transactionType === kind, 'The report row is a different transaction type from this opening item')
      const numberKey = (kind === 'invoice' ? num : `${party}|${num}`).toLowerCase()
      requireThat(!numbers.has(numberKey), 'Duplicate transaction number for the Pantry record; review the source transactions')
      const day = usDate(r.cells['date'], 'Date')
      requireThat(day <= cutoverDate, `Dated after the cutover date ${cutoverDate}`)
      const due = r.cells['due date']?.trim() ? usDate(r.cells['due date'], 'Due date') : day
      read(file, r, [partyColumn, 'date', 'num', 'due date', 'open balance', 'amount', 'transaction type', 'memo/description', 'memo'], num)
      if (!r.cells['due date']?.trim()) left(file, r, 'Missing due date', 'Pantry uses the issue date when the report contains no due date.', num)
      const memo = field(r, 'memo/description', 'memo')
      if (kind === 'invoice' && memo) left(file, r, 'Invoice report memo', 'The owner keeps this bookkeeping memo. The customer document shows only the opening summary.', num)
      if (open !== original) left(file, r, 'Prior settlement', 'The opening item carries the balance due and the original total; prior allocations remain in the old books.', num)
      numbers.add(numberKey)
      return { party, num, date: day, due, open, original, memo }
    }, () => `${partyName(r)}|${r.cells['num']}`)
  }
  items('openInvoices', 'invoice', customers)
  items('unpaidBills', 'bill', vendors)

  bankRecords(c, p.banks, accountNames, 'QuickBooks Online')

  const gl = report('generalLedger', ['date', 'transaction type', 'amount'], 'grouped')
  let history = 0
  for (const r of gl.rows) {
    if (!r.error && /^beginning balance$/i.test(r.cells['date']?.trim() ?? '')) {
      read('generalLedger', r, ['date', 'balance', 'amount'], r.group)
      left('generalLedger', r, 'Beginning balance', 'The account starts with this balance in the source report. The trial balance supplies the opening journal.', r.group)
      continue
    }
    history++
    attempt('history', 'generalLedger', r.row, () => {
      requireThat(r.cells.amount?.trim(), 'Ledger amount is missing')
      read('generalLedger', r, ['account', 'date', 'transaction type', 'num', 'name', 'memo/description', 'split', 'amount'], String(r.row))
      return { account: text(r.cells.account || r.group, 'Account heading', 200), date: usDate(r.cells['date'], 'Date'), type: r.cells['transaction type'] ?? '', num: r.cells['num'] ?? '',
        name: r.cells['name'] ?? '', memo: r.cells['memo/description'] ?? '', split: r.cells['split'] ?? '', amount: amount(r.cells['amount'], 'Amount'), row: r.row }
    }, () => String(r.row))
  }
  c.out.push({ kind: 'cutover', sourceId: cutoverDate, payload: { date: cutoverDate, rows: tbRows }, artifact: 'trialBalance', row: 0 })
  return { list: c.out, cutoverDate, tbRows, accountNames, inputCounts, extraChecks, notImported: [...notImported,
    { what: 'General ledger transactions as ledger entries', count: history, why: 'They come in as read-only history lines for reference; the trial balance carries their effect, so posting them again would count them twice.' },
    { what: 'Contact terms', count: 0, why: 'The contact report does not establish numeric terms. Pantry uses its 30-day default for new transactions; imported due dates come from the open-item reports.' },
    { what: 'Attachments', count: 0, why: 'The report package contains no files. Review the separate attachment ZIP in Document archive originals; exact source matches are required for placement.' },
    { what: 'Staff access', count: 0, why: 'QuickBooks Online reports do not contain the Manage Users roster, roles or sign-in status. Customer and vendor records carry no login authority.' },
  ] }
}

export const quickbooks: Source = {
  key: 'quickbooks-online', name: 'QuickBooks Online', prefix: 'qbo', namespace: 'qbo-cutover', files: FILES, labels: LABELS, parse,
  missingDocuments: n => `${n} open invoices and bills need their source originals. Review a separate attachment archive in Document archive originals, or upload files in Documents.`,
}
