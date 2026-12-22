// QuickBooks Online's cutover package: seven report exports saved as CSV, each
// row parsed into one import record. See MOVE-IN.md.
import { date, requireThat, text } from '../core'
import { usDate } from '../statement-files'
import { amount, asOf, report as readReport } from './report'
import { bankRecords, collector, numbering, type Account, type Package, type Parsed, type Source, type TbRow } from './source'
import { parseQboSnapshot } from './qbo-snapshot'

const FILES = ['accounts', 'customers', 'vendors', 'trialBalance', 'openInvoices', 'unpaidBills', 'generalLedger'] as const
const LABELS: Record<string, string> = { accounts: 'Account List', customers: 'Customer Contact List', vendors: 'Vendor Contact List', trialBalance: 'Trial Balance', openInvoices: 'Open Invoices', unpaidBills: 'Unpaid Bills', generalLedger: 'General Ledger' }
const report = (source: string, required: string[], label: string, flat = false) => readReport(source, required, label, 'Export the report from QuickBooks Online unchanged.', flat)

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

/** "Net 15" → 15, "Due on receipt" → 0; anything else is left at Pantry's default. */
function termsDays(value = '') {
  const net = /^net\s*(\d{1,3})$/i.exec(value.trim())
  return net && Number(net[1]) <= 365 ? Number(net[1]) : /^due (up)?on receipt$/i.test(value.trim()) ? 0 : null
}

