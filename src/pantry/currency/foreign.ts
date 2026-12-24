// A bill, invoice or credit in another currency keeps two figures: the amount
// it was written in, and what the books hold for it at its own rate. Settling
// part of it releases the same part of both. The money the bank really moved
// is posted as it is, and the difference is an exchange gain or loss.
import type { AuditActor } from '../db'
import { homeCurrency, WORKSPACE_CURRENCIES } from '../../money'
import { allocationPeriods } from '../allocation-dates'
import { cents, Fault, now, optionalText, requireThat, text, uid, type Data } from '../core'
import { all, audit, guard, one, q, type Sql } from '../db'
import type { Line } from '../journal'
import { ROUNDING } from '../vat'
import { homeAmount, RATE_SCALE } from './worksheets'

export const SETTLEMENT = 'currency-settlement'
const LATEST = '9999-12-31'

/** Something the caller must supply or change. The wording never repeats an amount or a name. */
export class CurrencyRefusal extends Fault {
  constructor(public code: string, message: string, public next: string) { super(409, message) }
}
const refuse = (ok: unknown, code: string, message: string, next: string) => { if (!ok) throw new CurrencyRefusal(code, message, next) }

export function rateValue(value: unknown, currency: string) {
  const s = String(value)
  requireThat(/^\d{1,4}(\.\d{1,8})?$/.test(s), `Enter ${currency} per one foreign unit, with at most eight decimals`)
  const [whole, fraction = ''] = s.split('.')
  const rate = BigInt(whole) * RATE_SCALE + BigInt(fraction.padEnd(8, '0'))
  requireThat(rate > 0n && rate <= 9999n * RATE_SCALE, 'Rate is outside the supported range')
  return Number(rate)
}
export const plainRate = (value: number) => (value / 1e8).toFixed(8).replace(/\.?0+$/, '')
export const rateWords = (currency: string, value: number, home: string) => `1 ${currency} = ${plainRate(value)} ${home}`
export const decimal = (n: number) => `${Math.trunc(n / 100)}.${String(n % 100).padStart(2, '0')}`

/** What the bank's own two amounts say one foreign unit cost. */
function impliedRate(home: number, foreign: number) {
  const rate = (BigInt(home) * RATE_SCALE * 2n + BigInt(foreign)) / (BigInt(foreign) * 2n)
  requireThat(rate > 0n && rate <= 9999n * RATE_SCALE, 'Rate is outside the supported range')
  return Number(rate)
}
export const share = (home: number, part: number, whole: number) => part === whole ? home
  : Number((BigInt(home) * BigInt(part) * 2n + BigInt(whole)) / (BigInt(whole) * 2n))

export type Rate = { id: string; value: number; source: string; day: string; currency: string; statements: (by: AuditActor) => Sql[] }

/** A saved rate counts as attested only when it was entered in the rate list itself. */
export const ATTESTED = "EXISTS (SELECT 1 FROM pt_record_revisions v WHERE v.subject_kind='currency-rate' AND v.subject_id=r.id)"

const newRate = (currency: string, day: string, value: number, source: string): Rate => {
  const id = uid()
  return { id, value, source, day, currency, statements: by => [q('INSERT INTO pt_currency_rates VALUES(?,?,?,?,?,?,?,?)', id, currency, day, value, source, '', by.email, now())] }
}

/** The nearest rate the books rely on. A reversed bill or a credited invoice no longer vouches for its rate. */
const nearRate = async (db: D1Database, currency: string, day: string) => (await one(db, `SELECT r.usd_per_unit AS value FROM pt_currency_rates r WHERE r.currency=? AND (${ATTESTED}
  OR EXISTS (SELECT 1 FROM pt_currency_documents d JOIN pt_bills b ON d.kind='bill' AND b.id=d.target_id WHERE d.issue_rate_id=r.id AND b.status<>'void')
  OR EXISTS (SELECT 1 FROM pt_currency_documents d JOIN pt_invoices i ON d.kind='invoice' AND i.id=d.target_id WHERE d.issue_rate_id=r.id AND i.kind='invoice' AND i.status='issued' AND i.void_date IS NULL
    AND i.total_cents>(SELECT COALESCE(SUM(c.total_cents),0) FROM pt_invoices c WHERE c.kind='credit' AND c.credit_for=i.id AND c.status='issued')))
  ORDER BY abs(julianday(r.rate_date)-julianday(?)),r.created_at DESC LIMIT 1`, currency, day))?.value as number | undefined

