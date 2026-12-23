// What every move-in source hands the shared kit:
// its files, and those files parsed into one record per row in the same shapes,
// so the tie-outs, the import plan and the sign-off are the same for both.
import { sha256 } from '../../modules/import-kit/src/d1/index'
import { addDays, cents, date, moneyText, optionalText, requireThat, text, type Data } from '../core'
import { csvRows, plainDate } from '../statement-files'
import { homeCurrency } from '../../money'
import type { SplitLine } from '../opening-splits/store'
import type { Checks } from './plan'

export type Rec = { kind: string; sourceId: string; payload: Data; artifact: string; row: number }
export type Account = { name: string; code: string; type: string; subtype: string; detail: string; description: string }
export type TbRow = { className?:string;locationName?:string;projectName?:string;account: string; debit: number; credit: number; row: number }
/** Something in the files that does not come in, with how many and why. */
export type Left = { what: string; count: number; why: string }

export type Parsed = {
  list: Rec[]; cutoverDate: string; tbRows: TbRow[]
  /** Accounts by lower-case name (and any other spelling the trial balance uses). */
  accountNames: Map<string, Account>
  /** Source-specific tie-outs, beside the shared ones. */
  extraChecks: Checks
  /** Why open items can come to more than their control account, where the exports leave something out. */
  unlisted?: string
  nativeIds?: Record<string, string>
  snapshots?: Record<string, string>
  nativeValues?: Record<string, Data>
  listOnly?: boolean
  /** What the open items are made of, where the files say it line by line. Accounts by name. */
  splits?: { kind: 'invoice' | 'bill'; credit: boolean; party: string; num: string; open: number; lines: (Omit<SplitLine, 'accountId'> & { account: string | null })[]; evidence: string }[]
  notImported: Left[]
}

export type Package = { files: Record<string, { name: string; content: string; base64?: string }>; banks: Data[]; cutoverDate?: string; stop?: string[] }

export type Source = {
  key: 'quickbooks-online' | 'xero' | 'spreadsheet'
  name: string
  /** Prefix of every imported row's id, and the import kit's namespace and mapping version. */
  prefix: string
  namespace: string
  files: readonly string[]
  labels: Record<string, string>
  /** Exports a move can go without. What stays behind is listed. */
  optional?: readonly string[]
  parse(p: Package): Parsed
  /** The sentence about source documents the export does not carry. */
  missingDocuments(openItems: number): string
}

const key = (s: string) => sha256(s.trim().toLowerCase()).slice(0, 20)
export const idsFor = (prefix: string) => ({
  account: (name: string) => `${prefix}-account-${key(name)}`,
  contact: (kind: string, name: string) => `${prefix}-${kind}-${key(name)}`,
  bank: (name: string) => `${prefix}-bank-${key(name)}`,
  invoice: (num: string) => `${prefix}-invoice-${key(num)}`,
  bill: (vendor: string, num: string) => `${prefix}-bill-${key(vendor + '|' + num)}`,
  credit: (party: string, num: string) => `${prefix}-credit-${key(party + '|' + num)}`,
  cutover: (day: string) => `${prefix}-cutover-${day}`,
  history: (row: number) => `${prefix}-history-${row}`,
})

/** Collects records; a row that cannot map stays in the plan as a refusal with its reason. */
export function collector() {
  const out: Rec[] = []
  const refuse = (kind: string, artifact: string, row: number, reason: string, payload: Data = {}) => out.push({ kind, sourceId: `${artifact}:${row}`, payload: { ...payload, refused: reason }, artifact, row })
  const attempt = (kind: string, artifact: string, row: number, build: () => Data, sourceId: () => string) => {
    try { const payload = build(); out.push({ kind, sourceId: sourceId(), payload, artifact, row }) } catch (e) { refuse(kind, artifact, row, (e as Error).message) }
  }
  return { out, refuse, attempt }
}

/** Numbers a system lets people leave blank or use twice, made distinct without hiding what was printed. */
export function numbering() {
  const used = new Set<string>(), changed: string[] = []
  return { changed, take(party: string, num: string, day: string, total: number, scope = '') {
    const plain = num.trim().slice(0, 80) || `${day} ${moneyText(total)}`
    let given = plain
    for (let n = 1; used.has(`${scope}|${given}`.toLowerCase()); n++) given = `${plain.slice(0, 30)} · ${party.slice(0, 40)}${n > 1 ? ` ${n}` : ''}`
    used.add(`${scope}|${given}`.toLowerCase())
    if (given !== num.trim()) changed.push(`${party}: ${num.trim() || 'no number'} is now ${given}`)
    return given
  } }
}

