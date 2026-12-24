// What the books do not cover: statement lines nobody entered, stretches no
// statement covers, a month of sales without one cost, and a cost that came
// every month until now. And what each money-out line most likely is, so a
// cost is proposed once and money already in the books is never taken for one.
// Nothing here writes.
import { addDays, monthBounds, type Data } from './core'
import { all } from './db'
import { possibleRepeats } from './bank-lines'
import { lineSuggestions } from './line-suggestions'
import { clearingLedgers } from './processor-payouts/accounts'
import { carriedByPayout } from './processor-payouts/carried'
import { payoutReader } from './processor-payouts/wording'
import { recordedEntries } from './questions/recorded'
import { ruleMatches, rules } from './rules'
import { requireEntity, savedZone } from './settings'
import { businessDay } from './time-zone'
import { notOwn, ownAccounts, ownTransfer } from './transfers'

export type Span = { from: string; to: string }
/** `held` waits for the owner's word. A `question` without it only lacks an account. */
export type MoneyOut = {
  line: Data; kind: 'cost' | 'question' | 'recorded' | 'transfer' | 'bill' | 'owner'; held: boolean; why: string
  accountId?: string; options?: string[]; evidence?: { journalLineId?: string; journalId?: string; billId?: string; bankAccountId?: string; bankLineId?: string; accountId?: string }
  /** What to do, where the usual step for the kind is not enough. */
  next?: string
}

const foreignBill = (currency: string) => `If it pays the bill, record it with pantry.bill.payment.record on the line’s date: amount is what this line took, foreignAmount how much of the bill it settled in ${currency}, and a fee inside the line goes in fee. Then match the two with pantry.match.record.`

