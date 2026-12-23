// Stripe sales, refunds and disputes that no Pantry invoice started and no
// entry records yet. Counting them never books them.
import type { Bindings } from '../../auth.server'
import { Fault, now, uid, type Data } from '../core'
import { all, guard, one, q, run } from '../db'
import { carries } from '../processor-payouts/held'
import { savedZone } from '../settings'
import { stripeSettings } from '../stripe'
import { unseal } from '../stripe-api'
import { listAll, sourceOf } from './provider'
import { CASE_TYPES, lookalikes, PAYOUT_TYPES, REFUND_TYPES } from './lookalikes'
import { observe, OPENED } from './store'

const KIND = `CASE WHEN i.type IN ('charge','payment') THEN 'sale' WHEN i.type IN ${REFUND_TYPES} THEN 'refund' WHEN i.type IN ${CASE_TYPES} THEN 'dispute'
  WHEN i.type IN ${PAYOUT_TYPES} THEN 'payout' ELSE 'other' END`
const LOCKED = "EXISTS (SELECT 1 FROM pt_periods p WHERE p.status='locked' AND i.event_date BETWEEN p.start_date AND p.end_date)"

// Invoice, card reader and Pantry refund money has its own record. A card
// dispute on an invoice moves money of its own, so it counts until posted.
const UNRECORDED = `FROM pt_stripe_clearing_items i JOIN pt_stripe s ON s.id=1 AND s.account_id=i.account_id JOIN pt_entity n ON n.id=1
  WHERE i.entry_id IS NULL AND i.event_date>=n.books_start AND NOT ${OPENED}
  AND NOT EXISTS (SELECT 1 FROM pt_stripe_event_movements m WHERE m.account_id=i.account_id AND m.balance_transaction=i.id)
  AND NOT EXISTS (SELECT 1 FROM pt_customer_refunds r WHERE r.provider_account=i.account_id AND r.provider_id=i.source_id)
  AND (i.payment_intent IS NULL OR i.type IN ${CASE_TYPES} OR NOT EXISTS (SELECT 1 FROM pt_stripe_payments x WHERE x.payment_intent=i.payment_intent)
    AND NOT EXISTS (SELECT 1 FROM pt_terminal_payments t WHERE t.payment_intent=i.payment_intent))`
const SALES = `AND i.currency='usd' AND ${KIND} IN ('sale','refund','dispute')`
// An invoice or receipt that carries the payment's ID already has the sale. With booking off it is not listed as
// missing; booking, once on, takes that record.
const NAMED = `(EXISTS (SELECT 1 FROM pt_payments p WHERE p.direction='received' AND p.reversal_id IS NULL AND p.amount_cents=i.amount_cents AND ${carries('p.reference', 'i.payment_intent,i.id,i.source_id')})
  OR EXISTS (SELECT 1 FROM pt_invoices v WHERE v.status='issued' AND v.void_date IS NULL AND v.total_cents=abs(i.amount_cents) AND v.kind=CASE WHEN i.amount_cents>0 THEN 'invoice' ELSE 'credit' END
    AND instr(' ' || v.memo || ' ', ' ' || i.payment_intent || ' ')>0))`
const MISSING = `${UNRECORDED} AND (s.payout_bank_account_id IS NOT NULL OR NOT ${NAMED})`

/** The first day of a waiting sale, refund or dispute that can still be booked. */
export async function waitingSince(db: D1Database): Promise<string | null> {
  return (await one(db, `SELECT MIN(i.event_date) AS day ${UNRECORDED} ${SALES} AND NOT ${LOCKED}`))?.day ?? null
}

/** For the batch that locks a month: no sale arrived after its checks. With booking on, the clearing guard says so. */
export const noneWaiting = (start: string, end: string) =>
  guard(`NOT EXISTS (SELECT 1 ${MISSING} ${SALES} AND s.payout_bank_account_id IS NULL AND i.event_date BETWEEN ? AND ?)`, start, end)

const total = (rows: Data[], kind: string) => {
  const own = rows.filter(r => r.kind === kind)
  return { count: own.length, amount: own.reduce((sum, r) => sum + r.amount_cents, 0) }
}

