// Stripe payouts transfer money from clearing to the bank. Sales and costs
// are recognized independently at each Stripe balance transaction event.
import type { Bindings } from '../auth.server'
import { authority, who } from './access'
import { date, Fault, now, requireThat, text, uid, moneyText, type Data } from './core'
import { all, audit, changed, one, q, run, type Sql } from './db'
import { accountInsert } from './accounts'
import { nextCode, stripeSettings } from './stripe'
import { managedInstall, unseal } from './stripe-api'
import { type Split } from './payout-split'
import { entryMatch, matchEntry } from './provider-match'
import type { Command, Context } from './context'
import { syncClearing } from './stripe-clearing/sync'
import { bookedTwice } from './stripe-clearing/lookalikes'
import { readUnbooked, waitingItems, waitingSince } from './stripe-clearing/waiting'
import { arrivalDay } from './time-zone'

const EVERY_MS = 6 * 3600_000, LEASE_MS = 5 * 60_000
export const PAYOUTS_MANAGED = 'Stripe payouts are not available yet on RER Managed: managed installs cannot reach Stripe until RER adds a provider relay.'

/** Check the accounts and date. A date never quietly leaves out sales Pantry already told someone about. */
async function bookingPlan(db: D1Database, b: Data) {
  const s = await stripeSettings(db)
  requireThat(s, 'Connect Stripe first', 409)
  const bank = await one(db, 'SELECT * FROM pt_bank_accounts WHERE id = ?', text(b.bankAccountId, 'Bank account payouts land in'))
  requireThat(bank && bank.id !== s.bank_account_id, 'Choose the bank account Stripe pays out to')
  const sales = await one(db, 'SELECT * FROM pt_accounts WHERE id = ?', text(b.salesAccountId, 'Sales account'))
  requireThat(sales && sales.active && sales.type === 'income', 'Choose an income account for sales through Stripe')
  const from = date(b.from, 'Book payouts arriving from'), since = await waitingSince(db), leaveOutEarlier = b.leaveOutEarlier === true
  const opened = (await one(db, 'SELECT MAX(cutover_date) AS day FROM pt_cutovers'))?.day
  requireThat(!opened || from > opened, `The opening balances already count everything up to ${opened}. Start the day after, so no card sale is counted twice.`, 409)
  // A recorded payout Stripe can list is covered line by line. One it cannot list is only kept apart by its date.
  const recorded = await one(db, "SELECT MAX(p.arrival_date) AS day FROM pt_stripe_payouts p WHERE p.id NOT GLOB 'po_*' AND p.id IN (SELECT payout_id FROM pt_stripe_clearing_items WHERE account_id = 'payouts:stripe')")
  requireThat(!recorded?.day || from > recorded.day, `Your agent already recorded Stripe payouts up to ${recorded?.day}. Start the day after, so none is booked twice.`, 409)
  requireThat(!since || from <= since || leaveOutEarlier, `Card sales not in the books start on ${since}. Start on that date or before, or say that earlier sales are left out`, 409)
  return { s, bank, sales, from, since, leaveOutEarlier }
}

async function startBooking(c: Context, b: Data, need: 'owner' | 'post') {
  requireThat(!managedInstall(c.env), PAYOUTS_MANAGED, 409)
  const { s, bank, sales, from, since, leaveOutEarlier } = await bookingPlan(c.db, b)
  const statements: Sql[] = [authority(c.actor, need)]
  let refunds = s.refunds_account_id
  if (!refunds) {
    refunds = uid()
    statements.push(accountInsert(refunds, { code: await nextCode(c.db, 4800), name: 'Refunds and disputes', type: 'income', subtype: 'other', description: 'Customer refunds and lost disputes, which reduce sales' }))
  }
  statements.push(q('UPDATE pt_stripe SET payout_bank_account_id = ?, sales_account_id = ?, refunds_account_id = ?, payouts_from = ?, payouts_synced_at = NULL, revision = ? WHERE id = 1', bank.id, sales.id, refunds, from, uid()), changed(),
    audit(who(c.actor), 'stripe.payouts', 'stripe', '1', { bankAccount: bank.name, sales: `${sales.code} ${sales.name}`, from, ...(leaveOutEarlier ? { leaveOutEarlier, waitingSince: since } : {}) }))
  await run(c.db, statements)
  return { sync: await syncPayouts(c.env, c.db), payouts: await payoutsView(c.env, c.db) }
}

