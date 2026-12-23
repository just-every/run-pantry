// Do the tool and the books agree? Nothing here writes.
import { date, Fault, requireThat, type Data } from '../core'
import { requireEntity } from '../settings'
import { rateValue } from '../currency/foreign'
import { homeAmount } from '../currency/worksheets'
import { firstDay } from './books'
import { linkCurrency, linksOf, type Link } from './links'
import { entryId, facts, follows, MAX_CHECK, owes, parseEntry, source as sourceOf, type Entry, type Of } from './shape'
import { bankStanding } from '../bank-standing'
import { abroad, currencyFigures, owedParts, pantryFigures, records } from './standing'

type Status = 'recorded' | 'late' | 'waiting' | 'changed' | 'reversed' | 'missing'
type Problem = Exclude<Status, 'recorded'> | 'not_sent' | 'other_currency' | 'only_in_pantry' | 'figures_differ'
type Difference = { problem: Problem; id: string | null; kind: string | null; date: string | null; number: string | null; customer: string | null; amount: number | null; currency?: string; message: string }

export async function checkEntries(db: D1Database, b: Data) {
  const source = sourceOf(b)
  requireThat(Array.isArray(b.entries) && b.entries.length <= MAX_CHECK, `Send at most ${MAX_CHECK} entries`)
  const [links, held] = [await linksOf(db, source), await records(db, source)]
  const status = (e: Entry): Status => {
    const link = links.get(e.id)
    if (!link) return 'missing'
    const state = held.state(link)
    return link.facts !== facts(e) ? 'changed' : state !== 'standing' ? state : link.date === e.date ? 'recorded' : 'late'
  }
  if (b.from === undefined && b.to === undefined) return { results: (b.entries as Data[]).map(raw => {
    const id = entryId(raw)
    try { const e = parseEntry(raw), s = status(e); return { id, status: s, ...(s === 'late' ? { recordedOn: links.get(id)!.date } : {}) } }
    catch (error) { if (error instanceof Fault) return { id, status: links.has(id) ? 'changed' as const : 'missing' as const, message: error.message }; throw error }
  }) }

  const from = date(b.from, 'From'), to = date(b.to, 'To')
  requireThat(from <= to, 'The period ends on or after it starts')
  const owe = b.figures?.customersOwe, before = b.figures?.customersOweBefore
  requireThat(Number.isSafeInteger(owe) && Number.isSafeInteger(before), 'figures needs customersOwe and customersOweBefore as whole numbers in the smallest unit')
  const entity = await requireEntity(db), all = (b.entries as Data[]).map(parseEntry), sent = new Set(all.map(e => e.id))
  requireThat(sent.size === all.length, 'Each entry is sent once')
  // An opening invoice has no entry of its own: it is part of the opening balances. What the books booked from the tool always counts.
  const first = await firstDay(db, entity.books_start), counts = (day: string, link?: Link) => day <= to && (day >= first || !!link && !!held.journal(link))
  const entries = all.filter(e => counts(e.date, links.get(e.id))), ours = entries.filter(e => e.currency === entity.book_currency)
  // An entry in another currency counts once it brings its rate or follows one the books hold.
  const foreign = entries.filter(e => e.currency !== entity.book_currency), joined = new Set(foreign.filter(e => e.books || links.has(e.id)).map(e => e.id))
  for (const e of foreign) { const first = follows(e); if (first && (joined.has(first) || links.has(first))) joined.add(e.id) }
  const others = [...links.values()].filter(l => linkCurrency(l) !== entity.book_currency)
  const apart = await abroad(db, others, held), pantry = await pantryFigures(db, from, to, held, apart), parts = await owedParts(db, to, apart), bank = await bankStanding(db, to)
  const differences = [...entries.flatMap(e => problem(e, e.currency === entity.book_currency || joined.has(e.id) ? status(e) : 'other_currency', links.get(e.id), from, to, entity.book_currency)),
    ...[...links.values()].filter(l => !sent.has(l.entry) && l.date <= to && counts(l.due, l)).map((l): Difference => ({ problem: 'only_in_pantry', id: l.entry, kind: l.kind, date: l.due, number: null, customer: null, amount: null,
      message: 'Pantry recorded this from the tool, and the tool no longer lists it.' }))]
  const moved = ours.reduce((n, e) => n + owes(e), 0)
  if (moved !== owe - before) differences.push({ problem: 'figures_differ', id: null, kind: null, date: null, number: null, customer: null, amount: owe - before - moved,
    message: `The tool says customers owe ${owe - before} more than when the books started. Its entries add up to ${moved}.` })
  const tool = { customersOwe: owe as number, ...periodTotals(ours.filter(e => e.date >= from)) }
  const figure = (key: keyof typeof tool, start = 0) => ({ tool: tool[key], pantry: pantry.mine[key] + pantry.other[key], elsewhere: pantry.other[key], difference: tool[key] - start - pantry.mine[key] })
  const figures = { customersOwe: { ...figure('customersOwe', before), ...parts, ...(parts.heldForCustomers ? { note: afterHeld(parts) } : {}) }, taxOnSales: figure('taxOnSales'), sales: figure('sales'), money: figure('money') }
  const currencies = []
  for (const currency of [...new Set([...foreign.filter(e => joined.has(e.id)).map(e => e.currency), ...others.map(linkCurrency)])].sort()) {
    const own = foreign.filter(e => e.currency === currency && joined.has(e.id)), given = (b.figures.currencies as Data[] | undefined)?.find(c => c?.currency === currency), sum = own.reduce((n, e) => n + owes(e), 0)
    requireThat(!given || (Number.isSafeInteger(given.customersOwe) && Number.isSafeInteger(given.customersOweBefore)), 'Each of figures.currencies needs currency, customersOwe and customersOweBefore')
    if (given && given.customersOwe - given.customersOweBefore !== sum) differences.push({ problem: 'figures_differ', id: null, kind: null, date: null, number: null, customer: null, currency, amount: given.customersOwe - given.customersOweBefore - sum,
      message: `The tool says customers owe ${currency} ${given.customersOwe - given.customersOweBefore} more than when the books started. Its entries add up to ${sum}.` })
    const inPantry = await currencyFigures(db, currency, from, to, others.filter(l => linkCurrency(l) === currency), held), period = own.filter(e => e.date >= from)
    const compare = (tool: number, books: number | null, start = 0) => ({ tool, pantry: books, difference: books === null ? null : tool - start - books })
    const billed = period.reduce((n, e) => n + (e.kind === 'invoice' && e.books?.rate ? homeAmount(e.total, rateValue(e.books.rate.value, currency)) : 0), 0)
    const money = period.reduce((n, e) => n + (e.kind === 'payment' ? bankMoved(e, 1) : e.kind === 'refund' ? bankMoved(e, -1) : 0), 0)
    currencies.push({ currency, customersOwe: compare(given?.customersOwe ?? sum, inPantry.owed, (given?.customersOweBefore ?? 0) - inPantry.opening),
      inBooks: { currency: entity.book_currency as string, billed: compare(billed, inPantry.billed), money: compare(money, inPantry.money), customersOwe: inPantry.bookOwed, fees: inPantry.fees, exchangeGain: inPantry.gain } })
  }
  return { source, from, to, currency: entity.book_currency as string, unit: 'minor' as const, agrees: !differences.length && Object.values(figures).every(f => f.difference === 0)
      && currencies.every(c => c.customersOwe.difference === 0 && c.inBooks.billed.difference === 0 && c.inBooks.money.difference === 0),
    ...(bank ? { bank } : {}), figures, ...(currencies.length ? { currencies } : {}), differences, elsewhere: pantry.elsewhere.slice(0, 200), elsewhereCount: pantry.elsewhere.length }
}

