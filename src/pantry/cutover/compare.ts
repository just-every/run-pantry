// What Pantry would have done with a month the old books already hold. The bank
// lines of the general ledger that came in with the move go through the rules
// live lines meet, and the outcome stands beside what the old books recorded.
// Reads only: nothing is filed, matched, sent or saved.
import { judge } from '../automatch'
import type { Context } from '../context'
import { addDays, date, longDay, moneyText, monthBounds, monthName, now, period, requireThat, type Data } from '../core'
import { all, one } from '../db'
import { dimensionRefusal, dimensionsView } from '../dimensions'
import { ageing } from '../reports'
import { ruleMatches, ruleParts, rules, splitHold, type Rule } from '../rules'
import { ownAccounts, ownTransfers, pairTransfers } from '../transfers'
import { live } from './commands'
import { waitsForStatement } from './opening-bank'
import { idsFor } from './source'

type Better = 'old' | 'new' | 'same' | null
type Measure = { label: string; old: string | null; new: string | null; better: Better }
/** An amount on an account, debits positive. */
type Part = { accountId: string; amount: number }
type Outcome = { how: 'transfer' | 'invoice' | 'rule' | 'waits'; why: string; parts: Part[]; rule?: Rule }
type Case = Data & { line: Data; chosen: Part[] | null; outcome: Outcome; risk?: Rule; verdict: 'same' | 'different' | 'unknown' | 'waits'; difference: number; better: Better }

const SCHEMA = 'rer-switch-preview/1'
const PREFIX: Record<string, string> = { 'quickbooks-online': 'qbo', xero: 'xero', spreadsheet: 'sheet' }
const NAMES: Record<string, string> = { 'quickbooks-online': 'QuickBooks Online', xero: 'Xero', spreadsheet: 'the spreadsheets' }
const PERSONAL = /\b(loans?|due|advances?|draws?|drawings?|owners?|members?|partners?|shareholders?|directors?|employees?|officers?)\b/i
const sum = (rows: number[]) => rows.reduce((n, x) => n + x, 0)
const plural = (n: number, one_: string, many = one_ + 's') => `${n} ${n === 1 ? one_ : many}`
const on = (parts: Part[] | null, accept: (id: string) => boolean) => sum((parts ?? []).filter(p => accept(p.accountId)).map(p => p.amount))
const net = (parts: Part[]) => { const m = new Map<string, number>(); for (const p of parts) m.set(p.accountId, (m.get(p.accountId) ?? 0) + p.amount); return m }

/** The days to compare: as asked, else the last whole month the old books hold. */
function chosenDays(b: Data, last: string) {
  const whole = monthBounds(period(last)).end === last ? period(last) : period(addDays(last.slice(0, 7) + '-01', -1))
  const from = b.from ? date(b.from, 'From') : b.to ? date(b.to, 'To').slice(0, 7) + '-01' : whole + '-01'
  const to = b.to ? date(b.to, 'To') : monthBounds(period(from)).end
  requireThat(from <= to, 'From is on or before To')
  return { from, to }
}
const spoken = (from: string, to: string) => {
  const m = monthBounds(period(from))
  return m.start === from && m.end === to ? `In ${monthName(period(from))}` : `From ${longDay(from)} to ${longDay(to)}`
}

