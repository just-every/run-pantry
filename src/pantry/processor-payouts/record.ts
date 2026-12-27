// Books one payout: every line it can match to a sale, refund or bill, the fees
// as the processor's bill, and the money that reached the bank. The rest waits
// in clearing by name. Sending the same payout again books nothing twice and
// tries the waiting lines again.
import { authority, who } from '../access'
import { accountNames, settledRecords } from '../agent-door/owner-words'
import type { Command, Context } from '../context'
import { addDays, Fault, now, requireThat, type Data } from '../core'
import { all, assertOpen, audit, changed, one, periodOpen, q, run, type Sql } from '../db'
import { sendingSettings } from '../delivery'
import { matchPlan } from '../matching'
import { planningReads } from '../planning-reads'
import { requireEntity } from '../settings'
import { businessDay } from '../time-zone'
import { clearingAccounts, processorKey, type Clearing } from './accounts'
import { feeAnswer, feeGroups, postFees } from './fees'
import { ownFees, ownFeesKnown } from './held'
import { Books, targetId, type Outcome } from './match'
import { calendar, clearingEntry, lineRow, postTarget, undoDifference } from './post'
import { readPayout } from './read'
import { refundClaims, refundIdentity } from './refund-identity'
import { retryLine, savedReferences, type LineReferences } from './line-references'
import { lookalikes, named } from '../stripe-clearing/lookalikes'
import { checkPayout, net, plain, references, sum, type Payout, type PayoutLine } from './shape'
import { payoutView } from './view'

/** How many lines one call books: about 800 of the 1,000 statements D1 runs for one request.
 *  A longer payout is finished by sending the same call again with a new key. */
export const LINES_PER_CALL = 25
const ORDER = { sale: 0, other: 1, dispute: 2, dispute_won: 3, refund: 4, fee: 5 }
/** An item Pantry's Stripe connection saw and booked nowhere. */
const ONLY_READ = "(i.entry_id IS NULL AND i.account_id NOT LIKE 'payouts:%')"