const decimal = (cents: number) => (cents / 100).toFixed(2)
const afterHeld = (p: { openBills: number; heldForCustomers: number }) =>
  `This is after money held for customers: ${decimal(p.openBills)} is open on bills, less ${decimal(p.heldForCustomers)} that customers paid or were credited and no bill has used yet.`

/** What the bank moved for an entry in another currency, as the tool sent it. */
function bankMoved(e: Of<'payment'> | Of<'refund'>, sign: 1 | -1) {
  if (!e.books) return 0
  return sign * (e.books.amount ?? homeAmount(e.amount, rateValue(e.books.rate!.value, 'the book currency')) - sign * e.books.fee)
}

function periodTotals(entries: Entry[]) {
  let taxOnSales = 0, sales = 0, money = 0
  for (const e of entries) {
    if (e.kind === 'invoice' || e.kind === 'credit') for (const l of e.lines) {
      const sign = e.kind === 'credit' ? -1 : 1
      sales += sign * l.net; taxOnSales += sign * (l.tax?.amount ?? 0)
    }
    if (e.kind === 'payment') money += e.amount
    if (e.kind === 'refund') money -= e.amount
  }
  return { taxOnSales, sales, money }
}

function problem(e: Entry, found: Status | 'other_currency', link: Link | undefined, from: string, to: string, currency: string): Difference[] {
  const inPeriod = (day: string) => day >= from && day <= to
  if (found === 'recorded' || (found === 'late' && !inPeriod(e.date) && !inPeriod(link!.date))) return []
  const kind: Problem = e.kind === 'other' && found === 'missing' ? 'not_sent' : found
  const message = {
    missing: 'Pantry does not hold this entry. Send it.', not_sent: e.kind === 'other' ? `${e.reason} Pantry has no record for this. The accountant posts it by hand.` : '',
    late: `Dated ${e.date} and recorded on ${link?.date}, because its own month was closed.`, waiting: 'A draft in Pantry waits for approval.',
    changed: `The tool changed this after Pantry recorded it on ${link?.date}.`, reversed: 'A person reversed or voided the record in Pantry.',
    other_currency: `It is in ${e.currency} and brings no rate. The books keep ${currency}, so it stays out of every figure here.`,
  }[kind as Exclude<Problem, 'only_in_pantry' | 'figures_differ'>]
  return [{ problem: kind, id: e.id, kind: e.kind, date: e.date, number: 'number' in e ? e.number : 'reference' in e ? e.reference : null, customer: e.customer.name, amount: owes(e), ...(e.currency === currency || found === 'other_currency' ? {} : { currency: e.currency }), message }]
}
