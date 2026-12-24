// What the owner reads before a yes, here and on their Business's Today: whom a
// call concerns, its sum with the currency, and each fact on a line of its own.
import type { ApprovalSummary } from '../../modules/agent-door/index.ts'
import type { Data } from '../core'
import { all, one } from '../db'
import type { Target } from '../processor-payouts/match'

// The door takes a label of more than 160 characters, or one with a line break,
// for words that go out to somebody. The record's digest has to fit beside the first.
const WIDTH = 92

/** Without the marks that turn the direction of the text around them, so a name or memo from outside reads in its own order
 *  and leaves the amounts beside it alone. */
const upright = (words: string) => words.replace(/[\u202a-\u202e\u2066-\u2069]/g, '')

function folded(fact: string) {
  const lines: string[] = []
  let rest = upright(fact).replace(/\s+/g, ' ').trim()
  while (rest.length > WIDTH) {
    const space = rest.lastIndexOf(' ', WIDTH), between = space > WIDTH / 2, at = between ? space : WIDTH
    lines.push(rest.slice(0, at))
    rest = (between ? '… ' : '…') + rest.slice(at).trimStart()
  }
  return rest ? [...lines, rest] : lines
}

/** The facts as they were before `folded`, so that a value an erasure looks for stands in one piece. */
export const unfolded = (items: string[]) => items.reduce<string[]>((facts, item) =>
  facts.length && item.startsWith('…') ? [...facts.slice(0, -1), facts.at(-1) + item.slice(1)] : [...facts, item], [])