const configure: Command = { need: 'owner', run: (c, b) => startBooking(c, b, 'owner') }

/** What an agent prepared and the owner has not answered. Any later choice by the owner settles it. */
export async function bookingProposal(db: D1Database): Promise<Data | null> {
  const row = await one(db, `SELECT p.detail, p.at FROM pt_audit p JOIN pt_stripe s ON s.id=1 AND json_extract(p.detail,'$.account')=s.account_id
    WHERE p.action='stripe.payouts-proposed' AND NOT EXISTS (SELECT 1 FROM pt_audit o WHERE o.action='stripe.payouts' AND o.rowid>p.rowid) ORDER BY p.rowid DESC LIMIT 1`)
  if (!row) return null
  const { bankAccountId, salesAccountId, from, leaveOutEarlier } = JSON.parse(row.detail)
  return { bankAccountId, salesAccountId, from, leaveOutEarlier, proposedAt: row.at }
}

/** An agent prepares the owner's choice. It takes effect only when a person approved this exact call, or confirms it in Settings. */
export const proposeBooking: Command = { need: 'post', async run(c, b) {
  requireThat(c.actor.kind === 'agent' && 'delegated' in c.actor, 'The owner chooses where Stripe payouts land', 403)
  if (c.actor.business?.approvers.length) { await startBooking(c, b, 'post'); return { booking: 'on' } }
  const plan = await bookingPlan(c.db, b)
  await run(c.db, [authority(c.actor, 'post'), audit(who(c.actor), 'stripe.payouts-proposed', 'stripe', '1',
    { account: plan.s.account_id, bankAccountId: plan.bank.id, salesAccountId: plan.sales.id, from: plan.from, leaveOutEarlier: plan.leaveOutEarlier })])
  return { booking: plan.s.payout_bank_account_id ? 'on, unchanged' : 'off' }
} }

const syncNow: Command = { need: 'record', async run(c) {
  requireThat(!managedInstall(c.env), PAYOUTS_MANAGED, 409)
  const s = await stripeSettings(c.db)
  requireThat(s?.payout_bank_account_id, 'Choose where Stripe payouts land first', 409)
  const sync = await syncPayouts(c.env, c.db)
  requireThat(sync.claimed, 'Payouts are already being read; try again in a minute', 409)
  return { sync, payouts: await payoutsView(c.env, c.db) }
} }

export const payoutCommands: Record<string, Command> = {
  'stripe.payouts': configure,
  'stripe.payouts-sync': syncNow,
}

export const payoutRow = (payout: Data, timeZone: string, split: Split, status: string, reason: string, entryId: string | null) =>
  q(`INSERT INTO pt_stripe_payouts (id, arrival_date, currency, amount_cents, gross_cents, invoiced_cents, fee_cents, refund_cents, charges, refunds, status, reason, entry_id, read_at, clearing_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'clearing')
    ON CONFLICT (id) DO UPDATE SET gross_cents = excluded.gross_cents, invoiced_cents = excluded.invoiced_cents, fee_cents = excluded.fee_cents, refund_cents = excluded.refund_cents, charges = excluded.charges, refunds = excluded.refunds, status = excluded.status, reason = excluded.reason, entry_id = excluded.entry_id, read_at = excluded.read_at, clearing_mode = excluded.clearing_mode
    WHERE pt_stripe_payouts.status <> 'booked'`,
    payout.id, arrivalDay(timeZone, payout.arrival_date), split.currency, split.net, split.gross, split.invoiced, split.fees, split.refunds, split.charges, split.refundCount, status, reason, entryId, now())