/** The rate as given with its source, or the owner's list for exactly this day. Nothing else. */
export async function rateFor(db: D1Database, currency: string, home: string, day: string, given: Data | null | undefined): Promise<Rate | null> {
  if (given) {
    const rate = newRate(currency, day, rateValue(given.value, home), text(given.source, 'Named rate source', 300))
    plausible(rate.value, await nearRate(db, currency, day))
    return rate
  }
  const saved = await one(db, `SELECT r.* FROM pt_currency_rates r WHERE r.currency=? AND r.rate_date=? AND ${ATTESTED} ORDER BY r.created_at DESC,r.id LIMIT 1`, currency, day)
  return saved && { id: saved.id, value: saved.usd_per_unit, source: saved.source, day, currency, statements: () => [] }
}
/** The rate the bank really used, read from its own two amounts. */
export async function movedRate(db: D1Database, currency: string, day: string, home: number, foreign: number): Promise<Rate> {
  const rate = newRate(currency, day, impliedRate(home, foreign), 'Worked out from what the bank moved')
  plausible(rate.value, await nearRate(db, currency, day))
  return rate
}
export const needRate = () => new CurrencyRefusal('rate_needed', 'This needs a rate for its date, and no rate list holds one.',
  'Give rate with its value, the book currency one foreign unit costs, and its source, such as the central bank or tax office table and its date. If the bank already took or paid in the money, give the amount it shows instead. Never estimate a rate.')

/** No offered currency moves by half between two dates a business settles. */
const near = (value: number, known: number) => value * 2 < known * 3 && value * 3 > known * 2

/** Whether the newest rate a person stands behind is near this one. They entered it, or said yes to a rate, a document or a
 *  deposit that carries it. A rate an agent or a billing tool gave alone never counts, so such rates cannot lead one another away. */
export async function confirmedRate(db: D1Database, rate: Rate, asOf: string) {
  const known = (await one(db, `SELECT COALESCE(json_extract(a.detail,'$.rate'),json_extract(a.detail,'$.usdPerUnit')) AS value FROM pt_record_revisions v JOIN pt_audit a ON a.id=v.revision
    WHERE v.subject_kind IN ('currency-rate','currency-document','customer-deposit-currency') AND a.action IN ('currency.rate','currency.document','customer-deposit.currency') AND json_extract(a.detail,'$.currency')=?
      AND (a.actor_kind='person' OR json_array_length(a.detail,'$.business.approvers')>0) AND a.at<=? ORDER BY a.rowid DESC LIMIT 1`, rate.currency, asOf))?.value as number | undefined
  return known !== undefined && near(rate.value, known)
}

/** The rate is upside down or the amounts are swapped.
 *  Two currencies near one another pass that test upside down, so a rate that is almost exactly one over the known one is refused too. */
function plausible(value: number, known: number | undefined | null) {
  refuse(!known || near(value, known), 'rate_unlikely', 'This rate is more than half as much again as the one the books already use for this currency, or less than two thirds of it.',
    'One of the two rates is probably upside down, or the bank amount and the foreign amount are swapped. A rate is the book currency one foreign unit costs. If the recorded item has the wrong rate, reverse a bill or credit an invoice in full, and record it again.')
  const turned = !!known && Math.abs((value / 1e8) * (known / 1e8) - 1) <= 0.03 && Math.abs(value / known - 1) > 0.08
  refuse(!turned, 'rate_unlikely', 'This rate is close to one divided by the rate the books already use for this currency, so it looks upside down.',
    'A rate is the book currency one foreign unit costs. Check which way round your source states it. If it really is right, ask the owner to confirm it and to put it in the company’s rate list for this date, then record without rate.')
}