const words = (s: unknown) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim()
// How a bank words any payment, the month it was for and what a company is called. None of it names the payee.
const GENERIC = new Set(('POS DEBIT CREDIT CARD CHECKCARD PURCHASE ACH ONLINE RECURRING VISA MASTERCARD THE WWW COM INC LLC LTD LIMITED GMBH CO CORP PLC PAYMENT PAYMENTS TO FROM FOR DIRECT DD SEPA BILL '
  + 'TRANSFER STANDING ORDER FPO BGC BP CONTACTLESS PAYPAL SQ TST WITHDRAWAL WIRE EFT PREAUTHORIZED AUTOPAY REF MONTHLY INVOICE INV '
  + 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER JAN FEB MAR APR JUN JUL AUG SEP SEPT OCT NOV DEC').split(' '))
/** The words that name a payee, in order. Dates and reference numbers change every month. */
const naming = (text: unknown) => words(text).split(' ').filter(w => w.length > 1 && !/\d/.test(w) && !GENERIC.has(w))
const wording = (l: Data) => naming(String(l.payee ?? '').trim() || l.description)
// One name on the statement, several kinds of cost behind it: only the whole wording says which.
const SEVERAL = new Set(['GOOGLE', 'AMAZON', 'AMZN', 'AMZ', 'APPLE', 'MICROSOFT', 'META', 'STRIPE'])
// A short or common first word starts many names, so the second has to agree too.
const COMMON = new Set('FIRST UNITED AMERICAN NATIONAL NORTH SOUTH WESTERN EASTERN CENTRAL GLOBAL GENERAL ROYAL GREEN BLUE SMART'.split(' '))
const samePayee = (a: string[], b: string[]) => a.length > 0 && a[0] === b[0]
  && (SEVERAL.has(a[0]) ? a.join(' ') === b.join(' ') : a[0].length > 4 && !COMMON.has(a[0]) || a[1] === b[1])

/** Accounts a bank or card company sends statements for. Money a processor holds has none. */
export const statementAccounts =(db: D1Database) => all(db, `SELECT b.id, b.name, b.number_last4, b.opening_date, b.account_id FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id
  WHERE a.active = 1 AND b.account_id NOT IN (${clearingLedgers}) AND NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_snapshot s WHERE s.ledger_account_id = b.account_id)
    AND NOT EXISTS (SELECT 1 FROM pt_stripe s WHERE s.bank_account_id = b.id) ORDER BY b.name, b.id`)

/** Lines the books do not hold, within the dates. `books` says which of them an entry already records. */
async function openLines(db: D1Database, { from, to }: Span, except: string[] = []) {
  // Look a little past both ends, so an entry near the edge is given to the line it belongs to.
  const near = await all(db, `SELECT l.* FROM pt_bank_lines l WHERE l.removed_at IS NULL AND l.excluded_at IS NULL AND l.posted_date BETWEEN ? AND ?
    AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1) ORDER BY l.posted_date, l.id`, addDays(from, -20), addDays(to, 20))
  const books = near.length ? await recordedEntries(db, near, except) : null
  return { near, lines: near.filter(l => l.posted_date >= from && l.posted_date <= to), books: (l: Data) => books!(l) }
}

/** The part of the period the books and the calendar have reached. */
async function reached(db: D1Database, { from, to }: Span) {
  const entity = await requireEntity(db), yesterday = addDays(businessDay(await savedZone(db)), -1)
  return { from: from < entity.books_start ? entity.books_start as string : from, to: to > yesterday ? yesterday : to, booksStart: entity.books_start as string }
}

/** Days of the period no statement and no bank feed covers, by account. */
async function uncovered(db: D1Database, accounts: Data[], { from, to }: Span) {
  const covered = await all(db, `SELECT bank_account_id, start_date AS start, end_date AS end FROM pt_statements
    UNION ALL SELECT f.bank_account_id, COALESCE(f.history_start, f.available_from, (SELECT MIN(l.posted_date) FROM pt_bank_lines l WHERE l.bank_account_id = f.bank_account_id AND l.source = 'feed'), substr(f.last_synced_at, 1, 10)), substr(f.last_synced_at, 1, 10)
      FROM pt_feed_accounts f WHERE f.bank_account_id IS NOT NULL AND f.last_synced_at IS NOT NULL ORDER BY 2`)
  return accounts.flatMap(a => {
    const spans: Span[] = [], mine = covered.filter(c => c.bank_account_id === a.id)
    let next = a.opening_date >= from ? addDays(a.opening_date, 1) : from
    for (const c of mine) {
      if (c.start > to) break
      if (c.start > next) spans.push({ from: next, to: addDays(c.start, -1) })
      if (c.end >= next) next = addDays(c.end, 1)
    }
    if (next <= to) spans.push({ from: next, to })
    return spans.map(s => ({ account: a, ...s, lastStatement: mine.filter(c => c.end < s.from).map(c => c.end as string).sort().at(-1) ?? null }))
  })
}

/** What the statements say about money in: lines the books do not hold, and the days up to today that some bank account has no statement for.
 *  Whose money a line is stays open. A card is left out, because money arriving there pays it off. */
export async function moneyInEvidence(db: D1Database, { from, to }: Span) {
  const banks = new Set((await all(db, "SELECT b.id FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id WHERE a.type = 'asset'")).map(b => b.id))
  const accounts = (await statementAccounts(db)).filter(a => banks.has(a.id)), own = new Set(accounts.map(a => a.id))
  const { booksStart } = await reached(db, { from, to }), today = businessDay(await savedZone(db)), seen = { from: from < booksStart ? booksStart : from, to: to > today ? today : to }
  const { lines, books } = await openLines(db, { from, to }), missing = lines.filter(l => own.has(l.bank_account_id) && l.amount_cents > 0 && !books(l).own)
  const gaps = seen.from > seen.to ? [] : await uncovered(db, accounts, seen)
  return { accounts: accounts.length, notInBooks: { count: missing.length, amount: missing.reduce((n, l) => n + l.amount_cents, 0) },
    noStatement: [...new Map(gaps.map(g => [g.from + g.to, { from: g.from, to: g.to }])).values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)) }
}

type Cost = { date: string; cents: number; account: string; code: string; name: string; payee: string[] }
/** An exchange difference on a settlement is no cost that was paid and no sale: no statement ever shows it. */
export const exchanged = (line: string) => `(${line}.memo LIKE 'Exchange gain · %' OR ${line}.memo LIKE 'Exchange loss · %')`
/** Every cost posted in the dates with the name it goes by: its supplier, the bank's wording or the memo. */
async function costs(db: D1Database, { from, to }: Span, except: string[] = []): Promise<Cost[]> {
  const rows = await all(db, `SELECT e.entry_date AS date, a.id AS account, a.code, a.name, SUM(j.debit_cents - j.credit_cents) AS cents,
      COALESCE((SELECT v.name FROM pt_bills b JOIN pt_contacts v ON v.id = b.vendor_id WHERE b.journal_id = e.id), MAX(c.name),
        (SELECT COALESCE(NULLIF(l.payee, ''), l.description) FROM pt_journal_lines x JOIN pt_match_postings mp ON mp.journal_line_id = x.id AND mp.active = 1
          JOIN pt_match_bank_lines mb ON mb.match_id = mp.match_id AND mb.active = 1 JOIN pt_bank_lines l ON l.id = mb.bank_line_id WHERE x.entry_id = e.id LIMIT 1), e.memo) AS payee
    FROM pt_journal_entries e JOIN pt_journal_lines j ON j.entry_id = e.id JOIN pt_accounts a ON a.id = j.account_id AND a.type = 'expense' LEFT JOIN pt_contacts c ON c.id = j.contact_id
    WHERE e.status = 'posted' AND e.reversed_by_id IS NULL AND e.reverses_id IS NULL AND e.source_kind <> 'opening' AND e.entry_date BETWEEN ? AND ? AND NOT ${exchanged('j')} AND e.id NOT IN (SELECT value FROM json_each(?))
    GROUP BY e.id, a.id HAVING cents > 0 ORDER BY e.entry_date, e.number`, from, to, JSON.stringify(except))
  return rows.map(r => ({ ...r, payee: naming(r.payee) }) as Cost)
}

const monthsOf = ({ from, to }: Span) => {
  const out: string[] = []
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDays(monthBounds(m).end, 1).slice(0, 7)) out.push(m)
  return out
}
const dayOf = (day: string) => Number(day.slice(8))