/** Read provider activity and paid-payout summaries. One reader at a time. */
export async function syncPayouts(env: Bindings, db: D1Database) {
  const claim = await db.prepare('UPDATE pt_stripe SET payouts_claim_until = ? WHERE id = 1 AND payout_bank_account_id IS NOT NULL AND (payouts_claim_until IS NULL OR payouts_claim_until < ?)').bind(new Date(Date.now() + LEASE_MS).toISOString(), now()).run()
  if (claim.meta.changes !== 1) return { claimed: false }
  const counts = { read: 0, booked: 0, held: 0, matched: 0 }
  let error = ''
  try {
    const s = (await stripeSettings(db))!, key = await unseal(env, s.key_sealed)
    const result = await syncClearing(env, db, s, key)
    Object.assign(counts, { read: result.read, booked: result.booked, held: result.held })
    error = result.error
    counts.matched = await matchPayouts(db)
  } catch (e) {
    error = e instanceof Fault ? e.message : String((e as Error)?.message ?? e)
    if (!(e instanceof Fault)) console.error('Pantry Stripe payouts failed:', e)
  }
  await run(db, [q('UPDATE pt_stripe SET payouts_synced_at = ?, payouts_error = ?, payouts_claim_until = NULL WHERE id = 1', now(), error)])
  return { claimed: true, ...counts, error }
}

/** Booked payouts whose deposit has not been matched yet, matched where one bank line fits. */
export async function matchPayouts(db: D1Database) {
  const s = await one(db, 'SELECT payout_bank_account_id FROM pt_stripe WHERE id = 1')
  if (!s?.payout_bank_account_id) return 0
  const open = await all(db, `SELECT p.id, p.arrival_date, p.amount_cents, p.entry_id FROM pt_stripe_payouts p WHERE p.status = 'booked' AND p.arrival_date >= ?
    AND NOT EXISTS (SELECT 1 FROM pt_journal_lines l JOIN pt_match_postings m ON m.journal_line_id = l.id WHERE l.entry_id = p.entry_id)`, new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10))
  let matched = 0
  for (const p of open) if (await matchEntry(db, { entryId: p.entry_id, bankAccountId: s.payout_bank_account_id, day: p.arrival_date, before: 1, after: 4, hint: /stripe/i, note: `Matched automatically: Stripe payout ${p.id} of ${moneyText(p.amount_cents)}` })) matched++
  return matched
}

/** Due work: every few hours book payouts, or count what waits while booking is off. */
export async function syncDuePayouts(env: Bindings, db: D1Database) {
  if (managedInstall(env)) return
  const s = await one(db, 'SELECT payout_bank_account_id, payouts_synced_at FROM pt_stripe WHERE id = 1')
  if (!s || (s.payouts_synced_at && Date.parse(s.payouts_synced_at) > Date.now() - EVERY_MS)) return
  if (s.payout_bank_account_id) await syncPayouts(env, db)
  else await readUnbooked(env, db)
}

export async function payoutsView(env: Bindings, db: D1Database) {
  if (managedInstall(env)) return { available: false, reason: PAYOUTS_MANAGED }
  const s = await stripeSettings(db)
  if (!s) return { available: false, reason: 'Connect Stripe under Online payments first; payouts are read from the same account.' }
  const names = async (id: string | null) => id ? (await one(db, 'SELECT id, code, name FROM pt_accounts WHERE id = ?', id)) : null
  const bank = s.payout_bank_account_id ? await one(db, 'SELECT id, name, number_last4 FROM pt_bank_accounts WHERE id = ?', s.payout_bank_account_id) : null
  const rows = await all(db, 'SELECT * FROM pt_stripe_payouts ORDER BY arrival_date DESC, id LIMIT 50')
  return {
    available: true, currency: s.settlement_currency, waiting: await waitingItems(db), twice: await bookedTwice(db), proposal: await bookingProposal(db),
    settings: { bank, sales: await names(s.sales_account_id), refunds: await names(s.refunds_account_id), fees: await names(s.fee_account_id), from: s.payouts_from, syncedAt: s.payouts_synced_at, error: s.payouts_error },
    payouts: await Promise.all(rows.map(async r => ({ ...r, match: await entryMatch(db, r.entry_id) }))),
  }
}