export function foreignCurrency(value: unknown, home: string): string | null {
  if (value === undefined || value === null || value === '' || value === home) return null
  requireThat(WORKSPACE_CURRENCIES.includes(value as string), 'Choose a supported two-decimal currency')
  return value as string
}
/** Before the books exist this is the currency the company was installed with. */
export const bookCurrency = async (db: D1Database) =>
  (await one<{ currency: string }>(db, 'SELECT book_currency AS currency FROM pt_entity WHERE id = 1'))?.currency ?? homeCurrency()

export type ForeignTotal = { currency: string; home: string; foreign: number; rate: Rate }

/** Convert once for the whole document. Tax follows the same rate, and the largest line takes the odd cents. */
export async function convertDocument(db: D1Database, d: { currency: string; day: string; rate?: Data | null; bankCents?: number | null; at?: Rate; total?: number }, lines: { net: number; tax: number }[]) {
  const home = await bookCurrency(db), foreign = lines.reduce((n, l) => n + l.net + l.tax, 0)
  requireThat(foreign > 0, 'Foreign amount must be positive')
  refuse(!(d.rate && d.bankCents), 'rate_twice', 'Give the rate or the amount the bank took, not both.', 'Use the amount the bank took when the whole document was paid at once. Otherwise use the rate and its source.')
  let rate = d.at ?? null
  if (!rate && d.bankCents) {
    rate = newRate(d.currency, d.day, impliedRate(d.bankCents, foreign), 'Worked out from what the bank took')
    plausible(rate.value, await nearRate(db, d.currency, d.day))
  }
  rate ??= await rateFor(db, d.currency, home, d.day, d.rate)
  if (!rate) throw needRate()
  const total = d.total ?? d.bankCents ?? homeAmount(foreign, rate.value)
  const nets = lines.map(l => homeAmount(l.net, rate.value)), taxes = lines.map(l => homeAmount(l.tax, rate.value))
  const largest = nets.indexOf(Math.max(...nets))
  nets[largest] += total - [...nets, ...taxes].reduce((n, x) => n + x, 0)
  requireThat(nets.every(n => n > 0), 'A line is worth less than one cent in the book currency')
  return { nets, taxes, total, of: { currency: d.currency, home, foreign, rate } satisfies ForeignTotal }
}

/** How many cents converted tax may sit from the code's rate on a converted line: half a cent in the other currency is `rate / 2` here, and the largest line holds the odd cents. */
export const taxRounding = (rate: number, lines: number) => ROUNDING + lines + Math.ceil(rate / Number(RATE_SCALE))

export const noteFor = (f: ForeignTotal) =>`${f.currency} ${decimal(f.foreign)} at ${rateWords(f.currency, f.rate.value, f.home)} (${f.rate.source})`
export const withNote = (memo: unknown, note: string) => [optionalText(memo, 'Memo', 1000), note].filter(Boolean).join(' · ').slice(0, 1000)
export const foreignResult = (f: ForeignTotal) => ({ foreign: { currency: f.currency, total: f.foreign, rate: rateWords(f.currency, f.rate.value, f.home), rateSource: f.rate.source } })

/** Runs after the document's own statements, in the same batch. */
export function documentCurrency(by: AuditActor, kind: 'invoice' | 'bill', id: string, contactId: string, home: number, f: ForeignTotal): Sql[] {
  const row = uid()
  return [...f.rate.statements(by),
    q(`INSERT INTO pt_currency_documents VALUES(?,?,?,?,?,?,?,?,(SELECT revision FROM ${kind === 'invoice' ? 'pt_invoices' : 'pt_bills'} WHERE id=?),?,?)`,
      row, kind, id, contactId, f.currency, f.foreign, home, f.rate.id, id, by.email, now()),
    audit(by, 'currency.document', 'currency-document', row, { kind, target_id: id, currency: f.currency, foreign_cents: f.foreign, home_cents: home, rate_id: f.rate.id, rate: f.rate.value, rateSource: f.rate.source })]
}

export const currencyDocument = (db: D1Database, kind: 'invoice' | 'bill', id: string) =>
  one(db, `SELECT d.*,r.usd_per_unit,r.source,r.rate_date FROM pt_currency_documents d JOIN pt_currency_rates r ON r.id=d.issue_rate_id WHERE d.kind=? AND d.target_id=?`, kind, id)

