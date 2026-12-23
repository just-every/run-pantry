// What doesn't add up, found by plain rules over the books: a deposit nothing
// explains, money out still unfiled or a cost without its receipt past a set
// age, the same payment made twice, and a bank balance the books cannot reach.
// Each finding becomes one question with the answers that would settle it,
// every answer naming exactly what it changes. Nothing here writes.
import { addDays, daysBetween, longDay, monthBounds, moneyText, type Data } from '../core'
import { all, one } from '../db'
import { payeeKey } from '../rules'
import { missingReceipts } from '../receipts/attachments'
import { bankDay } from '../cutover/opening-bank'
import { recordedEntries, type Recorded } from './recorded'

export type Action =
  | { type: 'category'; accountId: string }
  | { type: 'invoice'; invoiceId: string; contactId: string }
  | { type: 'bill'; billId: string; contactId: string }
  | { type: 'transfer'; otherBankAccountId: string }
  | { type: 'posting'; journalLineId: string }
  | { type: 'no-receipt' }
  | { type: 'note' }
  | { type: 'dismiss' }
/** One answer the owner can give. `learn`: it can become a bank rule. `note`: it needs a few words. `from`: where a category came from. */
export type Choice = { id: string; label: string; effect: string; action: Action; learn?: boolean; note?: string; from?: 'history' | 'usual' | 'guess' }
export type Issue = {
  kind: 'unmatched-deposit' | 'unfiled' | 'missing-receipt' | 'duplicate-payment' | 'balance-mismatch'
  fingerprint: string; subjectKind: string; subjectId: string; period: string; recordDate: string; amount: number
  title: string; question: string; why: string; facts: Data; choices: Choice[]
  /** For a line to file: what the model may be asked to suggest a category for. */
  line?: Data
}
export type Settings = { deposit_days: number; file_days: number; receipt_cents: number }

const shortDay = (d: string) => longDay(d).replace(/, \d{4}$/, '')
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
const title = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase())

/** The month's accrual net income, so an answer can say what it moves. */
export class NetIncome {
  private cache = new Map<string, number>()
  constructor(private db: D1Database) {}
  async of(period: string) {
    if (!this.cache.has(period)) {
      const { start, end } = monthBounds(period)
      const r = await one<{ n: number }>(this.db, `SELECT COALESCE(SUM(l.credit_cents - l.debit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
        WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? AND a.type IN ('income', 'expense')`, start, end)
      this.cache.set(period, Number(r?.n ?? 0))
    }
    return this.cache.get(period)!
  }
}

const MONTH = (period: string) => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][Number(period.slice(5, 7)) - 1]

/** "Files it to 6200 Software; October net income $9,840.00 → $9,785.01." */
export async function categoryEffect(net: NetIncome, account: Data, signed: number, period: string) {
  const to = `Files it to ${account.code} ${account.name}`
  if (account.type !== 'income' && account.type !== 'expense') return `${to}; net income does not change.`
  const before = await net.of(period)
  return `${to}; ${MONTH(period)} net income ${moneyText(before)} → ${moneyText(before + signed)}.`
}

type Ctx = { db: D1Database; today: string; settings: Settings; net: NetIncome; accounts: Data[]; locked: Data[]; banks: Data[]; books: (line: Data) => Recorded }

const lockedOn = (c: Ctx, day: string) => c.locked.some(p => day >= p.start_date && day <= p.end_date)
const accountById = (c: Ctx, id: string) => c.accounts.find(a => a.id === id)

/** Where people filed this payee before, most often first. */
async function history(c: Ctx, line: Data) {
  const key = payeeKey(line), direction = line.amount_cents < 0 ? 'out' : 'in'
  if (!key) return []
  const rows = await all(c.db, `SELECT l.payee, l.description, l.amount_cents, jl.account_id FROM pt_matches m
    JOIN pt_match_bank_lines mb ON mb.match_id = m.id AND mb.active = 1 JOIN pt_bank_lines l ON l.id = mb.bank_line_id
    JOIN pt_match_postings mp ON mp.match_id = m.id AND mp.active = 1 JOIN pt_journal_lines bl ON bl.id = mp.journal_line_id
    JOIN pt_journal_entries e ON e.id = bl.entry_id AND e.source_kind = 'bank' JOIN pt_journal_lines jl ON jl.entry_id = e.id AND jl.id <> bl.id
    WHERE m.status = 'approved' AND l.bank_account_id = ? ORDER BY l.posted_date DESC LIMIT 1000`, line.bank_account_id)
  const counts = new Map<string, number>()
  for (const r of rows) if (payeeKey(r) === key && (r.amount_cents < 0 ? 'out' : 'in') === direction) counts.set(r.account_id, (counts.get(r.account_id) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ account: accountById(c, id), n })).filter(x => x.account?.active && !['receivable', 'payable', 'retained'].includes(x.account.subtype))
}

