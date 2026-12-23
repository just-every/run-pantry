import { authority, who, type Integration } from '../access'
import type { Context } from '../context'
import { WORKSPACE_CURRENCIES } from '../../money'
import { CurrencyRefusal } from '../currency/foreign'
import { date, Fault, requireThat, type Data } from '../core'
import { assertOpen, guard, one, periodOpen, run, type Sql } from '../db'
import { followBooked } from '../stripe-clearing/recorded'
import { books, type Books } from './books'
import { claim, linkOf, type Link } from './links'
import { openingInvoice } from './opening'
import { prepare } from './prepare'
import { facts, follows, MAX_RECORD, parseEntry, Refusal, source as sourceOf, type Entry } from './shape'

type C = Context & { actor: Integration }
type Result = { id: string | null; status: 'recorded' | 'already' | 'waiting' | 'refused'; recordedOn?: string; code?: string; message?: string; next?: string }

const RUNNING = `NOT EXISTS (SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)
  AND NOT EXISTS (SELECT 1 FROM agent_door_state WHERE id=1 AND (local_paused=1 OR json_extract(envelope,'$.paused')=1))`

/** Record each entry in its own batch. One that does not fit is answered with its reason, and the rest still run. */
export async function recordEntries(c: C, b: Data) {
  const source = sourceOf(b)
  requireThat(b.startedBy === 'agent' || b.startedBy === 'person', 'startedBy is agent or person')
  requireThat(Array.isArray(b.entries) && b.entries.length > 0 && b.entries.length <= MAX_RECORD, `Send 1–${MAX_RECORD} entries`)
  const fence: Sql[] = b.startedBy === 'agent' ? [guard(RUNNING)] : []
  const running = async () => requireThat(!fence.length || await one(c.db, `SELECT 1 WHERE ${RUNNING}`), 'Pantry is paused or stopped. Nothing an agent started is recorded until a person resumes it.', 409)
  await running()
  const lateOn = b.recordLateOn ? date(b.recordLateOn, 'recordLateOn') : null
  if (lateOn) await assertOpen(c.db, lateOn)
  const now = await books(c.db), results: Result[] = []
  for (const raw of b.entries as Data[]) {
    try { results.push(await recordOne(c, { source, books: now, accounts: b.accounts && typeof b.accounts === 'object' ? b.accounts : {}, lateOn, fence }, raw)) }
    catch (error) {
      if (!(error instanceof Refusal) && !(error instanceof Fault)) throw error
      await running()
      const id = typeof raw?.id === 'string' ? raw.id : null
      results.push({ id, status: 'refused', ...(error instanceof Refusal ? { code: error.code, message: error.message, next: error.next } : fromFault(error)) })
    }
  }
  // What Pantry already booked from a card payment gives way to the record that names it.
  await followBooked(c.db)
  return { results }
}

function fromFault(e: Fault) {
  if (e instanceof CurrencyRefusal) {
    if (e.code === 'exchange_account_needed') return { code: 'choose_account', message: e.message, next: 'Ask the owner which account takes exchange gains and losses, and send its ID from exchangeAccounts as accounts.exchange.' }
    if (e.code === 'more_than_open') return { code: 'not_open', message: e.message, next: 'Compare this record in both tools before sending again.' }
    return { code: e.code, message: e.message, next: e.next }
  }
  if (/access changed while you worked|That record already exists/.test(e.message)) return { code: 'books_changed', message: e.message, next: 'Send this entry again.' }
  if (/locked/.test(e.message)) return { code: 'month_closed', message: e.message, next: 'Ask the accountant for an open date and send recordLateOn, or ask for the month to be reopened.' }
  return e.status === 409 ? { code: 'not_open', message: e.message, next: 'Compare this record in both tools before sending again.' }
    : { code: 'invalid_entry', message: e.message, next: 'Nothing was recorded. Correct the entry and send it again.' }
}