/** What waits, or null when no card sale does. `period` keeps one month. */
export async function waitingSales(db: D1Database, period?: { start: string; end: string }): Promise<Data | null> {
  const rows = await all(db, `SELECT i.*, ${KIND} AS kind, ${LOCKED} AS locked ${MISSING} ORDER BY i.event_date, i.id`)
  const dated = period ? rows.filter(r => r.event_date >= period.start && r.event_date <= period.end) : rows
  const selling = dated.filter(r => ['sale', 'refund', 'dispute'].includes(r.kind)), usd = selling.filter(r => r.currency === 'usd')
  const s = await one(db, 'SELECT payout_bank_account_id, payouts_from, payouts_synced_at, payouts_error FROM pt_stripe WHERE id=1')
  // With booking on, a held payout may be one somebody already typed in.
  const items = dated.filter(r => r.currency === 'usd' && (r.kind !== 'payout' || s?.payout_bank_account_id && r.reason))
  const asked = (r: Data) => r.kind === 'payout' || r.reason.startsWith('May already be recorded as')
  if (!s || !selling.length && !(s.payout_bank_account_id && items.some(asked))) return null
  const open = usd.filter(r => !r.locked)
  return {
    booking: s.payout_bank_account_id ? 'on' : 'off', from: s.payouts_from,
    since: open[0]?.event_date ?? usd[0]?.event_date ?? selling[0]?.event_date ?? items[0].event_date,
    sales: total(usd, 'sale'), refunds: total(usd, 'refund'), disputes: total(usd, 'dispute'),
    fees: items.filter(r => r.kind !== 'payout').reduce((sum, r) => sum + r.amount_cents - r.net_cents - (r.kind === 'other' ? r.amount_cents : 0), 0),
    inLockedMonths: usd.length - open.length, otherCurrency: selling.length - usd.length,
    tax: 'unknown', readAt: s.payouts_synced_at, readError: s.payouts_error, items,
  }
}

/** The same, with the entries that may already record each item. */
export async function waitingItems(db: D1Database, period?: { start: string; end: string }): Promise<Data | null> {
  const waiting = await waitingSales(db, period)
  if (!waiting) return null
  const s = (await stripeSettings(db))!
  const items = []
  for (const r of waiting.items) items.push({ id: r.id, kind: r.kind, type: r.type, date: r.event_date, amount: r.amount_cents, fee: r.fee_cents, net: r.net_cents,
    reason: waiting.booking === 'on' ? r.reason : '', lookalikes: await lookalikes(db, s, r) })
  return { ...waiting, items }
}

/** One plain sentence: how many, how much and since when. */
export function waitingText(w: Data, money?: (cents: number) => string) {
  const part = (group: Data, one: string, many = one + 's') => group.count ? [`${group.count} ${group.count === 1 ? one : many}${money ? ' of ' + money(Math.abs(group.amount)) : ''}`] : []
  const parts = [...part(w.sales, 'card sale'), ...part(w.refunds, 'refund'), ...part(w.disputes, 'dispute')]
  const listed = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts.at(-1) : parts[0] ?? 'Some Stripe activity'
  return `${listed} since ${w.since} ${w.sales.count + w.refunds.count + w.disputes.count === 1 ? 'is' : 'are'} not in the books.`
}

const pantryOwned = (bt: Data) => {
  const metadata = sourceOf(bt)?.metadata
  return !!(metadata?.pantry_invoice || metadata?.pantry_terminal || metadata?.pantry_refund)
}

/** Keep money an event showed, so it counts before the next full read. */
export async function noteUnbooked(db: D1Database, account: string, timeZone: string, balances: Data[]) {
  const scan = 'event:' + uid()
  for (const bt of balances) if (!pantryOwned(bt)) await observe(db, account, timeZone, bt, scan)
}

/** While booking is off, read what Stripe holds since the books began. Nothing posts. */
export async function readUnbooked(env: Bindings, db: D1Database) {
  const claim = await db.prepare('UPDATE pt_stripe SET payouts_claim_until = ? WHERE id = 1 AND payout_bank_account_id IS NULL AND (payouts_claim_until IS NULL OR payouts_claim_until < ?)')
    .bind(new Date(Date.now() + 5 * 60_000).toISOString(), now()).run()
  if (claim.meta.changes !== 1) return
  let error = ''
  try {
    const s = (await stripeSettings(db))!, { books_start: start } = (await one(db, 'SELECT books_start FROM pt_entity WHERE id=1'))!
    // The books' first day starts up to 14 hours before it does in UTC. What is read too early is dated before the start and not counted.
    const read = await listAll(await unseal(env, s.key_sealed), '/balance_transactions', { expand: ['data.source'], created: { gte: Math.floor(Date.parse(start + 'T00:00:00Z') / 1000) - 14 * 3600 } })
    const scan = uid(), timeZone = await savedZone(db)
    for (const bt of read.items) if (!pantryOwned(bt)) await observe(db, s.account_id, timeZone, bt, scan)
    error = read.reason
  } catch (e) {
    error = e instanceof Fault ? e.message : 'Stripe activity could not be read.'
    if (!(e instanceof Fault)) console.error('Pantry could not read Stripe activity:', e)
  }
  // The owner may have switched booking on meanwhile; that read keeps its own outcome.
  await run(db, [q('UPDATE pt_stripe SET payouts_claim_until = NULL WHERE id = 1'),
    q('UPDATE pt_stripe SET payouts_synced_at = ?, payouts_error = ? WHERE id = 1 AND payout_bank_account_id IS NULL', now(), error)])
}