/** A past filing, offered again: to a category, or (when it went to another bank account) as a transfer. */
async function asBefore(c: Ctx, line: Data, h: { account?: Data; n: number }): Promise<Choice | null> {
  const a = h.account!
  if (a.subtype !== 'bank') return categoryChoice(c, line, a, `${a.name}, as before (${plural(h.n, 'time')})`, 'history')
  const other = c.banks.find(b => b.account_id === a.id && b.id !== line.bank_account_id)
  return other ? { id: `transfer:${other.id}`, label: `Money moved ${line.amount_cents < 0 ? 'to' : 'from'} ${other.name}, as before (${plural(h.n, 'time')})`, effect: `Records a transfer ${line.amount_cents < 0 ? 'to' : 'from'} ${other.name}; net income does not change.`, action: { type: 'transfer', otherBankAccountId: other.id }, from: 'history' } : null
}

/** The categories people used most in the last 90 days, for a payee Pantry has never seen. */
async function usual(c: Ctx, type: 'income' | 'expense') {
  return (await all(c.db, `SELECT l.account_id, COUNT(*) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
    WHERE e.status = 'posted' AND a.type = ? AND a.active = 1 AND e.entry_date >= ? GROUP BY l.account_id ORDER BY n DESC, a.code LIMIT 3`, type, addDays(c.today, -90))).map(r => accountById(c, r.account_id)!).filter(Boolean)
}

/** The owner's equity account for money in or out that is the owner's own. */
function ownerAccount(c: Ctx, out: boolean) {
  const equity = c.accounts.filter(a => a.active && a.type === 'equity' && a.subtype === 'other')
  return (out ? equity.find(a => /draw|distribution/i.test(a.name)) : equity.find(a => /contribut|capital|invest/i.test(a.name))) ?? equity.find(a => /owner|equity|capital/i.test(a.name)) ?? equity[0]
}

async function categoryChoice(c: Ctx, line: Data, account: Data, label: string, from?: Choice['from']): Promise<Choice> {
  return { id: `account:${account.id}`, label, ...(from ? { from } : {}), effect: await categoryEffect(c.net, account, line.amount_cents < 0 ? -Math.abs(line.amount_cents) : line.amount_cents, line.posted_date.slice(0, 7)), action: { type: 'category', accountId: account.id }, learn: true }
}

const OPEN_LINES = `SELECT l.*, b.name AS bank_name, b.account_id AS ledger_account_id FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id
  WHERE l.removed_at IS NULL AND l.excluded_at IS NULL AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1)`

const matches = (held: Recorded): Choice[] => [...(held.own ? [held.own] : []), ...held.others].slice(0, 2)
  .map(e => ({ id: `posting:${e.id}`, label: `${e.memo}, recorded ${shortDay(e.date)}`, effect: 'Matches it to what you already recorded; nothing new is posted.', action: { type: 'posting', journalLineId: e.id } }))

function lineFacts(line: Data) {
  return { Date: longDay(line.posted_date), Account: line.bank_name, 'The bank says': line.description, ...(line.payee ? { Payee: line.payee } : {}), Amount: moneyText(line.amount_cents), From: line.source === 'feed' ? 'Bank feed' : 'Imported statement' }
}

/** The fact a question carries when its money is recorded already. */
export const RECORDED = 'Already recorded'

const lineTitle = (line: Data) => `${moneyText(Math.abs(line.amount_cents))} ${line.amount_cents > 0 ? 'deposit' : line.payee ? 'to ' + title(line.payee) : 'payment'} on ${shortDay(line.posted_date)}`

