// Do the tool and the books agree? Nothing here writes.
import { date, Fault, requireThat, type Data } from '../core'
import { requireEntity } from '../settings'
import { linksOf, type Link } from './links'
import { entryId, facts, MAX_CHECK, owes, parseEntry, source as sourceOf, type Entry } from './shape'
import { pantryFigures, records } from './standing'

type Status = 'recorded' | 'late' | 'waiting' | 'changed' | 'reversed' | 'missing'
type Problem = Exclude<Status, 'recorded'> | 'not_sent' | 'other_currency' | 'only_in_pantry' | 'figures_differ'
type Difference = { problem: Problem; id: string | null; kind: string | null; date: string | null; number: string | null; customer: string | null; amount: number | null; message: string }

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
  const entries = all.filter(e => e.date >= entity.books_start && e.date <= to), ours = entries.filter(e => e.currency === entity.book_currency)
  const pantry = await pantryFigures(db, from, to, held)
  const differences = [...entries.flatMap(e => problem(e, e.currency === entity.book_currency ? status(e) : 'other_currency', links.get(e.id), from, to, entity.book_currency)),
    ...[...links.values()].filter(l => !sent.has(l.entry) && l.date <= to).map((l): Difference => ({ problem: 'only_in_pantry', id: l.entry, kind: l.kind, date: l.due, number: null, customer: null, amount: null,
      message: 'Pantry recorded this from the tool, and the tool no longer lists it.' }))]
  const moved = ours.reduce((n, e) => n + owes(e), 0)
  if (moved !== owe - before) differences.push({ problem: 'figures_differ', id: null, kind: null, date: null, number: null, customer: null, amount: owe - before - moved,
    message: `The tool says customers owe ${owe - before} more than when the books started. Its entries add up to ${moved}.` })
  const tool = { customersOwe: owe as number, ...periodTotals(ours.filter(e => e.date >= from)) }
  const figure = (key: keyof typeof tool, start = 0) => ({ tool: tool[key], pantry: pantry.mine[key] + pantry.other[key], elsewhere: pantry.other[key], difference: tool[key] - start - pantry.mine[key] })
  const figures = { customersOwe: figure('customersOwe', before), taxOnSales: figure('taxOnSales'), sales: figure('sales'), money: figure('money') }
  return { source, from, to, currency: entity.book_currency as string, unit: 'minor' as const, agrees: !differences.length && Object.values(figures).every(f => f.difference === 0),
    figures, differences, elsewhere: pantry.elsewhere.slice(0, 200), elsewhereCount: pantry.elsewhere.length }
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
    other_currency: `It is in ${e.currency}. The books keep ${currency} only, so it stays out of every figure here.`,
  }[kind as Exclude<Problem, 'only_in_pantry' | 'figures_differ'>]
  return [{ problem: kind, id: e.id, kind: e.kind, date: e.date, number: 'number' in e ? e.number : 'reference' in e ? e.reference : null, customer: e.customer.name, amount: owes(e), message }]
}
