// Asking Stripe to return money, once. When the answer is lost, Pantry looks for
// the refund at Stripe by the ID it sent and never asks again on its own.
import type { Bindings } from '../../auth.server'
import { requireThat, type Data } from '../core'
import { all } from '../db'
import { stripeSettings } from '../stripe'
import { managedInstall, StripeRefusal, stripeCall, unseal } from '../stripe-api'
import { refundOutcome } from './posting'
import { refund } from './store'

/** Stripe's answer. When it refused the request itself, no refund exists. Any other error leaves the outcome unknown. */
export async function askRefund(key: string, row: Data): Promise<Data> {
  try {
    return await stripeCall(key, 'POST', '/refunds',
      { payment_intent: row.payment_intent, amount: row.amount_cents, metadata: { pantry_refund: row.id } }, `pantry-refund-${row.id}`)
  } catch (error) {
    if (error instanceof StripeRefusal && [400, 401, 402, 403, 404].includes(error.http)) return { status: 'failed', amount: row.amount_cents, currency: 'usd' }
    throw error
  }
}

/** What Stripe holds for a refund Pantry asked for, or null when Stripe never received it. */
export async function findRefund(key: string, row: Data): Promise<Data | null> {
  if (row.provider_id) return stripeCall(key, 'GET', `/refunds/${encodeURIComponent(row.provider_id)}`)
  const page = await stripeCall(key, 'GET', '/refunds', { payment_intent: row.payment_intent, limit: 100 })
  requireThat(Array.isArray(page.data) && page.has_more === false, 'Stripe returned an incomplete refund list', 409)
  return page.data.find((r: Data) => r.metadata?.pantry_refund === row.id) ?? null
}

/** Submit a refund whose instruction is already committed. It is never undone here, so nothing here may look like a refusal. */
export async function submitRefund(env: Bindings, db: D1Database, id: string) {
  const row = await refund(db, id)
  try {
    const key = await unseal(env, (await stripeSettings(db))!.key_sealed)
    const outcome = await askRefund(key, row).catch(() => findRefund(key, row))
    if (outcome) await refundOutcome(db, id, outcome)
  } catch (error) { console.error('Refund outcome is not known yet:', error) }
  return refund(db, id)
}

/** Due work: read the outcome of refunds still waiting. This only looks; it never asks Stripe for a refund. */
export async function syncPendingRefunds(env: Bindings, db: D1Database) {
  const stripe = await stripeSettings(db)
  if (!stripe || managedInstall(env)) return
  const waiting = await all(db, "SELECT * FROM pt_customer_refunds WHERE status='pending' AND method='stripe' AND provider_account=? ORDER BY created_at DESC LIMIT 20", stripe.account_id)
  if (!waiting.length) return
  const key = await unseal(env, stripe.key_sealed)
  for (const row of waiting) {
    try {
      const outcome = await findRefund(key, row)
      if (outcome && (outcome.id !== row.provider_id || outcome.status !== row.provider_status)) await refundOutcome(db, row.id, outcome)
    } catch (error) { console.error('Refund outcome could not be read:', error) }
  }
}