/** The books already hold this money, so all that is left is to match the two. */
function toMatch(line: Data, held: Recorded, kind: 'unfiled' | 'unmatched-deposit'): Issue {
  const amount = moneyText(Math.abs(line.amount_cents)), entry = `${held.own!.memo}, recorded ${longDay(held.own!.date)}`
  const moved = line.amount_cents > 0 ? `${amount} that came into ${line.bank_name}` : `${amount} ${line.payee ? `paid to ${title(line.payee)}` : `that left ${line.bank_name}`}`
  return {
    kind, fingerprint: `${kind === 'unfiled' ? 'unfiled' : 'deposit'}:${line.id}`, subjectKind: 'bank-line', subjectId: line.id, period: line.posted_date.slice(0, 7), recordDate: line.posted_date, amount: line.amount_cents,
    title: lineTitle(line),
    question: `Match the ${moved} on ${longDay(line.posted_date)} to ${entry}?`,
    why: 'It is already in your books, so it is not missing from your reports. The bank line only needs matching to that entry; do not record it again.',
    facts: { ...lineFacts(line), [RECORDED]: entry }, choices: matches(held),
  }
}

/** Why an entry of the same amount does not settle this line. */
const takenNote = ({ takenBy: t }: Recorded, line: Data) => t ? ` ${t.entry.memo}, recorded ${longDay(t.entry.date)}, already accounts for another ${moneyText(Math.abs(line.amount_cents))} line, on ${longDay(t.line.posted_date)}, so not for this one.` : ''

// Compute all live open amounts in one query per subledger. A truncated
// candidate list can make a still-open investigation look resolved.
const applied = (kind: 'invoice' | 'bill') => `SELECT a.target_id,sum(a.amount_cents) AS used
  FROM pt_allocations a LEFT JOIN pt_payments p ON a.source_kind='payment' AND p.id=a.source_id
  WHERE a.target_kind='${kind}' AND a.voided_by IS NULL AND (a.source_kind='credit' OR p.reversal_id IS NULL)
  GROUP BY a.target_id`

async function deposits(c: Ctx, lines: Data[]): Promise<Issue[]> {
  const out: Issue[] = []
  const open = await all(c.db, `SELECT i.id, i.number, i.issue_date, i.customer_id, c.name AS customer,
      i.total_cents - coalesce(a.used,0) AS open FROM pt_invoices i JOIN pt_contacts c ON c.id=i.customer_id
      LEFT JOIN (${applied('invoice')}) a ON a.target_id=i.id
      WHERE i.kind='invoice' AND i.status='issued' AND i.total_cents>coalesce(a.used,0) ORDER BY i.issue_date,i.number`)
  for (const line of lines.filter(l => l.amount_cents > 0 && daysBetween(l.posted_date, c.today) >= c.settings.deposit_days)) {
    const held = c.books(line)
    if (held.own) { out.push(toMatch(line, held, 'unmatched-deposit')); continue }
    const choices: Choice[] = matches(held)
    for (const inv of open.filter(i => i.open === line.amount_cents && i.issue_date <= line.posted_date).slice(0, 2))
      choices.push({ id: `invoice:${inv.id}`, label: `${inv.customer} paying invoice ${inv.number}`, effect: `Records ${inv.customer}'s payment of ${moneyText(line.amount_cents)} and marks invoice ${inv.number} paid; net income does not change.`, action: { type: 'invoice', invoiceId: inv.id, contactId: inv.customer_id } })
    const mirror = lines.find(o => o.bank_account_id !== line.bank_account_id && o.amount_cents === -line.amount_cents && Math.abs(daysBetween(o.posted_date, line.posted_date)) <= 3)
    if (mirror) choices.push({ id: `transfer:${mirror.bank_account_id}`, label: `Money moved from ${mirror.bank_name}`, effect: `Records a transfer from ${mirror.bank_name}; net income does not change.`, action: { type: 'transfer', otherBankAccountId: mirror.bank_account_id } })
    for (const h of (await history(c, line)).slice(0, 1)) { const x = await asBefore(c, line, h); if (x && !choices.some(y => y.id === x.id)) choices.push(x) }
    const owner = ownerAccount(c, false)
    if (owner && !choices.some(x => x.id === `account:${owner.id}`)) choices.push(await categoryChoice(c, line, owner, 'Money you put into the business'))
    const sales = (await usual(c, 'income'))[0] ?? c.accounts.find(a => a.active && a.type === 'income')
    if (sales && choices.length < 4 && !choices.some(x => x.id === `account:${sales.id}`)) choices.push(await categoryChoice(c, line, sales, `A sale you did not invoice in Pantry (${sales.name})`, 'usual'))
    out.push({
      kind: 'unmatched-deposit', fingerprint: `deposit:${line.id}`, subjectKind: 'bank-line', subjectId: line.id, period: line.posted_date.slice(0, 7), recordDate: line.posted_date, amount: line.amount_cents,
      title: lineTitle(line),
      question: `What was the ${moneyText(line.amount_cents)} that came into ${line.bank_name} on ${longDay(line.posted_date)}?`,
      why: `Nothing in the books is matched to it yet, ${daysBetween(line.posted_date, c.today)} days on, so Pantry cannot tell whether it is income.${takenNote(held, line)}`,
      facts: lineFacts(line), choices: choices.slice(0, 4), line,
    })
  }
  return out
}