/** What no export carries whichever product it came from, and what the old product must still report for the days before the switch. Spreadsheets do not say which product that was. */
export function leftBehind(product: string | null, exports: string, r: { list: Rec[]; cutoverDate: string; tbRows: TbRow[]; accountNames: Map<string, Account> }): Left[] {
  const old = product ?? 'the old product', reports = product ? `the ${product}` : 'the old product’s'
  const cards = [...new Set(r.tbRows.map(t => r.accountNames.get(t.account.toLowerCase())).filter(a => a?.type === 'liability' && a.subtype === 'bank').map(a => a!.name))]
    .filter(name => !r.list.some(x => x.kind === 'bank' && x.payload.account === name))
  const tax = r.tbRows.filter(t => r.accountNames.get(t.account.toLowerCase())?.subtype === 'tax').reduce((s, t) => s + t.credit - t.debit, 0)
  return [
    ...(tax ? [{ what: 'Sales tax reports up to the cutover date', count: 0, why: `The ${moneyText(Math.abs(tax))} ${tax > 0 ? 'still owed' : 'paid in advance or due back'} comes in as a balance, but Pantry’s sales tax report starts after ${r.cutoverDate}. It includes tax inside the open invoices and credits that came in only once their lines are known and the company counts tax when it is paid. File the earlier period from ${reports} sales tax report and record its payment against the sales tax account.` }] : []),
    ...cards.map(name => ({ what: `The last statement of ${name}`, count: 0, why: 'The card’s balance comes in, but no statement was entered for it, so its next statement cannot be loaded yet. Enter it with the bank accounts, where what you owe is a negative balance, or add the card under Bank after the move.' })),
    ...(homeCurrency() === 'USD' && !r.cutoverDate.endsWith('-12-31') ? [{ what: '1099 totals up to the cutover date', count: 0, why: `Pantry counts contractor payments recorded here. Add the ones ${old} shows from 1 January to ${r.cutoverDate} when you file.` }] : []),
    { what: `Recurring invoices and bills, ${product === 'Xero' ? 'quotes' : 'estimates'}, purchase orders and bank rules`, count: 0, why: `${exports} carry none. List the recurring ones from ${old}, turn them off there, and set them up again before their next date.` },
    { what: 'Who asked not to be reminded or emailed', count: 0, why: `No ${product ? `${product} ` : ''}${product === 'QuickBooks' ? 'report' : 'export'} carries it. Name those customers at review; Pantry keeps automatic reminders and receipts off for them.` },
  ]
}

/** Items the books hold that no reconciled statement shows yet, from the reconciliation report:
 * records, or lines of date, description, amount with money out negative. */
function uncleared(value: unknown, from: string, to: string) {
  const list: Data[] = Array.isArray(value) ? value : typeof value === 'string' ? csvRows(value).filter(r => r.some(c => c.trim()) && !/^date$/i.test((r[0] ?? '').trim()))
    .map(r => ({ date: r[0], name: r.slice(1, -1).map(c => c.trim()).filter(Boolean).join(' '), amount: r.at(-1) })) : []
  requireThat(list.length <= 1000, 'List at most 1,000 items that are not on a statement yet')
  return list.map((x, i) => {
    const label = `Item ${i + 1} not on a statement`, day = /^\d{4}-/.test(String(x.date)) ? date(x.date, label) : plainDate(String(x.date ?? ''), label)
    requireThat(day <= to, `${label} is dated after the cutover date ${to}`)
    const amount = cents(String(x.amount ?? '').replace(/[$£€,]/g, '').replace(/^\((.*)\)$/, '-$1'), label, { signed: true })
    // The first statement brought to Pantry starts after the reconciled one, so an older item counts from that day.
    return { date: day, from: day > from ? day : addDays(from, 1), amount, what: optionalText([x.type, x.number, x.name].filter(Boolean).join(' '), label, 160) }
  })
}

/** The bank details a person types at review: one per Bank account on the trial balance. */
export function bankRecords(c: ReturnType<typeof collector>, banks: Data[], accountNames: Map<string, Account>, sourceName: string, cutoverDate: string) {
  for (const [i, b] of banks.entries()) c.attempt('bank', 'banks', i + 1, () => {
    const name = text(b.account, `Bank account (${sourceName} name)`, 200)
    const account = accountNames.get(name.toLowerCase())
    requireThat(account && account.subtype === 'bank', `"${name}" is not a bank account or credit card in the ${sourceName} chart of accounts`)
    const last4 = text(b.last4, 'Last four digits', 4)
    requireThat(/^\d{4}$/.test(last4), 'Enter the last four digits of the account number')
    const statementDate = b.statementDate ? date(b.statementDate, 'Last reconciled statement date') : cutoverDate
    requireThat(statementDate <= cutoverDate, `${account.name}: the last reconciled statement ends on or before the cutover date ${cutoverDate}`)
    const outstanding = uncleared(b.outstanding, statementDate, cutoverDate)
    requireThat(!outstanding.length || b.statementDate, `${account.name}: give the date of the last reconciled statement with the items it does not show`)
    return { account: account.name, institution: text(b.institution, 'Bank', 120), last4, statementBalance: cents(b.statementBalance, 'Reconciled statement balance', { signed: true, zero: true }),
      ...(statementDate < cutoverDate ? { statementDate } : {}), ...(outstanding.length ? { outstanding } : {}) }
  }, () => b.account)
}