function parse(p: Package): Parsed {
  if (p.files.apiSnapshot) return parseQboSnapshot(p)
  const c = collector(), { attempt, refuse } = c

  const accounts = report(p.files.accounts.content, ['type', 'detail type'], 'Account List')
  const accountNames = new Map<string, Account>()
  for (const r of accounts.rows) attempt('account', 'accounts', r.row, () => {
    const name = text(r.cells['full name'] ?? r.cells['account'], 'Account name', 200)
    const mapped = ACCOUNT_TYPES[(r.cells['type'] ?? '').toLowerCase()]
    requireThat(mapped, `Account type "${r.cells['type']}" is not a QuickBooks Online account type Pantry maps`)
    const detail = r.cells['detail type'] ?? ''
    const subtype = mapped[0] === 'equity' && /retained earnings/i.test(detail) ? 'retained' : mapped[0] === 'liability' && /sales tax payable/i.test(detail) ? 'tax' : mapped[1]
    const code = (r.cells['account #'] ?? '').trim()
    const a = { name, code, type: mapped[0], subtype, detail: r.cells['detail type'] ?? '', description: r.cells['description'] ?? '' }
    accountNames.set(name.toLowerCase(), a)
    if (code) accountNames.set(`${code} ${name}`.toLowerCase(), a)
    return a
  }, () => r.cells['full name'] ?? r.cells['account'])

  const contacts = (file: 'customers' | 'vendors', kind: 'customer' | 'vendor') => {
    // The column is "Customer full name" in the current list and "Customer" in the older one.
    const long = `${kind} full name`, column = p.files[file].content.toLowerCase().includes(long) ? long : kind
    const rep = report(p.files[file].content, [column], LABELS[file], true)
    const names = new Set<string>()
    for (const r of rep.rows) attempt(kind, file, r.row, () => {
      const name = text(r.cells[column], `${kind} name`, 200)
      requireThat(!names.has(name.toLowerCase()), `${name} appears twice`)
      names.add(name.toLowerCase())
      const [email = '', ...others] = [...new Set((r.cells['email'] ?? '').split(/[;,]/).map(e => e.trim().toLowerCase()).filter(e => e.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)))]
      const phone = (r.cells['phone numbers'] || r.cells['phone'] || '').replace(/^phone:\s*/i, '').split(/\s+(?=mobile:|fax:|other:)/i)[0].slice(0, 40)
      const address = (r.cells['billing address'] || r.cells['bill address'] || r.cells['address'] || '').slice(0, 500), terms = termsDays(r.cells['terms'])
      return { name, email, ...(others.length ? { others } : {}), ...(phone ? { phone } : {}), ...(address ? { address } : {}), ...(terms === null ? {} : { terms }) }
    }, () => r.cells[column])
    return names
  }
  const customers = contacts('customers', 'customer'), vendors = contacts('vendors', 'vendor')

  const tb = report(p.files.trialBalance.content, ['debit', 'credit'], 'Trial Balance')
  const cutoverDate = p.cutoverDate ? date(p.cutoverDate, 'Cutover date') : asOf(tb.title)
  requireThat(cutoverDate, 'The Trial Balance names no "As of" date; enter the cutover date')
  const tbRows: TbRow[] = []
  for (const r of tb.rows) {
    const name = (r.cells[tb.header[0]] ?? '').trim() || r.group
    try {
      const account = accountNames.get(name.toLowerCase())
      requireThat(account, `Trial balance account "${name}" is not in the Account List`)
      const debit = amount(r.cells['debit'] ?? '', 'Debit'), credit = amount(r.cells['credit'] ?? '', 'Credit')
      requireThat(debit >= 0 && credit >= 0 && (debit === 0 || credit === 0), 'A trial balance row has a debit or a credit')
      if (debit || credit) tbRows.push({ account: account.name, debit, credit, row: r.row })
    } catch (e) { refuse('trial-balance', 'trialBalance', r.row, (e as Error).message, { account: name }) }
  }

  const numbers = numbering(), seen = new Set<string>()
  const itemId = (kind: string, party: string, num: string, row: number) => {
    const plain = `${party}|${num || `row ${row}`}`, id = seen.has(`${kind}:${plain}`) ? `${plain}|row ${row}` : plain
    seen.add(`${kind}:${plain}`)
    return id
  }
  const items = (file: 'openInvoices' | 'unpaidBills', kind: 'invoice' | 'bill', known: Set<string>) => {
    const rep = report(p.files[file].content, ['date', 'num', 'open balance'], LABELS[file])
    for (const r of rep.rows) attempt(kind, file, r.row, () => {
      const party = r.group || r.cells['customer'] || r.cells['vendor']
      requireThat(party && known.has(party.toLowerCase()), `${kind === 'invoice' ? 'Customer' : 'Vendor'} "${party}" is not in the contact list`)
      const open = amount(r.cells['open balance'], 'Open balance'), original = amount(r.cells['amount'] ?? r.cells['open balance'], 'Amount')
      requireThat(open !== 0, 'Open balance is zero')
      const day = usDate(r.cells['date'], 'Date')
      requireThat(day <= cutoverDate, `Dated after the cutover date ${cutoverDate}`)
      // Money or credit held for the party: a credit memo, a payment not applied to an invoice, a vendor credit.
      const credit = open < 0, scope = kind === 'invoice' ? '' : `${credit ? 'credit' : 'bill'}|${party.toLowerCase()}`
      const num = numbers.take(party, r.cells['num'] ?? '', day, original, scope)
      return { party, num, date: day, due: r.cells['due date'] ? usDate(r.cells['due date'], 'Due date') : day, open: Math.abs(open), original: Math.abs(original), ...(credit ? { credit: r.cells['transaction type'] || 'Credit' } : {}) }
    }, () => itemId(kind, r.group, r.cells['num'] ?? '', r.row))
  }
  items('openInvoices', 'invoice', customers)
  items('unpaidBills', 'bill', vendors)

  bankRecords(c, p.banks, accountNames, 'QuickBooks Online', cutoverDate)

  const gl = p.files.generalLedger && report(p.files.generalLedger.content, ['date', 'transaction type', 'amount'], 'General Ledger')
  let history = 0
  for (const r of gl?.rows ?? []) {
    if (/beginning balance/i.test(r.cells['date'] ?? '') || (!r.cells['date'] && !r.cells['amount'])) continue
    history++
    attempt('history', 'generalLedger', r.row, () => ({
      account: text(r.group, 'Account heading', 200), date: usDate(r.cells['date'], 'Date'), type: r.cells['transaction type'] ?? '', num: r.cells['num'] ?? '',
      name: r.cells['name'] ?? '', memo: r.cells['memo/description'] ?? '', split: r.cells['split'] ?? '', amount: amount(r.cells['amount'], 'Amount'), row: r.row,
    }), () => String(r.row))
  }
  const taxOwed = tbRows.filter(t => accountNames.get(t.account.toLowerCase())?.subtype === 'tax').reduce((s, t) => s + t.credit - t.debit, 0)
  c.out.push({ kind: 'cutover', sourceId: cutoverDate, payload: { date: cutoverDate, rows: tbRows }, artifact: 'trialBalance', row: 0 })
  return { list: c.out, cutoverDate, tbRows, accountNames, extraChecks: [], notImported: [
    ...(numbers.changed.length ? [{ what: 'Numbers left blank or used twice', count: numbers.changed.length, why: `Every item came in, but these are listed under another number. The customer or vendor still has the old one: ${numbers.changed.join('; ')}.` }] : []),
    ...(!gl ? [{ what: 'General Ledger history', count: 0, why: 'The export was not supplied. Keep it with your records; past transactions cannot be looked up in Pantry.' }] : []),
    ...(taxOwed ? [{ what: 'Sales tax reports up to the cutover date', count: 0, why: `The ${(taxOwed / 100).toFixed(2)} still owed comes in as a balance, but Pantry’s sales tax report starts after ${cutoverDate}. File the earlier period from the QuickBooks sales tax report and record its payment against the sales tax account.` }] : []),
    { what: 'Recurring invoices and bills, estimates, purchase orders and bank rules', count: 0, why: 'These seven reports carry none. List the recurring ones from QuickBooks and set them up again before their next date.' },
    { what: 'Who asked not to be reminded or emailed', count: 0, why: 'No QuickBooks report carries it. Name those customers at review; Pantry keeps automatic reminders and receipts off for them.' },
    ...(gl ? [{ what: 'General ledger transactions as ledger entries', count: history, why: 'They come in as read-only history lines for reference; the trial balance carries their effect, so posting them again would count them twice.' }] : []),
    { what: 'Attachments', count: 0, why: 'Review the separate attachment archive in Document archive originals; files without exact source matches wait for owner placement.' },
  ] }
}

export const quickbooks: Source = {
  optional: ['generalLedger'],
  key: 'quickbooks-online', name: 'QuickBooks Online', prefix: 'qbo', namespace: 'qbo-cutover', files: FILES, labels: LABELS, parse,
  missingDocuments: n => `${n} open invoices and bills need their source originals. Review a separate attachment archive in Document archive originals, or upload files in Documents.`,
}