async function unfiled(c: Ctx, lines: Data[]): Promise<Issue[]> {
  const out: Issue[] = []
  const bills = await all(c.db, `SELECT b.id,b.reference,b.bill_date,b.vendor_id,v.name AS vendor,
      b.total_cents - coalesce(a.used,0) AS open FROM pt_bills b JOIN pt_contacts v ON v.id=b.vendor_id
      LEFT JOIN (${applied('bill')}) a ON a.target_id=b.id
      WHERE b.status='posted' AND b.total_cents>coalesce(a.used,0) ORDER BY b.bill_date DESC,b.id`)
  for (const line of lines.filter(l => l.amount_cents < 0 && daysBetween(l.posted_date, c.today) >= c.settings.file_days)) {
    const held = c.books(line)
    if (held.own) { out.push(toMatch(line, held, 'unfiled')); continue }
    const abs = -line.amount_cents, choices: Choice[] = matches(held)
    const bill = bills.find(b => b.bill_date <= line.posted_date && b.open === abs)
    if (!choices.length && bill) choices.push({ id: `bill:${bill.id}`, label: `Paying ${bill.vendor}'s bill ${bill.reference}`, effect: `Records the payment to ${bill.vendor} and marks bill ${bill.reference} paid; net income does not change.`, action: { type: 'bill', billId: bill.id, contactId: bill.vendor_id } })
    for (const h of (await history(c, line)).slice(0, 2)) { const x = await asBefore(c, line, h); if (x) choices.push(x) }
    if (!choices.some(x => x.from === 'history'))
      for (const a of (await usual(c, 'expense')).slice(0, 2)) if (!choices.some(x => x.id === `account:${a.id}`)) choices.push(await categoryChoice(c, line, a, a.name, 'usual'))
    const owner = ownerAccount(c, true)
    if (owner && !choices.some(x => x.id === `account:${owner.id}`)) choices.push(await categoryChoice(c, line, owner, `A personal cost, not the business's (${owner.name})`))
    out.push({
      kind: 'unfiled', fingerprint: `unfiled:${line.id}`, subjectKind: 'bank-line', subjectId: line.id, period: line.posted_date.slice(0, 7), recordDate: line.posted_date, amount: line.amount_cents,
      title: lineTitle(line),
      question: `What was the ${moneyText(abs)} ${line.payee ? `paid to ${title(line.payee)}` : `that left ${line.bank_name}`} on ${longDay(line.posted_date)} for?`,
      why: `It has no category yet, ${daysBetween(line.posted_date, c.today)} days on, so it is missing from your reports.${takenNote(held, line)}`,
      facts: lineFacts(line), choices: choices.slice(0, 4), line,
    })
  }
  return out
}