type Call = { source: string; books: Books; accounts: Data; lateOn: string | null; fence: Sql[] }

async function recordOne(c: C, call: Call, raw: Data): Promise<Result> {
  const e = parseEntry(raw)
  const before = await linkOf(c.db, call.source, e.id)
  if (before) return standing(c, e, before)
  if (e.currency === call.books.currency) requireThat(!e.books, `books belongs only on an entry in another currency than ${call.books.currency}`)
  else {
    const first = follows(e), known = e.books || (first && await linkOf(c.db, call.source, first))
    if (!known) throw new Refusal('other_currency', `This entry is in ${e.currency}. These books keep ${call.books.currency}, and it brings no rate.`, 'Send it with books, which names the rate and its source or the amount the bank moved, or keep it in the billing tool and tell the owner. Nothing is converted without one.')
    requireThat(WORKSPACE_CURRENCIES.includes(e.currency), 'Pantry holds other currencies with two decimals only')
  }
  if (e.date < call.books.booksStart) {
    const opening = e.kind === 'invoice' ? await openingInvoice(c, call.source, e, call.books.currency) : null
    if (!opening) throw new Refusal('before_books', `These books start on ${call.books.booksStart}.`, 'The opening balances count everything from before then. If this was settled by then, nothing is missing: do not send it again. If money is still owed on it, tell the accountant, who adds it by hand.')
    await run(c.db, [authority(c.actor, 'post'), ...call.fence, ...claim(who(c.actor), call.source, e, { kind: 'invoice', id: opening }, e.date, true)])
    return { id: e.id, status: 'already' }
  }
  const closed = call.books.closed.find(p => e.date >= p.start_date && e.date <= p.end_date)
  if (closed && call.lateOn && call.lateOn < e.date) throw new Refusal('month_closed', `recordLateOn is before this entry's own date, ${e.date}.`, 'Send an open date on or after it.')
  const shut = closed && !call.lateOn ? new Refusal('month_closed', `${closed.id} is closed, and this entry is dated ${e.date}.`, 'Ask the accountant for an open date and send recordLateOn, or ask for the month to be reopened.') : null
  const job = { c, source: call.source, books: call.books, accounts: call.accounts, day: closed ? call.lateOn ?? e.date : e.date, lateNote: closed ? `Dated ${e.date}, recorded late from ${call.source}.` : '' }
  try {
    // A record the closed month already holds, such as money a payout booked, only gains this entry's link.
    const p = await prepare(job, e).catch(error => { throw error instanceof Refusal || error instanceof Fault ? shut ?? error : error })
    if (shut && !p.adopted) throw shut
    await run(c.db, [authority(c.actor, 'post'), ...call.fence, ...(p.adopted ? [] : [periodOpen(p.day)]), ...p.statements, ...claim(who(c.actor), call.source, e, p.record, p.day, p.adopted)])
    return { id: e.id, status: p.waiting ? 'waiting' : p.adopted ? 'already' : 'recorded', ...(p.day === e.date ? {} : { recordedOn: p.day }) }
  } catch (error) {
    // The same entry may have arrived twice at once. The winner's record answers both.
    const winner = await linkOf(c.db, call.source, e.id)
    if (winner && (error instanceof Fault || error instanceof Refusal)) return standing(c, e, winner)
    throw error
  }
}

async function standing(c: C, e: Entry, link: Link): Promise<Result> {
  if (link.facts !== facts(e)) throw new Refusal('changed', `This entry was recorded on ${link.date} with other figures. The record stays as it was.`, 'Correct it in the billing tool with a credit or a new entry.')
  const draft = link.kind === 'bad_debt' && (await one(c.db, 'SELECT status FROM pt_invoices WHERE id=?', link.record.id))?.status !== 'issued'
  return { id: e.id, status: draft ? 'waiting' : 'already', ...(link.date === e.date ? {} : { recordedOn: link.date }) }
}