/** The payout as sent, checked against the books, with the lines still to settle. */
export async function planPayout(db: D1Database, b: Data) {
  const entity = await requireEntity(db), timeZone = (await sendingSettings(db)).time_zone
  const read = checkPayout(readPayout(b, timeZone), entity.book_currency), key = processorKey(read.provider)
  if (read.provider === 'stripe') requireThat(!await one(db, 'SELECT 1 FROM pt_stripe WHERE id = 1 AND payout_bank_account_id IS NOT NULL'), 'Pantry already reads payouts from the connected Stripe account', 409)
  const bank = await one(db, `SELECT b.id, b.account_id, b.name FROM pt_bank_accounts b JOIN pt_accounts a ON a.id = b.account_id WHERE b.id = ? AND a.active = 1 AND a.type = 'asset'`, b.bankAccountId)
  requireThat(bank, 'Choose an active bank account')
  const booked = await one(db, 'SELECT p.*, e.reversed_by_id FROM pt_stripe_payouts p LEFT JOIN pt_journal_entries e ON e.id = p.entry_id WHERE p.id = ?', read.id)
  requireThat(!booked || booked.amount_cents === read.amount && booked.currency === read.currency.toLowerCase(), 'This payout is already in the books with another amount or currency', 409)
  // What Pantry's own connection only read, and never booked, is no line of a payout: this one takes its place.
  const rows = await all(db, `SELECT i.id, i.account_id, i.payout_id, i.type, i.source_id, i.payment_intent, i.event_date, i.amount_cents, i.fee_cents, i.status, i.reason, i.entry_id, i.fee_entry_id, e.reversed_by_id, undo.entry_date AS reversed_on FROM pt_stripe_clearing_items i LEFT JOIN pt_journal_entries e ON e.id = i.entry_id
    LEFT JOIN pt_journal_entries undo ON undo.id = e.reversed_by_id WHERE (i.payout_id = ?1 OR i.id IN (SELECT value FROM json_each(?2))) AND NOT ${ONLY_READ}`, read.id, JSON.stringify(read.lines.map(l => l.id)))
  const held = new Map(rows.map(r => [r.id, r]))
  // A line first read from the same file or objects under another zone's day keeps that day, so its month's fees stay one
  // bill. Zones put an instant at most a day apart; any other day is a different line.
  const kept = (l: PayoutLine) => { const day = held.get(l.id)?.event_date; return day && day >= addDays(l.date, -1) && day <= addDays(l.date, 1) ? { ...l, date: day as string } : l }
  const history = await savedReferences(db, read.id)
  const payout = { ...read, lines: read.lines.map(l => retryLine(b.lines ? l : kept(l), held.get(l.id), history)) }
  const sent = new Map(payout.lines.map(l => [l.id, l]))
  for (const row of rows) {
    const line = sent.get(row.id)
    requireThat(row.account_id === key && row.payout_id === payout.id, 'A line is already in the books inside another payout', 409)
    requireThat(row.type === 'fees' || line && line.type === row.type && line.gross === row.amount_cents && line.fee === row.fee_cents, 'This payout is already in the books with other lines', 409)
  }
  const settled = (id: string) => { const row = held.get(id); return !!row?.entry_id && !row.reversed_by_id }
  // A fee has no sale behind it: it goes to the fee bill and needs no row of its own.
  // A line whose entry was reversed is booked again from the day of the reversal, never under it.
  // Refunds come last, whatever their day, so each is compared with the payments this payout brought.
  const open = payout.lines.filter(l => l.gross !== 0 && !settled(l.id)).map(l => { const on = held.get(l.id)?.reversed_on; return on > l.date ? { ...l, date: on as string } : l }).sort((a, z) => Number(a.type === 'refund') - Number(z.type === 'refund') || (a.date < z.date ? -1 : a.date > z.date ? 1 : ORDER[a.type] - ORDER[z.type] || (a.id < z.id ? -1 : 1)))
  if (payout.provider === 'stripe') await ownFeesKnown(db, open)
  // Admit the next batch of new lines and all waits in posting order. A
  // waiting sale can fund a new refund, even at the next batch boundary.
  const fresh = open.filter(l => !held.has(l.id)), waited = new Map(open.flatMap(l => held.has(l.id) ? [[l.id, held.get(l.id)!.reason as string] as const] : []))
  const batch = new Set(fresh.slice(0, LINES_PER_CALL)), last = fresh.length <= LINES_PER_CALL
  const lines = open.filter(l => batch.has(l) || waited.has(l.id))
  const days = await calendar(db, [payout.arrivalDate, businessDay(timeZone)])
  const groups = feeGroups(payout, days, await ownFees(db, payout.lines)), fees = last ? groups.filter(g => !settled(g.id)) : []
  // Each month's fees are one bill. Dates that move a fee to another month would bill it twice.
  requireThat(rows.every(r => r.type !== 'fees' || groups.some(g => g.id === r.id && g.gross === r.amount_cents)), 'This payout is already in the books with its fees in other months. Send its lines with the dates they had the first time.', 409)
  return { payout, key, bank, held, history, references: references(lines), transfer: last && (!booked || !!booked.reversed_by_id), days, lines, waited, fees, deferred: fresh.slice(LINES_PER_CALL), feesWaited: new Map(fees.flatMap(g => held.has(g.id) ? [[g.id, held.get(g.id)!.reason as string] as const] : [])), last,
    done: last && !!booked && !booked.reversed_by_id && !open.length && !fees.length }
}
export type Plan = Awaited<ReturnType<typeof planPayout>>

/** A sale somebody may already have typed, named beside the line that waits for its sale. */
async function typedAlready(db: D1Database, l: PayoutLine) {
  const typed = await lookalikes(db, { payout_bank_account_id: null }, { id: l.id, type: 'charge', event_date: l.date, amount_cents: l.gross, net_cents: net(l) })
  return typed.length ? ` Already in the books for the same amount: ${named(typed)}. If that is this sale, give its receiptId to pantry.payout.resolve and book nothing new. An entry that is no receipt is reversed first.` : ''
}

/** What this call settles or newly names. `post` returns what each match became, so later lines see it. */
async function* outcomes(db: D1Database, plan: Plan, books: Books, post: (o: Extract<Outcome, { target: unknown }>) => Promise<{ day: string; paymentId?: string }>): AsyncGenerator<Outcome> {
  books.claims.push(...refundClaims(plan.payout.lines))
  let posted = 0
  for (const line of plan.lines) {
    if (line.review) continue
    const saved = plan.history.saved.get(line.id), named = books.lasting(line).some(ref => !saved?.includes(ref))
      || line.refundHints?.some(ref => !plan.history.hints.get(line.id)?.includes(ref))
    let outcome: Outcome = line.refundHints?.length ? { line, waits: 'Missing the processor refund ID. Check the original refund against its metadata.' } : books.match(line)
    if ('target' in outcome && line.weaker)
      outcome = { line, waits: 'Send this refund again with its original processor IDs and seller.' }
    if ('target' in outcome && posted === LINES_PER_CALL)
      outcome = { line, waits: 'Send this payout again to finish the remaining lines.' }
    if ('target' in outcome) {
      const { target } = outcome
      try {
        books.settle(target, { ...await post(outcome), line })
        posted++
      } catch (error) {
        // What the books refuse for one record is that line's reason to wait. Missing permission still stops the call.
        if (!(error instanceof Fault) || error.status === 403) throw error
        outcome = { line, waits: error.message }
      }
    }
    if ('waits' in outcome && line.type === 'sale' && outcome.waits.startsWith('Missing: its sale')) outcome = { line, waits: outcome.waits + await typedAlready(db, line) }
    if (!('waits' in outcome) || named || plan.waited.get(line.id) !== outcome.waits) yield outcome
  }
}