async function receipts(c: Ctx): Promise<Issue[]> {
  const before = addDays(c.today, -c.settings.file_days), out: Issue[] = []
  // A bill that came with a move is a balance: its cost, and its document, are in the old books.
  const bills = await all(c.db, `SELECT b.id, b.reference, b.bill_date, b.total_cents, v.name AS vendor FROM pt_bills b JOIN pt_contacts v ON v.id = b.vendor_id
    WHERE b.status = 'posted' AND b.opening = 0 AND b.evidence_waived IS NULL AND b.bill_date <= ? AND b.total_cents >= ?
      AND NOT EXISTS (SELECT 1 FROM pt_documents d WHERE d.linked_kind = 'bill' AND d.linked_id = b.id) ORDER BY b.bill_date, b.id`, before, c.settings.receipt_cents)
  for (const b of bills) out.push({
    kind: 'missing-receipt', fingerprint: `receipt:bill:${b.id}`, subjectKind: 'bill', subjectId: b.id, period: b.bill_date.slice(0, 7), recordDate: b.bill_date, amount: -b.total_cents,
    title: `Receipt for ${b.vendor} bill ${b.reference}`,
    question: `Do you have the bill or receipt for ${b.vendor}'s ${b.reference} (${moneyText(b.total_cents)}, ${longDay(b.bill_date)})?`,
    why: `The bill is posted without its source document, ${daysBetween(b.bill_date, c.today)} days on; your accountant needs one for every cost.`,
    facts: { Date: longDay(b.bill_date), Vendor: b.vendor, Bill: b.reference, Amount: moneyText(b.total_cents) },
    choices: [{ id: 'no-receipt', label: 'There is no receipt', effect: 'Records your reason on the bill, so the close and your accountant see why.', action: { type: 'no-receipt' }, note: 'Why there is none' }],
  })
  // Spending from a bank or card with no receipt and no recorded reason, as the close's Receipts card lists it.
  const entries = await missingReceipts(c.db, '0000-01-01', before, c.settings.receipt_cents)
  for (const e of entries) {
    const cost = e.amount_cents, what = e.payee ? title(e.payee) : e.description ?? e.memo
    out.push({
      kind: 'missing-receipt', fingerprint: `receipt:journal:${e.id}`, subjectKind: 'journal', subjectId: e.id, period: e.entry_date.slice(0, 7), recordDate: e.entry_date, amount: -cost,
      title: `Receipt for ${moneyText(cost)} ${what} on ${shortDay(e.entry_date)}`,
      question: `Do you have the receipt for the ${moneyText(cost)} ${what} charge on ${longDay(e.entry_date)}?`,
      why: `It is filed as a business cost without a receipt, ${daysBetween(e.entry_date, c.today)} days on.`,
      facts: { Date: longDay(e.entry_date), ...(e.bank_name ? { Account: e.bank_name } : {}), ...(e.description ? { 'The bank says': e.description } : {}), Amount: moneyText(cost), Filed: e.memo },
      choices: [{ id: 'no-receipt', label: 'There is no receipt', effect: 'Records your reason on the entry (No receipt needed), so the close and your accountant see why.', action: { type: 'no-receipt' }, note: 'Why there is none' }],
    })
  }
  return out
}

const DUPLICATE_CHOICES: Choice[] = [
  { id: 'refund', label: 'Yes, I paid twice; I will get the money back', effect: 'Keeps your note with both payments; nothing in the books changes until the refund arrives.', action: { type: 'note' } },
  { id: 'both-right', label: 'No, both payments are right', effect: 'Pantry stops asking about these two; nothing changes.', action: { type: 'dismiss' } },
]

