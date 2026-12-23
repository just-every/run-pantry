import type { Bindings } from '../../auth.server'
import { Fault, uid, type Data } from '../core'
import { all, one, q, run } from '../db'
import { splitPayout } from '../payout-split'
import { savedZone } from '../settings'
import { stripeCall } from '../stripe-api'
import { payoutRow } from '../payouts'
import { processorKey } from '../processor-payouts/accounts'
import { balanceCents, isPayout, listAll, objectId } from './provider'
import { confirmInvoices, postItem } from './posting'
import { followBooked, FOLLOWS } from './recorded'
import { hold, observe, snapshot } from './store'

/** Payouts already in the books another way, read by an earlier Pantry or recorded by an agent. Their items are covered,
 *  and no immutable entry changes. */
async function coverBooked(db: D1Database, s: Data, key: string, timeZone: string, scan: string, globalIds: Set<string>) {
  const reasons: string[] = []
  // An agent's payout is one Stripe can list: its ID is Stripe's and its lines are filed under payouts.
  for (const payout of await all(db, `SELECT * FROM pt_stripe_payouts p WHERE p.status = 'booked' AND (p.clearing_mode = 'legacy'
      OR p.id GLOB 'po_*' AND p.arrival_date >= ? AND EXISTS (SELECT 1 FROM pt_stripe_clearing_items i WHERE i.payout_id = p.id AND i.account_id = ?))`, s.payouts_from, processorKey('stripe'))) {
    const status = payout.clearing_mode === 'legacy' ? 'legacy-covered' : 'adopted'
    if (!payout.entry_id || !await one(db, "SELECT id FROM pt_journal_entries WHERE id = ? AND status = 'posted'", payout.entry_id)) {
      reasons.push(`Payout ${payout.id}, already booked, has no posted journal entry; review its coverage before importing new sales.`)
      continue
    }
    const list = await listAll(key, '/balance_transactions', { payout: payout.id, expand: ['data.source'] })
    const constituents = list.items.filter(bt => !isPayout(bt))
    if (!list.complete || constituents.reduce((sum, bt) => sum + Number(bt.net), 0) !== payout.amount_cents || constituents.some(bt => bt.currency !== payout.currency)) {
      reasons.push(`Payout ${payout.id}, already booked, has no complete matching constituent inventory; no new sales will be posted until its coverage is known.`)
      continue
    }
    for (const bt of list.items) {
      await observe(db, s.account_id, timeZone, bt, globalIds.has(bt.id) ? scan : `payout-only:${scan}`, payout.id)
      await run(db, [q("UPDATE pt_stripe_clearing_items SET status = ?, entry_id = ?, reason = '' WHERE id = ? AND account_id = ? AND entry_id IS NULL", status, payout.entry_id, bt.id, s.account_id)])
    }
    // Some Stripe responses omit the payout debit from the filtered itemization.
    await run(db, [q("UPDATE pt_stripe_clearing_items SET status = ?, entry_id = ?, reason = '' WHERE payout_id = ? AND account_id = ? AND entry_id IS NULL", status, payout.entry_id, payout.id, s.account_id)])
  }
  return reasons
}

export async function syncClearing(env: Bindings, db: D1Database, s: Data, key: string) {
  const scan = uid(), counts = { read: 0, booked: 0, held: 0 }, reasons: string[] = []
  let provider: number | null = null, complete = false
  try {
    const inventory = await listAll(key, '/balance_transactions', { expand: ['data.source'] })
    const ids = new Set(inventory.items.map(bt => String(bt.id)))
    const timeZone = await savedZone(db)
    for (const bt of inventory.items) await observe(db, s.account_id, timeZone, bt, scan)
    if (!inventory.complete) reasons.push(inventory.reason)
    const legacyReasons = await coverBooked(db, s, key, timeZone, scan, ids)
    reasons.push(...legacyReasons)
    const invoiceErrors = await confirmInvoices(env, db)
    if (invoiceErrors.length) reasons.push(`Checkout sessions ${invoiceErrors.join(', ')} could not be confirmed; review their invoice receipts.`)
    const balance = (await one(db, 'SELECT account_id FROM pt_bank_accounts WHERE id = ?', s.bank_account_id))!
    const bank = (await one(db, 'SELECT account_id FROM pt_bank_accounts WHERE id = ?', s.payout_bank_account_id))!
    if (legacyReasons.length) for (const bt of inventory.items) await hold(db, bt.id, `Waiting to cover payouts already booked: ${legacyReasons.join(' ')}`)
    const records = { left: FOLLOWS }
    if (!legacyReasons.length) for (const bt of [...inventory.items].sort((a, b) => Number(a.created) - Number(b.created))) {
      await postItem(db, s, bt, balance.account_id, bank.account_id, invoiceErrors, [], records)
    }
    await followBooked(db)
    const payouts = await listAll(key, '/payouts', { status: 'paid', arrival_date: { gte: Math.floor(Date.parse(s.payouts_from + 'T00:00:00Z') / 1000) } })
    if (!payouts.complete) reasons.push(payouts.reason)
    const recorded = new Set<string>((await all(db, "SELECT payment_intent FROM pt_stripe_payments WHERE status = 'succeeded'")).map(p => p.payment_intent))
    for (const payout of payouts.items) {
      const prior = await one(db, 'SELECT * FROM pt_stripe_payouts WHERE id = ?', payout.id)
      if (prior?.status === 'booked') continue
      counts.read++
      const items = payout.automatic ? await listAll(key, '/balance_transactions', { payout: payout.id, expand: ['data.source'] }) : { items: [], complete: true, reason: '' }
      if (!items.complete) reasons.push(items.reason)
      for (const bt of items.items) {
        await observe(db, s.account_id, timeZone, bt, ids.has(bt.id) ? scan : `payout-only:${scan}`, payout.id)
        if (!ids.has(bt.id)) await hold(db, bt.id, `Stripe item ${bt.id} appears in payout ${payout.id} but is missing from the independent balance-transaction inventory.`)
      }
      const split = splitPayout(payout, items.items, recorded)
      const payoutBt = inventory.items.find(bt => bt.id === objectId(payout.balance_transaction)) ?? inventory.items.find(bt => isPayout(bt) && objectId(bt.source) === payout.id && bt.type === 'payout')
      const posted = payoutBt ? await one(db, 'SELECT * FROM pt_stripe_clearing_items WHERE id = ?', payoutBt.id) : null
      const reason = !items.complete ? items.reason : split.currency !== 'usd' ? `This payout is in ${split.currency.toUpperCase()}; Pantry keeps US-dollar books.` : !split.ok ? split.reason : !posted ? `Stripe payout balance transaction ${objectId(payout.balance_transaction) ?? payout.id} is missing from the provider inventory.` : !['posted', 'adopted', 'legacy-covered'].includes(posted.status) ? posted.reason || 'The payout transfer is not posted.' : ''
      await run(db, [payoutRow(payout, timeZone, split, reason ? split.currency === 'usd' ? 'held' : 'other-currency' : 'booked', reason, posted?.entry_id ?? null)])
      if (reason) counts.held++; else counts.booked++
    }
    provider = balanceCents(await stripeCall(key, 'GET', '/balance'))
    if (provider === null) reasons.push('Stripe did not return a valid USD available plus pending balance.')
    complete = inventory.complete && payouts.complete && !reasons.length
  } catch (error) {
    reasons.push(error instanceof Fault ? error.message : String((error as Error)?.message ?? error))
  }
  await snapshot(db, s, scan, provider, complete, reasons.join(' '))
  return { ...counts, error: reasons.join(' ') }
}