const EVENTS = `SELECT json_extract(a.detail,'$.target_id') AS target_id, json_extract(a.detail,'$.source_kind') AS source_kind, json_extract(a.detail,'$.source_id') AS source_id,
  json_extract(a.detail,'$.refund_id') AS refund_id, json_extract(a.detail,'$.foreign_cents') AS foreign_cents, json_extract(a.detail,'$.home_cents') AS home_cents,
  json_extract(a.detail,'$.bank_cents') AS bank_cents, json_extract(a.detail,'$.fee_cents') AS fee_cents, json_extract(a.detail,'$.gain_cents') AS gain_cents,
  json_extract(a.detail,'$.settled_date') AS day, json_extract(a.detail,'$.currency') AS currency, json_extract(a.detail,'$.rate') AS rate, json_extract(a.detail,'$.rateSource') AS rateSource
  FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision WHERE r.subject_kind='${SETTLEMENT}'`
/** Every settlement in another currency, whether or not its payment still stands. */
export const settlements = (db: D1Database, target?: string) =>
  target ? all(db, `${EVENTS} AND r.subject_id>=? AND r.subject_id<?`, target + ':', target + ';') : all(db, EVENTS)

/** What is open in both currencies at the end of a day. `foreign` is null when a book-currency
 *  settlement without its foreign amount makes the rest unknown. */
export const foreignStanding = async (db: D1Database, doc: Data, native: Data, asOf = LATEST) => (await foreignStandings(db, [{ doc, native }], asOf))[0]

/** The same for many documents, in a fixed number of reads. */
export async function foreignStandings(db: D1Database, items: { doc: Data; native: Data }[], asOf = LATEST): Promise<{ foreign: number | null; home: number }[]> {
  requireThat(items.every(({ doc, native }) => native.total_cents === doc.home_cents), 'The document changed after its foreign amount was recorded', 409)
  const only = items.length === 1 ? items[0].native.id as string : null, live = new Map<string, { target: string; source: string; amount: number }[]>()
  const pick = (column: string) => only ? `${column}=?1` : `(?1 IS NULL AND ${column} IN (SELECT target_id FROM pt_currency_documents))`
  const add = (id: string, target: string, source: string, amount: number) => live.set(id, [...live.get(id) ?? [], { target, source, amount }])
  if (items.some(i => i.native.kind === 'credit')) {
    for (const r of await all(db, `SELECT id,source_id,amount_cents FROM pt_customer_refunds WHERE source_kind='credit' AND ${pick('source_id')} AND status IN ('approved','pending','succeeded') AND refund_date<=?2`, only, asOf))
      add(r.source_id, r.source_id, r.id, r.amount_cents)
    for (const a of await all(db, `SELECT source_id,target_id,sum(amount_cents) AS amount FROM pt_allocations WHERE source_kind='credit' AND ${pick('source_id')} AND allocation_date<=?2 AND (voided_on IS NULL OR voided_on>?2) GROUP BY source_id,target_id`, only, asOf))
      add(a.source_id, a.target_id, a.source_id, a.amount)
  }
  for (const kind of ['bill', 'invoice'] as const) if (items.some(i => i.doc.kind === kind && i.native.kind !== 'credit'))
    for (const a of await all(db, `SELECT target_id,source_id,sum(amount_cents) AS amount FROM (${allocationPeriods(kind)} AND ${pick('a.target_id')}) WHERE supported AND starts<=?2 AND ends>?2 GROUP BY target_id,source_id`, only, asOf))
      add(a.target_id, a.target_id, a.source_id, a.amount)
  const events = new Map<string, Data[]>()
  const read = only ? (await Promise.all([...new Set((live.get(only) ?? []).map(l => l.target))].map(t => settlements(db, t)))).flat() : live.size ? await settlements(db) : []
  for (const e of read) if (e.day <= asOf) { const key = `${e.target_id}:${e.source_id}`, held = events.get(key); if (held) held.push(e); else events.set(key, [e]) }
  return items.map(({ doc, native }) => {
    const own = live.get(native.id) ?? [], home = native.total_cents - own.reduce((n, l) => n + l.amount, 0)
    let foreign = doc.foreign_cents, known = true
    for (const l of own) {
      const settled = events.get(`${l.target}:${l.source}`) ?? []
      foreign -= settled.reduce((n, e) => n + e.foreign_cents, 0)
      if (settled.reduce((n, e) => n + e.home_cents, 0) !== l.amount) known = false
    }
    return { foreign: home === 0 ? 0 : known ? foreign : null, home }
  })
}