/** Costs seen in each of the three months before (two when the books are younger) and not in the month itself. */
function stopped(all: Cost[], months: string[], reach: Span & { booksStart: string }, waiting: string[][]) {
  const found: (Cost & { period: string; months: number })[] = []
  for (const period of months) {
    const { start, end } = monthBounds(period), before: string[] = []
    for (let m = addDays(start, -1).slice(0, 7); before.length < 3 && monthBounds(m).start >= reach.booksStart; m = addDays(monthBounds(m).start, -1).slice(0, 7)) before.push(m)
    if (before.length < 2) continue
    const now = all.filter(c => c.date.slice(0, 7) === period), earlier = all.filter(c => before.includes(c.date.slice(0, 7)))
    const every = (own: Cost[]) => new Set(own.map(c => c.date.slice(0, 7))).size === before.length
    // Paid late in the month, it can post in the first days of the next. It is not late before its usual day.
    const due = (own: Cost[]) => {
      const usual = Math.max(...own.map(c => dayOf(c.date)))
      return (reach.to >= end || dayOf(reach.to) >= usual + 5) && !(usual > 25 && all.some(c => c.date > end && c.date <= addDays(end, 5) && samePayee(c.payee, own[0].payee)))
    }
    const named = new Map<string, Cost[]>()
    for (const c of earlier) if (c.payee.length) {
      const key = [...named.keys()].find(k => samePayee(named.get(k)![0].payee, c.payee)) ?? c.payee.join(' ')
      named.set(key, [...(named.get(key) ?? []), c])
    }
    const known = [...named.values()]
    const gone = known.filter(own => every(own) && due(own) && !now.some(c => samePayee(c.payee, own[0].payee))
      // Typed under another name this month: a new name on the same account for about the same money.
      && !now.some(c => c.account === own.at(-1)!.account && Math.abs(c.cents - own.at(-1)!.cents) * 5 <= own.at(-1)!.cents && !known.some(k => samePayee(k[0].payee, c.payee))))
    for (const own of gone) if (!waiting.some(w => samePayee(w, own[0].payee))) found.push({ ...own.at(-1)!, period, months: before.length })
    // Nobody named the same payee each month, but the account had a cost in all of them.
    for (const account of new Set(earlier.map(c => c.account))) {
      const own = earlier.filter(c => c.account === account)
      if (every(own) && due(own) && !now.some(c => c.account === account) && !gone.some(g => g.at(-1)!.account === account)
        && !own.some(c => waiting.some(w => samePayee(w, c.payee)))) found.push({ ...own.at(-1)!, payee: [], period, months: before.length })
    }
  }
  return found
}