/** Case, spaces and punctuation do not make a reference another one. */
const referenceKey = (reference: string | null) => (reference ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const differ = (a: string | null, b: string | null) => !!referenceKey(a) && !!referenceKey(b) && referenceKey(a) !== referenceKey(b)

type PaidBill = { id: string; reference: string }
/** Two payments with references of their own, or for bills with numbers of their own, are two purchases. Two payments of one bill never are. */
function separatePayments(a: { reference: string | null; bills: PaidBill[] }, b: { reference: string | null; bills: PaidBill[] }) {
  if (a.bills.some(x => b.bills.some(y => x.id === y.id))) return false
  return differ(a.reference, b.reference)
    || a.bills.length > 0 && b.bills.length > 0 && a.bills.every(x => b.bills.every(y => differ(x.reference, y.reference)))
}

async function duplicates(c: Ctx): Promise<Issue[]> {
  const out: Issue[] = []
  const paidBills = (payment: string) => `(SELECT json_group_array(json_object('id', b.id, 'reference', b.reference)) FROM pt_allocations x JOIN pt_bills b ON b.id = x.target_id
    WHERE x.source_kind = 'payment' AND x.source_id = ${payment}.id AND x.target_kind = 'bill' AND x.voided_by IS NULL)`
  // The first of each pair is the earlier payment.
  const pairs = await all(c.db, `SELECT p.id AS first_id, p.payment_date AS first_date, p.reference AS first_ref, ${paidBills('p')} AS first_bills,
      n.id AS second_id, n.payment_date AS second_date, n.reference AS second_ref, ${paidBills('n')} AS second_bills, p.amount_cents, v.name AS vendor
    FROM pt_payments p JOIN pt_payments n ON n.contact_id = p.contact_id AND n.amount_cents = p.amount_cents AND n.direction = 'paid' AND n.reversal_id IS NULL
      AND (n.payment_date > p.payment_date OR n.payment_date = p.payment_date AND n.id > p.id)
    JOIN pt_contacts v ON v.id = p.contact_id
    WHERE p.direction = 'paid' AND p.reversal_id IS NULL AND julianday(n.payment_date) - julianday(p.payment_date) <= 10 ORDER BY p.id, n.id`)
  for (const p of pairs) {
    if (separatePayments({ reference: p.first_ref, bills: JSON.parse(p.first_bills) }, { reference: p.second_ref, bills: JSON.parse(p.second_bills) })) continue
    const first = p.first_date, second = p.second_date
    const named = (day: string, reference: string | null) => `${longDay(day)} (${reference ? `reference ${reference}` : 'no reference'})`
    out.push({
      kind: 'duplicate-payment', fingerprint: `duplicate:payment:${[p.first_id, p.second_id].sort().join(':')}`, subjectKind: 'payment', subjectId: p.second_id, period: second.slice(0, 7), recordDate: second, amount: -p.amount_cents,
      title: `${p.vendor} paid ${moneyText(p.amount_cents)} twice`,
      question: `Did you pay ${p.vendor} ${moneyText(p.amount_cents)} twice, on ${named(first, p.first_ref)} and ${named(second, p.second_ref)}?`,
      why: `Two payments of the same amount to the same vendor ${daysBetween(first, second) === 0 ? 'on the same day' : `${plural(daysBetween(first, second), 'day')} apart`} are usually one bill paid twice.`,
      facts: { Vendor: p.vendor, Amount: moneyText(p.amount_cents), 'First payment': `${longDay(first)}${p.first_ref ? ` · ${p.first_ref}` : ''}`, 'Second payment': `${longDay(second)}${p.second_ref ? ` · ${p.second_ref}` : ''}` },
      choices: DUPLICATE_CHOICES,
    })
  }
  // The bank charged the same payee the same amount twice within three days.
  const lines = await all(c.db, `SELECT l.*, b.name AS bank_name FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id WHERE l.removed_at IS NULL AND l.amount_cents < 0
    ORDER BY l.posted_date, l.id`)
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length && daysBetween(lines[i].posted_date, lines[j].posted_date) <= 3; j++) {
    const a = lines[i], b = lines[j], key = payeeKey(a)
    if (a.bank_account_id !== b.bank_account_id || a.amount_cents !== b.amount_cents || !key || payeeKey(b) !== key) continue
    out.push({
      kind: 'duplicate-payment', fingerprint: `duplicate:bank:${[a.id, b.id].sort().join(':')}`, subjectKind: 'bank-line', subjectId: b.id, period: b.posted_date.slice(0, 7), recordDate: b.posted_date, amount: b.amount_cents,
      title: `${title(key)} charged ${moneyText(-a.amount_cents)} twice`,
      question: `Did ${title(key)} charge you ${moneyText(-a.amount_cents)} twice, on ${longDay(a.posted_date)}${a.posted_date === b.posted_date ? '' : ` and ${longDay(b.posted_date)}`}?`,
      why: `${a.bank_name} shows two charges of the same amount from the same payee ${a.posted_date === b.posted_date ? 'on the same day' : `${plural(daysBetween(a.posted_date, b.posted_date), 'day')} apart`}.`,
      facts: { Account: a.bank_name, 'The bank says': `${a.description} · ${longDay(a.posted_date)}`, 'And again': `${b.description} · ${longDay(b.posted_date)}`, Amount: moneyText(-a.amount_cents) },
      choices: DUPLICATE_CHOICES,
    })
  }
  return out
}