export async function exchangeAccount(db: D1Database, given?: string | null) {
  const id = given ?? (await one(db, `SELECT json_extract(a.detail,'$.exchange_account_id') AS id FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision
    WHERE r.subject_kind IN ('${SETTLEMENT}','currency-revaluation') AND json_extract(a.detail,'$.exchange_account_id') IS NOT NULL ORDER BY a.rowid DESC LIMIT 1`))?.id
  const found = id && await one(db, "SELECT id,code,name FROM pt_accounts WHERE id=? AND active=1 AND suspense=0 AND subtype='other' AND type IN ('income','expense')", id)
  if (!found) throw new CurrencyRefusal('exchange_account_needed', given ? 'The exchange account is not an active ordinary income or expense account.' : 'No account is chosen for exchange gains and losses.',
    'Give exchangeAccountId, the income or expense account for exchange gains and losses. Add one with pantry.account.record if the chart has none. Later calls use the same account unless they name another.')
  return found.id as string
}

export type Money = { amount?: number | null; foreign?: number | null; rate?: Data | null; fee?: { amount: number; accountId: string } | null; exchangeAccountId?: string | null }
export type Part = { doc: Data; native: Data; foreign: number; home: number; open: { foreign: number; home: number } }
/** `size` is the largest of what the books settle and what moved with its fee, so a limit counts the same however the sum is divided. */
export type Settled = { currency: string; book: string; foreign: number; home: number; bank: number; size: number; fee: number; gain: number; rate: Rate; accountId: string | null; parts: Part[]; lines: Line[] }

/** The part of a document's book amount that `foreign` settles. */
export async function partOf(db: D1Database, doc: Data, native: Data, foreign: number): Promise<Part> {
  const open = await foreignStanding(db, doc, native)
  refuse(open.foreign !== null, 'foreign_open_unknown', 'Part of this was settled in the book currency without its foreign amount, so what is left in the other currency is unknown.',
    'Reverse that settlement and record it again with its foreign amount, or ask the owner.')
  refuse(foreign <= open.foreign!, 'more_than_open', 'The amount is more than the item has open in its own currency.', 'Read what is open with pantry.currency.inspect. Record only the part that belongs to this item, and ask the owner about the rest.')
  const home = share(open.home, foreign, open.foreign!)
  requireThat(home > 0, 'This part is worth less than one cent in the book currency')
  return { doc, native, foreign, home, open: { foreign: open.foreign! - foreign, home: open.home - home } }
}