/** What a profit for these dates leaves out, or null when nothing is known to be missing. */
export async function notCovered(db: D1Database, span: Span) {
  const reach = await reached(db, span)
  if (reach.from > reach.to) return null
  const accounts = await statementAccounts(db), gaps = await uncovered(db, accounts, reach)
  const { lines, books } = await openLines(db, { from: reach.from, to: span.to }), missing = lines.filter(l => !books(l).own)
  const sum = (rows: Data[]) => ({ count: rows.length, amount: rows.reduce((n, l) => n + Math.abs(l.amount_cents), 0) })
  const out = missing.filter(l => l.amount_cents < 0), into = missing.filter(l => l.amount_cents > 0)
  const months = monthsOf(reach), known = await costs(db, { from: addDays(monthBounds(months[0]).start, -100), to: addDays(reach.to, 5) })
  const sales = (await all(db, `SELECT substr(e.entry_date, 1, 7) AS month, SUM(j.credit_cents - j.debit_cents) AS cents FROM pt_journal_entries e JOIN pt_journal_lines j ON j.entry_id = e.id
    JOIN pt_accounts a ON a.id = j.account_id AND a.type = 'income' WHERE e.status = 'posted' AND e.entry_date BETWEEN ? AND ? AND NOT ${exchanged('j')} GROUP BY month HAVING cents > 0 ORDER BY month`, reach.from, reach.to))
    .map(r => r.month as string)
  // A month whose statements are all in and all entered had no cost to record.
  const whole = (month: string) => accounts.length > 0 && !out.some(l => l.posted_date.slice(0, 7) === month) && !gaps.some(g => g.from.slice(0, 7) <= month && g.to.slice(0, 7) >= month)
  const withoutCosts = sales.filter(m => !known.some(c => c.date.slice(0, 7) === m) && !whole(m))
  const gone = stopped(known, months, reach, out.map(wording)), noAccount = !accounts.length && sales.length > 0
  if (!missing.length && !gaps.length && !withoutCosts.length && !gone.length && !noAccount) return null
  return { out: sum(out), into: sum(into), gaps, withoutCosts, gone, noAccount }
}

/** Entered money out that no statement line shows yet. One of them can stand for several lines. */
async function enteredOnly(db: D1Database, accounts: Data[], near: Data[], books: (l: Data) => { own: { id: string } | null }, { from, to }: Span) {
  const taken = new Set(near.map(l => books(l).own?.id).filter(Boolean))
  return (await all(db, `SELECT l.id, e.id AS journal, e.entry_date AS date, l.credit_cents - l.debit_cents AS amount FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_bank_accounts b ON b.account_id = l.account_id
    WHERE b.id IN (SELECT value FROM json_each(?)) AND l.credit_cents > l.debit_cents AND e.status = 'posted' AND e.reversed_by_id IS NULL AND e.reverses_id IS NULL AND e.source_kind <> 'opening' AND e.entry_date BETWEEN ? AND ?
      AND EXISTS (SELECT 1 FROM pt_statements s WHERE s.bank_account_id = b.id AND e.entry_date BETWEEN s.start_date AND s.end_date)
      AND NOT EXISTS (SELECT 1 FROM pt_match_postings m WHERE m.journal_line_id = l.id AND m.active = 1) AND e.id NOT IN (${carriedByPayout}) ORDER BY e.entry_date, e.number`, JSON.stringify(accounts.map(a => a.id)), from, to)).filter(p => !taken.has(p.id))
}

const OWNER = /\b(OWNERS?|DRAWS?|DRAWINGS?|DISTRIBUTION|DIVIDENDS?|DIRECTORS? LOAN|SHAREHOLDER)\b/
const CARD = /\b(CREDIT CARD|CARDMEMBER|CARD SERVICES?|AMEX|AMERICAN EXPRESS|MASTERCARD|VISA|BARCLAYCARD)\b.*\b(PAYMENT|AUTOPAY|PMT|EPAY)\b|\bAUTOPAY PAYMENT\b/
const SETTLES = /\b(AUTO ?PAY|E ?PAY|PAYMENT|PYMT|PMT)\b/
const LIABILITY =/\b(IRS|HMRC|USATAXPYMT|TAX|VAT|GST|PAYROLL|WAGES|SALARY|LOAN|MORTGAGE)\b/
const CASH = /\b(ATM|CASH WITHDRAWAL|CHECK(?! CARD)|CHEQUE)\b/