export const plain = (minor: number) => (minor < 0 ? '-' : '') + (Math.floor(Math.abs(minor) / 100)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + String(Math.abs(minor) % 100).padStart(2, '0')
export const sum = (minor: number, currency: string) => currency + ' ' + plain(minor)

/** An amount as the agent wrote it, with every decimal it gave and never fewer than two. */
export function written(amount: unknown) {
  const [whole, decimals = ''] = String(amount).split('.')
  return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + decimals.padEnd(2, '0')
}

export type OwnerWords = {
  /** The act in one line, with the number of the invoice, bill or credit it concerns. */
  description: string
  /** The customer or supplier. */
  party?: string
  /** What the measured sum is, where it is not simply the amount. */
  sumLabel?: string
  /** Every other fact the owner decides on, one each. */
  facts?: (string | 0 | false | null | undefined)[]
  /** Mail that goes out: its readers and its exact words. */
  mail?: { to: string[]; text: string }
}

/** The digest stands in the brackets the door keeps for record IDs: a page shows it with the IDs, and a list leaves it out. */
export function ownerSummary(words: OwnerWords, value: number | undefined, currency: string, digest: string): ApprovalSummary {
  const { description, party, sumLabel = 'Amount', facts = [], mail } = words
  const [first, ...rest] = [description, value ? `${sumLabel}: ${sum(value, currency)}` : '', ...facts].flatMap(fact => fact ? folded(fact) : [])
  return {
    ...(party ? { target: { name: upright(party) } } : {}),
    ...(mail ? { recipients: mail.to, text: mail.text } : {}),
    items: [`${first} (${digest.slice(0, 8)}-${digest.slice(8)})`, ...rest],
  }
}

/** A read changes nothing, so it needs no digest of what it would change. */
export const readSummary = ({ description, party }: OwnerWords): ApprovalSummary => ({ ...(party ? { target: { name: party } } : {}), items: folded(description) })

/** A name for each ID. An ID with no record keeps standing for itself; the books refuse it right after. */
async function names(db: D1Database, sql: string, ids: unknown[]) {
  const found = new Map((await all(db, sql, JSON.stringify([...new Set(ids.filter(Boolean))]))).map(r => [r.id as string, r.name as string]))
  return (id: string) => found.get(id) ?? id
}
export const accountNames = (db: D1Database, ids: unknown[]) => names(db, "SELECT id, code || ' ' || name AS name FROM pt_accounts WHERE id IN (SELECT value FROM json_each(?))", ids)
export const contactNames = (db: D1Database, ids: unknown[]) => names(db, 'SELECT id, name FROM pt_contacts WHERE id IN (SELECT value FROM json_each(?))', ids)
export const taxNames = (db: D1Database, ids: unknown[]) => names(db, 'SELECT id, name FROM pt_tax_codes WHERE id IN (SELECT value FROM json_each(?))', ids)
export const bankName = async (db: D1Database, id: string) =>
  (await names(db, "SELECT id, name || ' …' || number_last4 AS name FROM pt_bank_accounts WHERE id IN (SELECT value FROM json_each(?))", [id]))(id)
export const statementName = async (db: D1Database, s: Data) => `${await bankName(db, s.bank_account_id)}, ${s.start_date} to ${s.end_date}`

/** Lines of a sale or a bill as the agent wrote them: what, how much, to which account and with which tax. */
export async function documentLines(db: D1Database, lines: Data[], currency: string) {
  const account = await accountNames(db, lines.map(l => l.accountId)), tax = await taxNames(db, lines.map(l => l.taxCode))
  return lines.map(l => `${l.description}: ${l.quantity === undefined || Number(l.quantity) === 1 ? '' : l.quantity + ' × '}${currency} ${written(l.rate ?? l.amount)}, account ${account(l.accountId)}`
    + (l.taxCode ? `, tax ${tax(l.taxCode)}` : '') + (l.tax ? ` ${written(l.tax)}` : ''))
}

/** Journal lines as debits and credits on named accounts, and what a tax line adds to the tax report. */
export async function postingLines(db: D1Database, lines: Data[], currency: string) {
  const account = await accountNames(db, lines.map(l => l.accountId)), tax = await taxNames(db, lines.map(l => l.taxCode))
  return lines.map(l => `${Number(l.debit) ? 'Debit' : 'Credit'} ${account(l.accountId)}: ${currency} ${written(Number(l.debit) ? l.debit : l.credit)}`
    + (l.taxCode ? `, tax ${tax(l.taxCode)} on ${l.taxSide} of ${currency} ${written(l.taxNet)}` : ''))
}

/** The customer or supplier of entry `e`, where its memo does not name them. */
export const PARTY = "coalesce((SELECT ', ' || group_concat(DISTINCT c.name) FROM pt_journal_lines x JOIN pt_contacts c ON c.id = x.contact_id WHERE x.entry_id = e.id AND instr(e.memo, c.name) = 0), '')"

/** Entries the books hold: number, day, what each says, its sum and whom it concerns. */
export async function entryLines(db: D1Database, ids: string[]) {
  const rows = new Map((await all(db, `SELECT e.id, coalesce(e.number || ' of ', '') || e.entry_date || ': ' || e.memo AS name, ${PARTY} AS party, (SELECT sum(debit_cents) FROM pt_journal_lines WHERE entry_id = e.id) AS total
    FROM pt_journal_entries e WHERE e.id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))).map(r => [r.id as string, `${r.name}, ${plain(r.total)}${r.party}`]))
  return ids.map(id => 'Entry ' + (rows.get(id) ?? id))
}

/** What payout lines settle: each record with its number, and the customer or supplier it belongs to. */
export async function settledRecords(db: D1Database, targets: Target[]) {
  const party = (t: Target) => t.kind === 'held' ? t.held.contactId : t.kind === 'bill' ? t.bill.vendorId : t.sale.customerId
  const contact = await contactNames(db, targets.map(party))
  const number = await names(db, 'SELECT id, number AS name FROM pt_invoices WHERE id IN (SELECT value FROM json_each(?))', targets.flatMap(t => t.kind === 'held' ? t.held.invoices : []))
  const record = (t: Target) => t.kind === 'held' ? `the ${t.held.kind} of ${t.held.date} over ${plain(t.held.amount)}${t.held.invoices.length ? ' for ' + t.held.invoices.map(number).join(', ') : ''}`
    : t.kind === 'bill' ? 'bill ' + t.bill.number
    : t.kind === 'refund' ? t.source.kind === 'credit' ? `credit ${t.source.number} of invoice ${t.sale.number}` : `money left from the payment of ${t.source.date} for ${t.sale.number}`
    : 'invoice ' + t.sale.number
  return (t: Target) => `${record(t)}, ${contact(party(t))}`
}

/** The invoices, bills or credits a payment is applied to. */
export async function settledBy(db: D1Database, paymentId: string) {
  const rows = await all(db, `SELECT DISTINCT coalesce(i.number, b.reference) AS number FROM pt_allocations a LEFT JOIN pt_invoices i ON i.id = a.target_id LEFT JOIN pt_bills b ON b.id = a.target_id
    WHERE a.source_kind = 'payment' AND a.source_id = ? AND a.voided_by IS NULL ORDER BY number`, paymentId)
  return rows.map(r => r.number).filter(Boolean).join(', ')
}
export const contactName = async (db: D1Database, id: string) => (await one(db, 'SELECT name FROM pt_contacts WHERE id = ?', id))?.name as string | undefined