/** Work out one bank movement: `out` when money left. At least two of bank amount, foreign amount and rate decide the third. */
export async function settle(db: D1Database, direction: 'in' | 'out', day: string, docs: { doc: Data; native: Data; foreign?: number; home?: number }[], money: Money): Promise<Settled> {
  const book = await bookCurrency(db), { currency } = docs[0].doc, sign = direction === 'out' ? -1 : 1, fee = money.fee?.amount ?? 0
  requireThat(docs.every(d => d.doc.currency === currency), 'One payment settles documents in one currency')
  const net = money.amount == null ? null : money.amount + sign * fee
  requireThat(net === null || net > 0, 'The fee is as large as the amount')
  let foreign = docs.every(d => d.foreign) ? docs.reduce((n, d) => n + d.foreign!, 0) : money.foreign ?? null, rate: Rate | null = null
  if (foreign === null && net !== null && money.rate) {
    rate = (await rateFor(db, currency, book, day, money.rate))!
    const open = await foreignStanding(db, docs[0].doc, docs[0].native)
    foreign = open.foreign && homeAmount(open.foreign, rate.value) === net ? open.foreign : Number((BigInt(net) * RATE_SCALE * 2n + BigInt(rate.value)) / (BigInt(rate.value) * 2n))
  }
  if (!foreign) throw new CurrencyRefusal('foreign_amount_needed', 'This item is in another currency, and the book amount alone does not say how much of it was settled.',
    'Give foreignAmount, how much of the item’s own currency this settled. For a payment in full it is everything still open, which pantry.currency.inspect shows. Or give rate with its source beside the amount.')
  if (net !== null) {
    if (money.rate && !rate) {
      const said = (await rateFor(db, currency, book, day, money.rate))!
      refuse(Math.abs(homeAmount(foreign, said.value) - net) <= 1, 'amounts_disagree', 'The bank amount, the foreign amount and the rate do not agree.',
        'If the bank kept a fee, give it as fee. Otherwise leave rate out, and Pantry works out the rate the bank really used.')
      rate = said
    }
    rate ??= newRate(currency, day, impliedRate(net, foreign), 'Worked out from what the bank moved')
  } else {
    rate = await rateFor(db, currency, book, day, money.rate)
    if (!rate) throw needRate()
  }
  const value = net ?? homeAmount(foreign, rate.value), parts: Part[] = []
  for (const d of docs) parts.push(d.home ? { doc: d.doc, native: d.native, foreign: d.foreign!, home: d.home, open: { foreign: 0, home: 0 } }
    : await partOf(db, d.doc, d.native, docs.length === 1 ? foreign : d.foreign!))
  plausible(rate.value, parts[0].doc.usd_per_unit)
  const home = parts.reduce((n, p) => n + p.home, 0), gain = sign * (value - home), bank = value - sign * fee
  requireThat(bank > 0, 'The fee is as large as the amount')
  if (fee) requireThat(await one(db, "SELECT 1 FROM pt_accounts WHERE id=? AND active=1 AND type='expense' AND subtype='other'", money.fee!.accountId), 'Choose an active expense account for the bank fee')
  const accountId = gain ? await exchangeAccount(db, money.exchangeAccountId) : money.exchangeAccountId ? await exchangeAccount(db, money.exchangeAccountId) : null
  const lines: Line[] = [...(fee ? [{ accountId: money.fee!.accountId, debit: fee, credit: 0, memo: 'Bank fee on the exchange' }] : []),
    ...(gain ? [{ accountId: accountId!, debit: Math.max(0, -gain), credit: Math.max(0, gain), memo: `Exchange ${gain > 0 ? 'gain' : 'loss'} · ${currency} ${decimal(foreign)}` }] : [])]
  return { currency, book, foreign, home, bank, size: Math.max(home, value, bank), fee, gain, rate, accountId, parts, lines }
}

/** A settlement is known by its source, so it stands exactly as long as that payment, credit or refund does. */
export function settlementEvent(by: AuditActor, s: { target: string; sourceKind: 'payment' | 'credit' | 'customer-refund'; source: string; refund?: string; day: string; currency: string; foreign: number; home: number; bank?: number; fee?: number; gain?: number; rate: { value: number; source: string }; accountId?: string | null }): Sql {
  return audit(by, 'currency.settle', SETTLEMENT, `${s.target}:${s.source}${s.refund ? ':' + s.refund : ''}`, { target_id: s.target, source_kind: s.sourceKind, source_id: s.source, ...(s.refund ? { refund_id: s.refund } : {}),
    settled_date: s.day, currency: s.currency, foreign_cents: s.foreign, home_cents: s.home, bank_cents: s.bank ?? 0, fee_cents: s.fee ?? 0, gain_cents: s.gain ?? 0,
    rate: s.rate.value, rateSource: s.rate.source, ...(s.accountId ? { exchange_account_id: s.accountId } : {}) })
}

/** One event per document. The bank's amount, fee and difference are split so that they add up again. */
export function settledStatements(by: AuditActor, s: Settled, source: { kind: 'payment' | 'customer-refund'; id: string }, day: string): Sql[] {
  let foreign = 0, bank = 0, gain = 0
  return s.parts.map((p, i) => {
    foreign += p.foreign
    const upTo = share(s.bank, foreign, s.foreign), sofar = i === s.parts.length - 1 ? s.gain : share(Math.abs(s.gain), foreign, s.foreign) * Math.sign(s.gain)
    const event = settlementEvent(by, { target: p.doc.target_id, sourceKind: source.kind, source: source.id, day, currency: s.currency, foreign: p.foreign, home: p.home,
      bank: upTo - bank, fee: i ? 0 : s.fee, gain: sofar - gain, rate: s.rate, accountId: s.accountId })
    bank = upTo; gain = sofar
    return event
  })
}