/** Every money-out line of the period the books lack, with what it most likely is and why. `except` names entries to read them without. */
export async function moneyOut(db: D1Database, span: Span, except: string[] = []) {
  const accounts = await statementAccounts(db), found = await openLines(db, span, except), lines = found.lines.filter(l => l.amount_cents < 0)
  const entered = await enteredOnly(db, accounts, found.near, found.books, span)
  if (!lines.length) return { items: [] as MoneyOut[], moneyIn: found.lines.filter(l => l.amount_cents > 0 && !found.books(l).own), entered, accounts: [] as Data[] }
  const ids = JSON.stringify(lines.map(l => l.id))
  const [banks, chart, locked, active, suggested, bills, history, typed, lookalikes, halves] = await Promise.all([
    all(db, 'SELECT * FROM pt_bank_accounts'),
    all(db, 'SELECT id, code, name, type, subtype, active FROM pt_accounts ORDER BY code'),
    all(db, 'SELECT start_date, end_date FROM pt_locked_days'),
    rules(db), lineSuggestions(db, lines),
    // Bills with money still open, and bills that wait for the owner's yes.
    all(db, `SELECT * FROM (SELECT b.id, b.status, b.bill_date, v.name AS vendor, d.currency, d.foreign_cents, b.total_cents -COALESCE((SELECT SUM(x.amount_cents) FROM pt_allocations x LEFT JOIN pt_payments p ON x.source_kind = 'payment' AND p.id = x.source_id
        WHERE x.target_kind = 'bill' AND x.target_id = b.id AND x.voided_by IS NULL AND (x.source_kind = 'credit' OR p.reversal_id IS NULL)), 0) AS open
      FROM pt_bills b JOIN pt_contacts v ON v.id = b.vendor_id LEFT JOIN pt_currency_documents d ON d.kind = 'bill' AND d.target_id = b.id
      WHERE b.status IN ('posted', 'draft') OR b.opening = 1 AND b.status <> 'void') WHERE open > 0 ORDER BY bill_date DESC, id`),
    // How earlier lines were entered, whoever entered them.
    all(db, `SELECT l.payee, l.description, l.posted_date AS date, e.id AS entry, e.source_kind, a.id AS account, a.type, a.subtype FROM pt_match_bank_lines mb JOIN pt_bank_lines l ON l.id = mb.bank_line_id
      JOIN pt_match_postings mp ON mp.match_id = mb.match_id AND mp.active = 1 JOIN pt_journal_lines bank ON bank.id = mp.journal_line_id JOIN pt_journal_entries e ON e.id = bank.entry_id
      JOIN pt_journal_lines j ON j.entry_id = e.id AND j.id <> bank.id AND j.debit_cents > 0 JOIN pt_accounts a ON a.id = j.account_id
      WHERE mb.active = 1 AND l.amount_cents < 0 AND e.status = 'posted' AND e.reversed_by_id IS NULL ORDER BY l.posted_date DESC, e.number DESC LIMIT 3000`),
    costs(db, { from: addDays(span.from, -400), to: span.to }, except),
    // An entered cost or payment of exactly this amount, further off than a bank delay or from another account.
    all(db, `SELECT x.id AS line, e.id AS journal, e.entry_date AS date, bank.id AS bank_posting FROM pt_bank_lines x JOIN pt_journal_lines c ON c.credit_cents = -x.amount_cents AND c.debit_cents = 0
      JOIN pt_accounts ca ON ca.id = c.account_id AND ca.type <> 'income' AND ca.subtype <> 'receivable' JOIN pt_journal_entries e ON e.id = c.entry_id LEFT JOIN pt_journal_lines bank ON bank.id = c.id AND ca.subtype = 'bank'
      WHERE x.id IN (SELECT value FROM json_each(?)) AND e.status = 'posted' AND e.reversed_by_id IS NULL AND e.reverses_id IS NULL AND e.source_kind NOT IN ('opening', 'bill')
        AND e.entry_date BETWEEN date(x.posted_date, '-20 days') AND date(x.posted_date, '+20 days')
        AND EXISTS (SELECT 1 FROM pt_journal_lines d JOIN pt_accounts da ON da.id = d.account_id WHERE d.entry_id = e.id AND d.debit_cents > 0 AND (da.type = 'expense' OR da.subtype = 'payable'))
        AND NOT EXISTS (SELECT 1 FROM pt_journal_lines y JOIN pt_match_postings m ON m.journal_line_id = y.id AND m.active = 1 WHERE y.entry_id = e.id)
      ORDER BY abs(julianday(e.entry_date) - julianday(x.posted_date)), e.number`, ids),
    all(db, "SELECT h.bank_line_id, h.expected_bank_account_id AS other FROM pt_transfer_halves h WHERE h.status IN ('pending', 'exception') AND h.bank_line_id IN (SELECT value FROM json_each(?))", ids),
  ])
  // Bills in another currency already paid, that no statement line shows: the bank's own figure can differ from the one recorded.
  const paidAbroad = await all(db, `SELECT DISTINCT e.id AS journal, e.entry_date AS date, j.id AS posting, j.credit_cents AS cents, b.account_id, v.name AS vendor, d.currency
    FROM pt_payments p JOIN pt_journal_entries e ON e.id = p.journal_id JOIN pt_bank_accounts b ON b.id = p.bank_account_id JOIN pt_journal_lines j ON j.entry_id = e.id AND j.account_id = b.account_id AND j.credit_cents > 0
    JOIN pt_allocations a ON a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'bill' JOIN pt_currency_documents d ON d.kind = 'bill' AND d.target_id = a.target_id JOIN pt_contacts v ON v.id = p.contact_id
    WHERE p.direction = 'paid' AND p.reversal_id IS NULL AND e.entry_date BETWEEN ? AND ? AND NOT EXISTS (SELECT 1 FROM pt_match_postings m WHERE m.journal_line_id = j.id AND m.active = 1) ORDER BY e.entry_date, e.number`, addDays(span.from, -10), addDays(span.to, 10))
  const known = await ownAccounts(db), payout = await payoutReader(db, known), repeats = await possibleRepeats(db)
  const byId = new Map(chart.map(a => [a.id, a])), expense =(id?: string | null) => { const a = byId.get(id ?? ''); return a?.active && a.type === 'expense' ? a : undefined }
  const label = (a: Data) => `${a.code} ${a.name}`
  const assigned = new Set(found.near.map(l => found.books(l).own?.id).filter(Boolean))
  const equity = chart.filter(a => a.active && a.type === 'equity' && a.subtype === 'other'), drawings = equity.find(a => /draw|distribution/i.test(a.name)) ?? equity.find(a => /owner/i.test(a.name)) ?? equity[0]

  const classify = (line: Data): Omit<MoneyOut, 'line'> => {
    const text = words(`${line.payee ?? ''} ${line.description}`), name = wording(line), abs = -line.amount_cents
    if (locked.some(p => line.posted_date >= p.start_date && line.posted_date <= p.end_date)) return { kind: 'question', held: true, why: 'This month is locked. Ask the accountant how to record it in an open month.' }
    const repeated = repeats.find(r => r.id === line.id)
    if (repeated) return { kind: 'question', held: true, why: `An earlier statement file has a line of this day and amount in other words: ${repeated.candidates.map((l: Data) => l.description).join('; ')}. Is it the same payment?`, evidence: { bankLineId: repeated.candidates[0]?.id },
      next: 'Ask the owner. If it is the same, a person answers Same transaction under Bank and card feeds. Book it only when the owner says it is a separate payment.' }
    const own = found.books(line).own
    if (own) return { kind: 'recorded', held: true, why: `The books already hold it, dated ${own.date}. Only the match is missing.`, evidence: { journalLineId: own.id } }

    // Money between the company's own accounts, which one of the two sides names.
    const half = halves.find(h => h.bank_line_id === line.id), own_ = ownTransfer(line, known), theirs = notOwn(line, known)
    const mirror = found.near.find(o => o.bank_account_id !== line.bank_account_id && o.amount_cents === abs && o.posted_date >= addDays(line.posted_date, -5) && o.posted_date <= addDays(line.posted_date, 5))
    // The company's own card, paid from its bank account: the card is named, or its statement shows the same money arriving.
    const card = (b: Data) => b.id !== line.bank_account_id && byId.get(b.account_id)?.type === 'liability'
    const paidCard = SETTLES.test(text) ? banks.find(b => card(b) && naming(b.name).length > 0 && (' ' + text + ' ').includes(' ' + words(b.name) + ' ')) ?? banks.find(b => card(b) && b.id === mirror?.bank_account_id) : undefined
    const other = half?.other ?? own_?.other?.id ?? (theirs ? null : mirror && (own_ || ownTransfer(mirror, known)) ? mirror.bank_account_id : paidCard?.id ?? null)
    if (other) return { kind: 'transfer', held: true, why: `Money moved to ${banks.find(b => b.id === other)!.name}, one of the company’s own accounts. A card settlement is one too: its costs are the purchases on the card.`, evidence: { bankAccountId: other, ...(mirror?.bank_account_id === other ? { bankLineId: mirror!.id } : {}) } }

    const takenBack = payout(line)
    if (takenBack) return { kind: 'question', held: true, ...takenBack }

    const named = (vendor: string) => { const v = naming(vendor); return v.length > 0 && (v[0] === name[0] || (' ' + text + ' ').includes(' ' + words(vendor) + ' ')) }
    // Close in time and amount, or in time under the supplier's name.
    const paid = paidAbroad.find(p => !assigned.has(p.posting) && p.date >= addDays(line.posted_date, -10) && p.date <= addDays(line.posted_date, 10) && (Math.abs(p.cents - abs) * 10 <= p.cents || named(p.vendor) && Math.abs(p.cents - abs) * 4 <= p.cents))
    if (paid) return { kind: 'question', held: true, why: `A bill in ${paid.currency} was recorded as paid on ${paid.date} for ${(paid.cents / 100).toFixed(2)}, and no statement line shows that. Banks convert at their own rate and add fees. Is this that payment?`, evidence: { journalId: paid.journal },
      next: 'If it is, take the recorded payment back with pantry.payable.reverse and record it again with pantry.bill.payment.record: amount is what this line took, with a fee inside it in fee. Then match the two with pantry.match.record. Book this line as a cost only when the owner says it is separate money.' }
    // The bank takes a bill in another currency at its own rate, often with a fee, so an open one is near the line, not equal to it.
    const quoted = (b: Data) => b.currency && (' ' + text + ' ').includes(' ' + words(`${b.currency} ${(b.foreign_cents / 100).toFixed(2)}`) + ' ')
    const near = (b: Data) => b.currency && b.bill_date <= addDays(line.posted_date, 5) && (Math.abs(b.open - abs) * 10 <= b.open || quoted(b))
    // Of one supplier's bills, the one the line quotes or comes close to, not merely the newest.
    const bill = bills.find(b => named(b.vendor) && b.open === abs) ?? bills.find(b => named(b.vendor) && quoted(b)) ?? bills.find(b => named(b.vendor) && near(b)) ?? bills.find(b => named(b.vendor)) ?? bills.find(b => b.open === abs && b.bill_date <= addDays(line.posted_date, 5)) ?? bills.find(near)
    if (bill?.currency && bill.status !== 'draft') return { kind: named(bill.vendor) ? 'bill' : 'question', held: true, why: `${named(bill.vendor) ? 'This supplier has an open bill' : 'An open bill of another name is close to this amount'} in ${bill.currency}, which the bank takes at its own rate. The bill is already the cost.`, evidence: { billId: bill.id }, next: foreignBill(bill.currency) }
    if (bill?.status === 'draft') return { kind: 'question', held: true, why: 'A bill that looks like this payment waits for the owner’s approval. Booking it here would count the cost twice.', evidence: { billId: bill.id } }
    if (bill && named(bill.vendor) && bill.open === abs) return { kind: 'bill', held: true, why: 'It pays an open bill of this supplier for exactly this amount. The bill is already the cost.', evidence: { billId: bill.id } }
    if (bill) return { kind: 'question', held: true, why: named(bill.vendor) ? 'This supplier has an open bill for another amount. Is this a part payment of it, or a separate cost?' : 'An open bill has exactly this amount, under another name. Does this pay it?', evidence: { billId: bill.id } }
    const paidBill = suggested[line.id]?.billId
    if (paidBill) return { kind: 'question', held: true, why: 'A document for this payment is attached to a bill. Does this pay it?', evidence: { billId: paidBill } }

    const twin = lookalikes.find(x => x.line === line.id && !except.includes(x.journal) && !assigned.has(x.bank_posting))
    if (twin) return { kind: 'question', held: true, why: `An entry dated ${twin.date} records the same amount and no statement line shows it yet. Is it this money?`, evidence: { journalId: twin.journal } }

    // A payment that cleared a line of the opening entry shows that the payee is known, not where its money goes.
    const seen = history.filter(h => samePayee(wording(h), name)), held = !seen.length, booked = seen.filter(h => h.source_kind !== 'opening')
    // One bank name can stand before a loan and a card. The payments worded just like this one come first.
    const worded = booked.filter(h => wording(h).join(' ') === name.join(' ')), prior = worded.length ? worded : booked, last = prior.filter(h => h.entry === prior[0]?.entry)
    if (OWNER.test(text) || last.length === 1 && last[0].type === 'equity') return { kind: 'owner', held: true, why: 'It looks like the owner taking money out, which is no cost.', evidence: { ...(drawings ? { accountId: last[0]?.type === 'equity' ? last[0].account : drawings.id } : {}) } }
    if (last.length === 1 && last[0].subtype === 'bank') return { kind: 'question', held: true, why: `The last payment with this wording moved money to ${label(byId.get(last[0].account)!)}. Is this the same?`, evidence: { accountId: last[0].account } }
    if (last.length === 1 && last[0].type !== 'expense' && last[0].subtype !== 'payable') return { kind: 'question', held: true, why: `The last payment to this payee went to ${label(byId.get(last[0].account)!)}, which is no cost.`, evidence: { accountId: last[0].account } }

    // Clear: the owner's rule, how it was entered before, the supplier's own account, a typed entry, or the wording itself.
    const rule = active.find(r => ruleMatches(r, line))
    if (rule) return rule.splits.length === 1 && expense(rule.splits[0].accountId) && !rule.tax_code_id ? { kind: 'cost', held: false, accountId: rule.splits[0].accountId, why: 'The company’s own bank rule files it there.' }
      : { kind: 'question', held: true, why: 'A bank rule of the company splits this payment or files it with tax. A person applies the rule under Bank rules.' }
    const recent = [...new Set(prior.filter(h => prior.slice(0, 3).some(p => p.entry === h.entry)).map(h => h.account))]
    if (prior.length && recent.length === 1 && expense(recent[0])) return { kind: 'cost', held: false, accountId: recent[0], why: `The same payee was recorded there before, last on ${prior[0].date}.` }
    if (prior.length && recent.every(id => byId.get(id)?.subtype === 'payable')) return { kind: 'question', held: false, why: 'Earlier payments to this payee settled bills, and no bill is open. Enter the missing bill first with pantry.bill.record, or choose an account if there is none.' }
    const advice = suggested[line.id]
    if (!prior.length && advice && advice.source !== 'history' && expense(advice.accountId)) return { kind: 'cost', held: false, accountId: advice.accountId, why: advice.source === 'vendor' ? 'It is the account saved for this supplier.' : 'A receipt for this payment was read as that account.' }
    const memos = typed.filter(c => samePayee(c.payee, name)), where = [...new Set(memos.map(c => c.account))]
    if (!prior.length && where.length === 1 && expense(where[0])) return { kind: 'cost', held: false, accountId: where[0], why: `An entry of ${memos.at(-1)!.date} with this name went there.` }
    const options = [...new Set([...recent, ...where])].filter(expense)
    if (options.length) return { kind: 'question', held: false, why: 'Earlier payments to this payee went to more than one account. Which is this?', options }

    if (own_ || CARD.test(text)) return { kind: 'question', held, why: 'The wording looks like money moved between own accounts, or a card being paid off. A card’s costs are its purchases, so load its statement instead.' }
    if (LIABILITY.test(text)) return { kind: 'question', held, why: 'It may pay a tax, wages or a loan the books already owe. Ask the owner what it settled.' }
    if (CASH.test(text)) return { kind: 'question', held, why: 'The bank does not say who got this money. Ask the owner.' }
    const says = new Set(naming(line.description).map(w => w.replace(/S$/, ''))), plain = /\b(FEE|FEES|CHARGE|CHARGES)\b/.test(text)
    const telling = (a: Data) => naming(a.name).filter(w => !['BANK', 'SERVICE', 'SERVICES', 'SOFTWARE', 'OFFICE', 'GENERAL', 'OTHER', 'BUSINESS', 'COMPANY', 'SUPPLIES', 'AND', 'PROFESSIONAL'].includes(w)).map(w => w.replace(/S$/, ''))
    const namedAccounts = chart.filter(a => expense(a.id) && (telling(a).some(w => w.length > 3 && says.has(w)) || plain && /\bbank\b.*\b(fee|charge)/i.test(a.name)))
    if (namedAccounts.length === 1) return { kind: 'cost', held: false, accountId: namedAccounts[0].id, why: 'The bank’s wording names this kind of cost.' }
    return { kind: 'question', held: false, why: 'The books have not seen this payee before. Choose the account when the wording makes it clear, otherwise ask the owner.' }
  }
  return { items: lines.map(line => ({ line, ...classify(line) })), moneyIn: found.lines.filter(l => l.amount_cents > 0 && !found.books(l).own), entered, accounts: chart.filter(a => expense(a.id)) }
}