export async function compareMoveIn(c: Pick<Context, 'db' | 'env'>, b: Data = {}): Promise<{ answer: Data; rows: Data[] }> {
  const { db } = c, page = `${c.env.AUTH_ORIGIN}/app/move-in`, ran_at = now()
  const cut = await one(db, 'SELECT * FROM pt_cutovers ORDER BY cutover_date DESC, id LIMIT 1')
  const last = cut?.cutover_date ?? addDays(ran_at.slice(0, 7) + '-01', -1)
  const asked = chosenDays(b, last)
  const plain = (headline: string, not_compared: string[], measures: Measure[] = []) => ({ rows: [], answer: {
    schema: SCHEMA, basis: 'replay', period: asked, ran_at, cases: 0, headline, measures, examples: [], not_compared, url: page } })

  const working = await one(db, `SELECT 1 FROM ik_jobs WHERE destination = 'books' AND state IN (${live.filter(s => s !== 'completed').map(s => `'${s}'`).join(', ')})`)
  if (working) return plain('Nothing can be compared yet, because the old books are only partly in Pantry.', ['The import is not finished. Continue it until it is completed, then compare.'])
  if (!cut) return plain('Nothing can be compared yet, because Pantry holds none of the old books.', [
    'What Pantry would have done is unknown until the old records are here. Export the reports from QuickBooks Online or Xero, with the General Ledger for the months to compare, then preview and stage the move. Staging posts nothing and can be undone.'])
  const source = NAMES[cut.source] ?? 'the old books'
  const history = (await one(db, 'SELECT COUNT(*) AS n, MIN(txn_date) AS first FROM pt_history_lines WHERE cutover_id = ?', cut.id))!
  if (asked.from > cut.cutover_date) return plain(`Nothing can be compared for these days, because the old books end on ${longDay(cut.cutover_date)}.`, [
    `Days after ${longDay(cut.cutover_date)} are not in the files from ${source}. Choose days on or before it.`])
  const days = { from: asked.from, to: asked.to > cut.cutover_date ? cut.cutover_date as string : asked.to }, when = spoken(days.from, days.to), atEnd = days.to === cut.cutover_date
  if (history.n && days.to < history.first) return plain(`Nothing can be compared for these days, because the history that came in starts on ${longDay(history.first)}.`, [
    `Earlier days are not in the files from ${source}. They are unknown, not empty.`])

  const [accounts, banks, contacts, opening, dated, totals, later] = await Promise.all([
    all(db, 'SELECT id, code, name, type, subtype, active FROM pt_accounts'),
    all(db, 'SELECT b.* FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id WHERE a.active = 1'),
    all(db, 'SELECT name FROM pt_contacts'),
    all(db, 'SELECT account_id, SUM(debit_cents - credit_cents) AS net FROM pt_journal_lines WHERE entry_id = ? GROUP BY account_id', cut.opening_entry_id),
    all(db, 'SELECT * FROM pt_history_lines WHERE cutover_id = ? AND txn_date BETWEEN ? AND ? ORDER BY txn_date, source_row', cut.id, days.from, days.to),
    all(db, 'SELECT account, SUM(amount_cents) AS n FROM pt_history_lines WHERE cutover_id = ? GROUP BY account', cut.id),
    all(db, 'SELECT account, SUM(amount_cents) AS n FROM pt_history_lines WHERE cutover_id = ? AND txn_date > ? GROUP BY account', cut.id, days.to),
  ])

  // A card may come in as its balance alone. Without statement details it has no lines to replay, so here it is a debt like any other.
  const bare = new Set(accounts.filter(a => a.subtype === 'bank' && a.type === 'liability' && !banks.some(b => b.account_id === a.id)))
  for (const a of bare) a.subtype = 'other'

  // The ledger names an account by its full name, its number and name, or only the last part of a sub-account's name.
  const byId = new Map(accounts.map(a => [a.id, a])), ids = idsFor(PREFIX[cut.source] ?? 'sheet'), leaves = new Map<string, Data | null>(), numbered = new Map<string, Data>()
  for (const a of accounts) {
    const name = a.name.toLowerCase(), leaf = name.split(':').at(-1)!.trim()
    leaves.set(leaf, leaves.has(leaf) ? null : a)
    if (a.code) numbered.set(`${a.code} ${name}`, a).set(`${a.code} ${leaf}`, a)
  }
  const found = new Map<string, Data | null>()
  const account = (name: string): Data | null => {
    if (!found.has(name)) { const k = name.trim().toLowerCase(); found.set(name, !k ? null : byId.get(ids.account(name)) ?? accounts.find(a => a.name.toLowerCase() === k) ?? numbered.get(k) ?? leaves.get(k) ?? null) }
    return found.get(name)!
  }
  // Some ledgers print income and debts as positive amounts, others every credit as negative. The one that balances is how this one reads.
  const natural = (a: Data | null) => a && !['asset', 'expense'].includes(a.type) ? -1 : 1
  const balances = (rows: Data[], amount: (r: Data) => number, sign: (a: Data | null) => number) => rows.every(r => account(r.account)) && sum(rows.map(r => sign(account(r.account)) * amount(r))) === 0
  const printed = (_: Data | null) => 1
  const ways = [natural, printed].filter(w => balances(dated, r => r.amount_cents, w)), whole = ways.find(w => history.n && balances(totals, r => r.n, w)), way = whole ?? ways[0] ?? natural
  // Without both sides of each entry, only a bank account's own movements can be read.
  const complete = !!whole || (ways.length > 0 && new Set(dated.map(r => account(r.account)!.type)).size > 1)
  const signed = (r: Data, amount = r.amount_cents) => way(account(r.account)) * amount
  const openingNet = new Map(opening.map(o => [o.account_id, o.net as number]))
  /** What the old books held on these accounts at the end of the days: the closing trial balance without what came after. */
  const held = (subtype: string): number | null => {
    const end = sum(accounts.filter(a => a.subtype === subtype).map(a => openingNet.get(a.id) ?? 0))
    if (atEnd) return end
    // Every Xero bank account's transactions were tied to the trial balance; the rest needs the whole ledger.
    if (!whole && !(subtype === 'bank' && cut.source === 'xero' && history.n)) return null
    return end - sum(later.filter(r => account(r.account)?.subtype === subtype).map(r => signed(r, r.n)))
  }

  const bankOf = new Map(banks.map(b => [b.account_id, b]))
  const groups = new Map<string, Data[]>(), group = (r: Data) => [r.txn_date, r.txn_type, r.num, r.name].join('\u0000')
  if (complete) for (const r of dated) groups.set(group(r), [...(groups.get(group(r)) ?? []), r])
  /** What the bookkeeper filed a bank line to: the account the ledger names beside it, or the other lines of the same entry. */
  const chosenFor = (r: Data, amount: number): Part[] | null => {
    const named = account(r.split)
    if (named && named.id !== account(r.account)!.id) return [{ accountId: named.id, amount: -amount }]
    const entry = groups.get(group(r)) ?? [], others = entry.filter(x => x !== r)
    if (!others.length || (others.length > 1 && others.some(x => account(x.account)?.subtype === 'bank')) || sum(entry.map(x => signed(x))) !== 0) return null
    return others.map(x => ({ accountId: account(x.account)!.id, amount: signed(x) }))
  }
  const moved = dated.filter(r => account(r.account)?.subtype === 'bank'), zero = moved.filter(r => !r.amount_cents).length
  const cases = moved.filter(r => r.amount_cents).map((r): Case => {
    const a = account(r.account)!, bank = bankOf.get(a.id)
    // The file carries the old books' words, not the bank's. The name stands where a feed gives the merchant.
    return { row: r, bank, bankAccount: a, line: { id: r.id, bank_account_id: bank?.id ?? a.id, posted_date: r.txn_date, amount_cents: r.amount_cents, payee: r.name, description: r.memo || r.name || `${r.txn_type} ${r.num}`.trim(), reference: r.num },
      chosen: chosenFor(r, r.amount_cents), outcome: { how: 'waits', why: '', parts: [] }, verdict: 'waits', difference: 0, better: null }
  })

  // The rules live lines meet, in the same order.
  const [listed, codes, catalogue, invoices] = await Promise.all([
    rules(db, { includePending: true }), all(db, 'SELECT * FROM pt_tax_codes'), dimensionsView(db),
    all(db, "SELECT i.id, i.number, i.issue_date, i.total_cents AS open_cents, i.customer_id, c.name AS customer_name, c.bank_reference FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.kind = 'invoice' AND i.status = 'issued' AND i.opening = 1"),
  ])
  const receivable = accounts.find(a => a.subtype === 'receivable'), inPantry = cases.filter(x => x.bank)
  const otherSide = new Map<string, Data>(), transfers = new Map<string, Data>()
  const between = ownTransfers(inPantry.map(x => x.line), await ownAccounts(db))
  for (const { line } of inPantry) { const own = between.get(line.id); if (own) transfers.set(line.id, { ...line, expected_bank_account_id: own.other?.id ?? null }) }
  await pairTransfers([...transfers.values()], async (out, into) => { otherSide.set(out.id, into).set(into.id, out); return true })
  const replay = async (active: Rule[]) => {
    const taken = new Set<string>(), outcomes = new Map<string, Outcome & { risk?: Rule }>()
    for (const x of inPantry) {
      const { line } = x, waits = (why: string, extra: Data = {}) => outcomes.set(line.id, { how: 'waits', why, parts: [], ...extra })
      if (transfers.has(line.id)) {
        const other = otherSide.get(line.id)
        if (!other) { waits('Money between your own accounts, but nothing shows which line is the other side.'); continue }
        outcomes.set(line.id, { how: 'transfer', why: 'Both sides of a move between your own accounts were found and paired.', parts: [{ accountId: banks.find(k => k.id === other.bank_account_id)!.account_id, amount: -line.amount_cents }] })
        continue
      }
      const rule = active.find(r => ruleMatches(r, line)), files = !!rule && rule.mode !== 'suggest'
      // What is open at the switch is what this payment left over, so it cannot be matched to that.
      if (x.chosen?.some(p => ['receivable', 'payable'].includes(byId.get(p.accountId)?.subtype))) {
        waits('It pays an invoice or a bill, so a person says which one.', files ? { risk: rule } : {}); continue
      }
      const deposit = judge(line, invoices.filter(i => !taken.has(i.id) && i.issue_date <= line.posted_date) as any)
      if (deposit.invoice && deposit.namedInvoice && receivable) {
        taken.add(deposit.invoice.id)
        outcomes.set(line.id, { how: 'invoice', why: 'The deposit names an invoice of the same amount that was still open at the switch.', parts: [{ accountId: receivable.id, amount: -line.amount_cents }] })
        continue
      }
      if (deposit.invoice) { waits('It has the amount of one open invoice but does not name it, so a person confirms it.'); continue }
      if (!rule) { waits('No bank rule covers it.'); continue }
      if (!files) { waits('A rule suggests an account, and a person confirms it.'); continue }
      const hold = splitHold(rule, line) || await dimensionRefusal(db, rule.splits.map(s => s.accountId), rule.dimension_actions, catalogue)
      const code = rule.tax_code_id ? codes.find(k => k.id === rule.tax_code_id) : null, abs = Math.abs(line.amount_cents)
      const parts = ruleParts(rule, abs, code)
      if (hold || parts.some(p => !byId.get(p.accountId)?.active)) { waits('A rule matches but cannot file it as it stands.'); continue }
      outcomes.set(line.id, { how: 'rule', rule, why: 'An automatic bank rule filed it.', parts: parts.map(p => ({ accountId: p.accountId, amount: line.amount_cents < 0 ? p.amount : -p.amount })) })
    }
    return outcomes
  }
  const judged = (x: Case, outcome: Outcome) => {
    if (outcome.how === 'waits') return { verdict: 'waits' as const, difference: 0, better: null }
    if (!x.chosen) return { verdict: 'unknown' as const, difference: 0, better: null }
    const gap = net([...outcome.parts, ...x.chosen.map(p => ({ ...p, amount: -p.amount }))]), difference = sum([...gap.values()].map(Math.abs)) / 2
    const income = outcome.how === 'invoice' && x.chosen.every(p => byId.get(p.accountId)?.type === 'income')
    return difference ? { verdict: 'different' as const, difference, better: (income ? 'new' : outcome.how === 'rule' ? 'old' : null) as Better } : { verdict: 'same' as const, difference: 0, better: 'same' as Better }
  }
  const on_ = await replay(listed.filter(r => r.active))
  for (const x of cases) {
    const { risk, ...outcome } = on_.get(x.line.id) ?? { how: 'waits' as const, why: 'This bank account did not come into Pantry.', parts: [] }
    Object.assign(x, { outcome, risk }, judged(x, outcome))
  }
  const pending = listed.some(r => !r.active), withPending = pending ? await replay(listed) : null
  const filed = cases.filter(x => x.outcome.how !== 'waits'), waiting = cases.length - filed.length
  const different = cases.filter(x => x.verdict === 'different'), unknown = cases.filter(x => x.verdict === 'unknown')

  // A line filed as the bookkeeper did changes nothing, so the new figure is the old one and the differences.
  const effect = (accept: (a: Data) => boolean) => unknown.length ? null : sum(different.map(x => on(x.outcome.parts, id => accept(byId.get(id)!)) - on(x.chosen, id => accept(byId.get(id)!))))
  const whose = (accept: (a: Data) => boolean): Better => {
    const set = new Set(different.filter(x => on(x.outcome.parts, id => accept(byId.get(id)!)) !== on(x.chosen, id => accept(byId.get(id)!))).map(x => x.better))
    return set.size === 1 ? [...set][0] : null
  }
  const result = (a: Data) => ['income', 'expense'].includes(a.type), of = (subtype: string) => (a: Data) => a.subtype === subtype
  const money = (n: number | null) => n === null ? null : moneyText(n)
  const profit = complete ? -sum(dated.filter(r => result(account(r.account)!)).map(r => signed(r))) : null, profitEffect = effect(result)
  const newProfit = profit === null || profitEffect === null ? null : profit - profitEffect
  const waitingKnown = cases.every(x => x.outcome.how !== 'waits' || x.chosen)
  const untilFiled = newProfit === null || !waitingKnown ? null : newProfit + sum(cases.filter(x => x.outcome.how === 'waits').map(x => on(x.chosen, id => result(byId.get(id)!))))
  const balance = async (label: string, subtype: string, sign: number, carried: () => Promise<number>): Promise<Measure> => {
    // Pantry's bank balance follows the bank's lines, whatever account each is filed to.
    const old = held(subtype), change = subtype === 'bank' ? 0 : effect(of(subtype)), start = atEnd ? await carried() : old === null ? null : sign * old
    const next = start === null || change === null ? null : start + sign * change
    // The amounts that came in are Pantry's own records, so at the switch an equal figure is shown twice over.
    return { label, old: money(old === null ? null : sign * old), new: money(next), better: next === null || old === null ? null : next === sign * old ? atEnd ? 'same' : null : whose(of(subtype)) }
  }
  const taxed = accounts.some(of('tax')), charged = complete ? -sum(dated.filter(r => account(r.account)!.subtype === 'tax' && /^(invoice|sales receipt|credit memo|refund|refund receipt)$/i.test(r.txn_type)).map(r => signed(r))) : null
  const owed = held('tax'), taxEffect = effect(of('tax')), noTax = 'No tax account in these books'
  const measures: Measure[] = [
    { label: 'Profit', old: money(profit), new: newProfit === null ? null : untilFiled === null || untilFiled === newProfit ? moneyText(newProfit) : `${moneyText(newProfit)} once a person files the waiting lines, ${moneyText(untilFiled)} until then`,
      better: newProfit === null || newProfit === profit ? null : whose(result) },
    await balance('Bank balances', 'bank', 1, async () => sum(banks.map(k => k.opening_cents)) + sum((await all(db, 'SELECT l.memo, l.debit_cents - l.credit_cents AS n FROM pt_journal_lines l JOIN pt_bank_accounts b ON b.account_id = l.account_id WHERE l.entry_id = ?', cut.opening_entry_id)).filter(l => waitsForStatement(l.memo)).map(l => l.n))),
    await balance('What customers owe', 'receivable', 1, async () => (await ageing(db, 'receivable', cut.cutover_date)).subledger),
    await balance('What is owed to suppliers', 'payable', -1, async () => (await ageing(db, 'payable', cut.cutover_date)).subledger),
    { label: 'Tax for the period', old: !taxed ? noTax : [charged === null ? '' : `${moneyText(charged)} charged on sales`, owed === null ? '' : `${moneyText(-owed)} owed at the end`].filter(Boolean).join(', ') || null,
      new: !taxed ? noTax : owed === null || taxEffect === null ? null : `${moneyText(-(owed + taxEffect))} owed at the end`, better: taxEffect ? whose(of('tax')) : null },
    ...(cases.length || history.n ? [{ label: 'Bank lines filed without a person', old: null, new: `${filed.length} of ${cases.length}`, better: null }, { label: 'Bank lines that wait for a person', old: null, new: `${waiting} of ${cases.length}`, better: null }] : []),
    ...(withPending && cases.length ? [{ label: 'Filed without a person with the imported rules on', old: null, new: `${cases.filter(x => (withPending.get(x.line.id)?.how ?? 'waits') !== 'waits').length} of ${cases.length}`, better: null }] : []),
  ]

  // Told without a name, an address or anyone's words: a person passes this on.
  const names = contacts.map(k => k.name.trim().toLowerCase()).filter(n => n.length > 2)
  const label = (id: string) => {
    const a = byId.get(id)!, name = a.name.split(':').at(-1)!.trim()
    if (a.subtype === 'bank') return `your other bank account`
    return a.type === 'equity' || PERSONAL.test(a.name) || names.some(n => a.name.toLowerCase().includes(n)) ? `${a.type} account ${a.code}` : name
  }
  const where = (parts: Part[] | null) => !parts ? null : parts.length === 1 ? label(parts[0].accountId) : parts.map(p => `${label(p.accountId)} ${moneyText(Math.abs(p.amount))}`).join(', ')
  const tell = (x: Case, extra: Data = {}): Data => {
    const bank = x.bank ? `bank account ••${x.bank.number_last4}` : 'a bank account', money_ = moneyText(Math.abs(x.line.amount_cents))
    const note = x.verdict === 'different' ? x.outcome.how === 'rule' ? `The rule matched and does not know why the bookkeeper chose another account. It would move ${moneyText(x.difference)}. Change the rule in Bank → Rules, or make it only suggest.`
        : x.better === 'new' ? `${x.outcome.why} The old books counted it as income again and left the invoice open. Check that invoice with the owner before asking the customer to pay it.` : x.outcome.why
      : x.risk ? `${x.outcome.why} If the payment is not recorded in Pantry before the bank line arrives, an automatic rule files it to ${where(ruleParts(x.risk, Math.abs(x.line.amount_cents), codes.find(k => k.id === x.risk!.tax_code_id)))} instead.`
        : x.verdict === 'unknown' ? `${x.outcome.why} The files do not say which account the old books used.` : x.outcome.why
    return { at: x.line.posted_date, title: `${x.line.amount_cents < 0 ? 'Money out' : 'Money in'} of ${money_}, ${bank}`, old: where(x.chosen), new: x.outcome.how === 'waits' ? 'Waits for a person' : `Filed to ${where(x.outcome.parts)}`, better: x.better, note, url: `${page}?from=${days.from}&to=${days.to}#case-${x.row.source_row}`, ...extra }
  }
  const size = (x: Case) => Math.abs(x.line.amount_cents), largest = (list: Case[], by = size) => [...list].sort((a, z) => by(z) - by(a) || a.row.source_row - z.row.source_row)
  const later_ = !withPending ? [] : largest(cases.filter(x => x.outcome.how === 'waits').filter(x => judged(x, withPending.get(x.line.id) ?? x.outcome).verdict === 'different'))
  const problems: [Case, Data][] = [
    ...largest(different, x => x.difference).map((x): [Case, Data] => [x, {}]),
    ...largest(cases.filter(x => x.risk)).map((x): [Case, Data] => [x, {}]),
    ...later_.map((x): [Case, Data] => { const o = withPending!.get(x.line.id)!; return [x, { note: `With the imported rules turned on, one would file it to ${where(o.parts)}. The old books have another account. Check that rule in Bank → Rules before turning it on.` }] }),
  ]
  const examples: Data[] = [], shown = new Set<Case>()
  const show = (list: [Case, Data][], most: number) => { for (const [x, extra] of list) { if (examples.length >= 12 || most <= 0) return; if (!shown.has(x)) { shown.add(x); examples.push(tell(x, extra)); most-- } } }
  const rest = (list: Case[]) => largest(list).map((x): [Case, Data] => [x, {}])
  show(problems, 8); show(rest(unknown), 1); show(rest(cases.filter(x => x.outcome.how === 'waits')), 2); show(rest(cases.filter(x => x.verdict === 'same')), 2)
  show(problems, 12); show(rest(cases), 12)

  const agreed = cases.filter(x => x.verdict === 'same').length
  const shares = [agreed ? `${agreed} to the account the old books have` : '', different.length ? `${different.length} to a different one` : '', unknown.length ? `${unknown.length} where the old account is unknown` : ''].filter(Boolean)
  const gap = newProfit !== null && newProfit !== profit ? `; ${waiting ? 'with those filed as the old books have them, ' : ''}profit would have read ${moneyText(newProfit)} instead of ${moneyText(profit!)}` : ''
  const headline = !history.n ? `Only the balances on ${longDay(cut.cutover_date)} can be compared, because the General Ledger did not come in with the move.`
    : !cases.length ? `${when} the old books hold no bank lines, so Pantry would have had none to file.`
      : `${when} Pantry would have filed ${filed.length} of ${plural(cases.length, 'bank line')} without a person${shares.length ? ` (${shares.join(', ')})` : ''} and left ${waiting} for a person to file${listed.some(r => r.active) || !waiting ? '' : ', because no bank rule is on yet'}${gap}.`
  const unread = dated.filter(r => !account(r.account)).length, cards = accounts.filter(a => bare.has(a) || (a.type === 'liability' && a.subtype === 'other' && /\b(card|visa|mastercard|amex)\b/i.test(a.name))).length
  const missing = [
    asked.to > cut.cutover_date ? `The old books end on ${longDay(cut.cutover_date)}, so later days are left out.` : '',
    history.n && days.from < history.first ? `The history starts on ${longDay(history.first)}; earlier days are unknown.` : '',
    !history.n ? 'Without the General Ledger, what happened to each bank line and the profit of the days are unknown. Undo the staged move and stage it again with that export to see them.' : '',
    history.n && !complete ? `The ledger from ${source} does not hold both sides of every entry, so profit and the accounts the bookkeeper chose may be unknown.` : '',
    unread ? `${plural(unread, 'ledger line')} named an account that did not come in.` : '',
    zero ? `${plural(zero, 'bank entry', 'bank entries')} of zero, usually voided, ${zero === 1 ? 'is' : 'are'} left out.` : '',
    `Bank movements the old books never recorded cannot show here${cards ? ', and card accounts are not replayed' : ''}.`,
  ].filter(Boolean).join(' ')
  const not_compared = [
    missing,
    ...(cases.length ? [
      'The files hold the old books’ words for each line, not the bank’s, and the bank rules are the ones set in Pantry today. A live bank feed could match more lines or fewer.',
      'Profit and balances count the waiting lines as a person would file them, the way the old books have them, and take every invoice, bill and payment as recorded in Pantry on time. A payment that names its invoice may clear without a person; the files do not say which item each one paid, so it counts as waiting.',
      'The files do not say who or what filed a line in the old books, or how long it took, so the old service’s own automatic filing is unknown.'] : []),
    'Tax is the balance the old books carry. Pantry did not work out the tax on each sale again.',
    'The files do not say which months were closed. Nothing in the old books is refiled: a closed month stays as it was, and only the closing balances carry over.',
  ]
  const answer = { schema: SCHEMA, basis: 'replay', period: { from: days.from, to: days.to }, ran_at, cases: cases.length, headline, measures, examples, not_compared, url: `${page}?from=${days.from}&to=${days.to}#compare` }
  // The owner's page also has the words of each line.
  const rows = cases.map(x => ({ ...tell(x), id: x.row.source_row, what: [x.row.txn_type, x.row.num, x.row.name, x.row.memo].filter(Boolean).join(' · ') }))
  return { answer, rows }
}