/** The bank line this payout landed as, when exactly one unmatched line can be it. */
async function depositLine(db: D1Database, plan: Plan) {
  const lines = await all(db, `SELECT id, description, payee, reference FROM pt_bank_lines l WHERE bank_account_id = ? AND amount_cents = ? AND posted_date BETWEEN ? AND ? AND removed_at IS NULL AND excluded_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines m WHERE m.bank_line_id = l.id AND m.active = 1)
    AND NOT EXISTS (SELECT 1 FROM pt_reconciliations r JOIN pt_statements s ON s.id = r.statement_id WHERE r.bank_account_id = l.bank_account_id AND l.posted_date BETWEEN s.start_date AND s.end_date)`,
  plan.bank.id, plan.payout.amount, addDays(plan.payout.arrivalDate, -1), addDays(plan.payout.arrivalDate, 4))
  const named = lines.filter(l => `${l.description} ${l.payee ?? ''} ${l.reference}`.toLowerCase().includes(plan.payout.provider))
  return named.length === 1 ? named[0].id as string : lines.length === 1 ? lines[0].id as string : null
}

async function transfer(c: Context, plan: Plan, clearing: Clearing): Promise<Sql[]> {
  const { payout, bank } = plan, memo = `${clearing.name} · ${payout.id}`, day = payout.arrivalDate
  await assertOpen(c.db, day)
  const entry = clearingEntry(c, clearing, day, -payout.amount, bank.account_id, memo, payout.id), bankLine = await depositLine(c.db, plan)
  const count = (type: string) => payout.lines.filter(l => l.type === type).length
  return [periodOpen(day), ...entry.statements,
    q(`INSERT INTO pt_stripe_payouts (id, arrival_date, currency, amount_cents, gross_cents, invoiced_cents, fee_cents, refund_cents, charges, refunds, status, reason, entry_id, read_at, clearing_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', '', ?, ?, 'clearing')
      ON CONFLICT (id) DO UPDATE SET arrival_date = excluded.arrival_date, entry_id = excluded.entry_id, read_at = excluded.read_at WHERE EXISTS (SELECT 1 FROM pt_journal_entries e WHERE e.id = pt_stripe_payouts.entry_id AND e.reversed_by_id IS NOT NULL)`,
    payout.id, day, payout.currency.toLowerCase(), payout.amount, sum(payout.lines.filter(l => l.type === 'sale'), l => l.gross), 0, sum(payout.lines, l => l.fee), -sum(payout.lines.filter(l => l.type === 'refund'), l => l.gross), count('sale'), count('refund'), entry.entryId, now()), changed(),
    ...(bankLine ? (await matchPlan(c.db, who(c.actor), { bankLineIds: [bankLine], journalLineIds: [], create: [], note: memo }, { written: { entryId: entry.entryId, signed: payout.amount } })).statements : [])]
}