/**
 * The latest statement's closing balance against the books: the books' balance
 * when the account opened plus every transaction the bank sent through that
 * day. Whatever is left over is money the bank has and the books cannot reach.
 */
async function balances(c: Ctx): Promise<Issue[]> {
  const out: Issue[] = []
  for (const bank of c.banks) {
    const st = await one(c.db, 'SELECT * FROM pt_statements WHERE bank_account_id = ? ORDER BY end_date DESC, imported_at DESC LIMIT 1', bank.id)
    if (!st || lockedOn(c, st.end_date)) continue
    const opening = Number((await one(c.db, `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND l.account_id = ? AND ${bankDay} <= ?`, bank.account_id, bank.opening_date))?.n ?? 0)
    const moved = Number((await one(c.db, `SELECT COALESCE(SUM(amount_cents), 0) AS n FROM pt_bank_lines WHERE bank_account_id = ? AND removed_at IS NULL
      AND NOT (excluded_at IS NOT NULL AND excluded_kind = 'duplicate') AND posted_date > ? AND posted_date <= ?`, bank.id, bank.opening_date, st.end_date))?.n ?? 0)
    const gap = st.closing_cents - (opening + moved)
    if (gap === 0) continue
    const books = Number((await one(c.db, `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS n FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND l.account_id = ? AND ${bankDay} <= ?`, bank.account_id, st.end_date))?.n ?? 0)
    out.push({
      kind: 'balance-mismatch', fingerprint: `balance:${bank.id}:${st.id}:${gap}`, subjectKind: 'statement', subjectId: st.id, period: st.end_date.slice(0, 7), recordDate: st.end_date, amount: gap,
      title: `${bank.name} is ${moneyText(Math.abs(gap))} ${gap > 0 ? 'over' : 'under'} the books`,
      question: `The ${bank.name} statement says ${moneyText(st.closing_cents)} on ${longDay(st.end_date)}, ${moneyText(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than the books can account for. Do you know why?`,
      why: `Your books opened ${bank.name} at ${moneyText(opening)} on ${longDay(bank.opening_date)}; with every transaction the bank sent since, that comes to ${moneyText(opening + moved)}, not ${moneyText(st.closing_cents)}.`,
      facts: { Account: bank.name, Statement: `${st.source_name} · ${longDay(st.start_date)} to ${longDay(st.end_date)}`, 'Statement balance': moneyText(st.closing_cents), 'Opening in the books': `${moneyText(opening)} on ${longDay(bank.opening_date)}`, 'Transactions since': moneyText(moved), 'Left over': moneyText(gap), 'Books today': moneyText(books) },
      choices: [
        { id: 'missing-lines', label: 'Some of the bank’s transactions are not in Pantry yet', effect: 'Keeps your note; import the missing statement and Pantry checks again.', action: { type: 'note' } },
        { id: 'opening', label: 'The opening balance in the books is wrong', effect: 'Keeps your note for your accountant, who corrects the opening entry.', action: { type: 'note' } },
      ],
    })
  }
  return out
}

/** Everything that doesn't add up today, oldest first. Records in a locked month are left alone. */
export async function findIssues(db: D1Database, settings: Settings, today: string): Promise<Issue[]> {
  const locked = await all(db, "SELECT * FROM pt_periods WHERE status = 'locked'")
  const lines = (await all(db, `${OPEN_LINES} ORDER BY l.posted_date, l.id`)).filter(l => !locked.some(p => l.posted_date >= p.start_date && l.posted_date <= p.end_date))
  const c: Ctx = {
    db, today, settings, locked, net: new NetIncome(db), books: await recordedEntries(db, lines),
    accounts: await all(db, 'SELECT * FROM pt_accounts ORDER BY code'),
    banks: await all(db, 'SELECT * FROM pt_bank_accounts ORDER BY name'),
  }
  const issues = [...await deposits(c, lines), ...await unfiled(c, lines), ...await receipts(c), ...await duplicates(c), ...await balances(c)]
  return issues.filter(i => !lockedOn(c, i.recordDate)).sort((a, b) => a.recordDate.localeCompare(b.recordDate) || a.fingerprint.localeCompare(b.fingerprint))
}