/** Two writers cannot both settle against the open amount they each read. */
export async function settlementFence(db: D1Database, targets: string[]): Promise<Sql[]> {
  const count = `(SELECT COUNT(*) FROM pt_allocations WHERE target_id=? OR source_id=?)+(SELECT COUNT(*) FROM pt_customer_refunds WHERE source_id=?)`
  const out: Sql[] = []
  for (const id of targets) out.push(guard(`${count}=?`, id, id, id, (await one(db, `SELECT ${count} AS n`, id, id, id))!.n))
  return out
}

export const settledResult = (s: Settled) => ({ foreign: { currency: s.currency, amount: s.foreign, rate: rateWords(s.currency, s.rate.value, s.book), rateSource: s.rate.source }, settled: s.home, bank: s.bank, fee: s.fee, exchangeGain: s.gain,
  stillOpen: { foreign: s.parts.reduce((n, p) => n + p.open.foreign, 0), book: s.parts.reduce((n, p) => n + p.open.home, 0) } })
export const settledNote = (s: Settled) => `${s.currency} ${decimal(s.foreign)} at ${rateWords(s.currency, s.rate.value, s.book)} (${s.rate.source})`.slice(0, 500)

/** What a caller sent about the money, in cents. */
export const moneyOf = (b: Data): Money => ({ amount: b.amount === undefined ? null : cents(b.amount, 'Amount'), foreign: b.foreignAmount === undefined ? null : cents(b.foreignAmount, 'Foreign amount'),
  rate: b.rate, fee: b.fee ? { amount: cents(b.fee.amount, 'Bank fee'), accountId: b.fee.accountId } : null, exchangeAccountId: b.exchangeAccountId })

/** A credit in the invoice's currency releases the invoice at the rate it was recorded at. */
export async function creditTerms(db: D1Database, original: Data, doc: Data, foreign: number) {
  const before = (await one(db, `SELECT COALESCE(SUM(d.foreign_cents),0) AS foreignCents, COUNT(*) AS marked, (SELECT COALESCE(SUM(total_cents),0) FROM pt_invoices WHERE kind='credit' AND credit_for=?1 AND status='issued' AND early_reversal_id IS NULL) AS home,
    (SELECT COUNT(*) FROM pt_invoices WHERE kind='credit' AND credit_for=?1 AND status='issued' AND early_reversal_id IS NULL) AS credits
    FROM pt_currency_documents d JOIN pt_invoices c ON c.id=d.target_id WHERE d.kind='invoice' AND c.kind='credit' AND c.credit_for=?1 AND c.early_reversal_id IS NULL`, original.id))!
  refuse(before.marked === before.credits, 'foreign_open_unknown', 'An earlier credit has no foreign amount, so what is left in the other currency is unknown.', 'Ask the owner to correct the earlier credit.')
  requireThat(foreign <= doc.foreign_cents - before.foreignCents, 'The credit is more than its invoice has left', 409)
  const open = await foreignStanding(db, doc, original)
  refuse(open.foreign !== null, 'foreign_open_unknown', 'Part of this was settled in the book currency without its foreign amount, so what is left in the other currency is unknown.', 'Reverse that settlement and record it again with its foreign amount, or ask the owner.')
  const applied = Math.min(foreign, open.foreign!), appliedHome = applied ? share(open.home, applied, open.foreign!) : 0
  const left = original.total_cents - before.home, rest = foreign - applied
  const total = foreign === doc.foreign_cents - before.foreignCents ? left : Math.min(left, appliedHome + homeAmount(rest, doc.usd_per_unit))
  return { total, applied, appliedHome, rate: documentRate(doc) }
}
/** The rate a document was recorded at. */
export const documentRate = (doc: Data): Rate => ({ id: doc.issue_rate_id, value: doc.usd_per_unit, source: doc.source, day: doc.rate_date, currency: doc.currency, statements: () => [] })