export const recordPayout: Command = { need: 'post', async run(c, b) {
  const db = planningReads(c.db), plan = await planPayout(db, b)
  if (plan.done) return { ...await payoutView(c.db, plan.payout.id), existing: true }
  const { payout, key, days } = plan, reading = { ...c, db }
  const first = [payout.arrivalDate, ...payout.lines.map(l => l.date)].sort()[0]
  const { statements: opened, ...clearing } = await clearingAccounts(db, c.actor, payout.provider, first)
  const statements: Sql[] = [authority(c.actor, 'post'), ...opened], books = await Books.read(db, key, plan.references)
  const place = { payoutId: payout.id, clearing, days, beside: [] as string[] }
  statements.push(q(`DELETE FROM pt_stripe_clearing_items AS i WHERE i.id IN (SELECT value FROM json_each(?)) AND ${ONLY_READ}`, JSON.stringify(payout.lines.map(l => l.id))))
  const blank = statements.length
  const post = async ({ line, target }: Extract<Outcome, { target: unknown }>) => {
    const posted = await postTarget(reading, place, line, target), undone = await undoDifference(reading, plan.held.get(line.id), posted.day)
    if (posted.paymentId) place.beside.push(posted.paymentId)
    statements.push(...undone, ...posted.statements, ...lineRow(key, payout.id, line, payout.currency, posted, ''))
    return posted
  }
  let waiting = 0
  const lineReferences: LineReferences[] = []
  const remember = (line: PayoutLine) => {
    if (line.type === 'refund' || line.type === 'sale') lineReferences.push({ line: line.id, references: books.lasting(line), refundHints: line.refundHints })
  }
  for (const line of plan.deferred) remember(line)
  for await (const outcome of outcomes(db, plan, books, post)) {
    const { line } = outcome
    remember(line)
    if ('waits' in outcome) { waiting++; statements.push(...lineRow(key, payout.id, line, payout.currency, null, outcome.waits)) }
  }
  const answer = plan.fees.length ? await feeAnswer(db, b.fees) : null
  for (const group of plan.fees) {
    const posted = await postFees(reading, clearing, payout, group, answer)
    if (typeof posted === 'string' && plan.feesWaited.get(group.id) === posted) continue
    statements.push(...(typeof posted === 'string' ? [] : posted.statements), ...lineRow(key, payout.id, { ...group, fee: 0 }, payout.currency, typeof posted === 'string' ? null : posted, typeof posted === 'string' ? posted : ''))
  }
  if (plan.transfer) statements.push(...await transfer(reading, plan, clearing))
  // Trying again found nothing new, so nothing is written.
  if (statements.length === blank) return { ...await payoutView(c.db, payout.id), existing: true }
  statements.push(audit(who(c.actor), 'payout.record', 'stripe-payout', payout.id, { provider: payout.provider, amount: payout.amount, lines: plan.lines.length, waiting, lineReferences }))
  statements.splice(1, 0, books.fence, plan.history.fence)
  await run(c.db, statements)
  return { ...await payoutView(c.db, payout.id), existing: false }
} }

const SAID = { sale: 'Sale', refund: 'Refund', dispute: 'Dispute', dispute_won: 'Won dispute', fee: 'Fee', other: 'Payment' }
/** What this call would do, for the company's policy and the person who may approve it. */
export async function describePayout(db: D1Database, b: Data) {
  const reads = planningReads(db), plan = await planPayout(reads, b), books = await Books.read(reads, plan.key, plan.references)
  const found: Outcome[] = []
  for await (const o of outcomes(reads, plan, books, async ({ line }) => ({ day: line.date, paymentId: line.id }))) found.push(o)
  const matched = found.filter(o => 'target' in o), record = await settledRecords(reads, matched.map(o => o.target)), fees = plan.fees.length ? await feeAnswer(reads, b.fees) : null
  const p: Payout = plan.payout, total = (...types: string[]) => plain(sum(p.lines.filter(l => types.includes(l.type)), l => l.gross))
  const moved = sum(matched, o => Math.abs(o.line.gross)) + sum(plan.fees, g => Math.abs(g.gross))
  return { count: Math.max(1, found.length + plan.fees.length), value: plan.done ? 0 : Math.max(moved, plan.transfer ? Math.abs(p.amount) : 0),
    source: [plan.done, plan.last, plan.transfer, found.map(o => 'waits' in o ? o.waits : [o.target.kind, targetId(o.target), o.target.amount, o.line.id, books.lasting(o.line)])],
    description: `Book a card payout of ${p.arrivalDate}`, sumLabel: 'Money the lines explain',
    facts: [`Reached the bank: ${p.currency} ${plain(p.amount)}, into ${plan.bank.name}`, `From ${p.provider}, payout ${p.id}`, `Sales ${total('sale')}, refunds ${total('refund')}, disputes ${total('dispute', 'dispute_won')}`, `Other ${total('other')}, fees ${plain(-sum(p.lines, l => l.fee))}, net ${plain(sum(p.lines, net))}`,
      plan.done ? 'Already recorded' : `Lines matched: ${matched.length}, still waiting: ${plan.lines.length - matched.length}${plan.last ? '' : ', more lines in the next call'}`,
      // One call matches at most LINES_PER_CALL lines, so every one is named.
      ...matched.map(o => {
        const { refund, intent } = refundIdentity(o.line.refs)
        const ids = [o.line.id, refund?.full, intent?.full].filter(Boolean).join(', ')
        return `${SAID[o.line.type]} of ${p.currency} ${plain(Math.abs(o.line.gross))} (${ids}) settles ${record(o.target)}`
      }),
      fees && `Fees billed by ${fees.name}, account ${(await accountNames(reads, [fees.accountId]))(fees.accountId)}`] }
}
