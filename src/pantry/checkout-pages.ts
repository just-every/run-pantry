// A Stripe page stays payable for up to a day after a customer opens it. Pantry
// ends it once the invoice no longer owes what the page asks for.
import type { Bindings } from '../auth.server'
import { now, requireThat, type Data } from './core'
import { all, q, run } from './db'
import { stripeSettings } from './stripe'
import { managedInstall, stripeCall, unseal } from './stripe-api'

const page = (id: string) => `/checkout/sessions/${encodeURIComponent(id)}`

const WINDOW_MS = 10 * 60000, TURN_MS = 60000

/** Work a customer's link asks of Stripe, one piece at a time for each `key`, so pressing twice finds the page the first press
 *  opened. Stripe gives the company one allowance for all its customers, so one link may ask 20 times in ten minutes. */
export async function inTurn<T>(db: D1Database, key: string, work: () => Promise<T>): Promise<T> {
  const asked = await db.prepare(`INSERT INTO oa_limits(key,window,count) VALUES(?,?,1)
    ON CONFLICT(key) DO UPDATE SET window=excluded.window,count=CASE WHEN oa_limits.window=excluded.window THEN oa_limits.count+1 ELSE 1 END RETURNING count`).bind(`stripe-link:${key}`, Math.floor(Date.now() / WINDOW_MS)).first<{ count: number }>()
  requireThat(asked!.count <= 20, 'This was tried too many times. Wait ten minutes, then try again', 429)
  return oneAtATime(db, key, work)
}

/** The same turn for the company's own work on an invoice, which no link can use up. */
export async function oneAtATime<T>(db: D1Database, key: string, work: () => Promise<T>): Promise<T> {
  const turn = `stripe-turn:${key}`
  let at = Date.now()
  // A turn left behind by a stopped request is free again after a minute.
  for (let tries = 0; (await db.prepare('INSERT INTO oa_limits(key,window,count) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET window=excluded.window WHERE oa_limits.window<=excluded.window-?').bind(turn, at, TURN_MS).run()).meta.changes !== 1; at = Date.now()) {
    requireThat(++tries < 40, 'An earlier try is still being answered. Wait a minute, then try again', 409)
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  try { return await work() } finally { await db.prepare('DELETE FROM oa_limits WHERE key=? AND window=?').bind(turn, at).run() }
}

/** The address of a Stripe page that is still open, has half an hour left and returns to `back`. */
export function stillOpen(session: Data, back: string) {
  return session.status === 'open' && session.success_url === back && Number(session.expires_at) * 1000 - Date.now() >= 30 * 60000 ? String(session.url) : null
}

/** Refuses when the page can no longer be ended because a customer completed it. */
export async function assertUnpaid(key: string, id: string) {
  const session = await stripeCall(key, 'GET', page(id))
  requireThat(session.status === 'open' || session.status === 'expired', 'A checkout completed; resolve its payment before voiding', 409)
  return session
}

export async function endPage(key: string, id: string) {
  let session = await assertUnpaid(key, id)
  if (session.status === 'open') session = await stripeCall(key, 'POST', page(id) + '/expire')
  requireThat(session.status === 'expired', 'Stripe has not confirmed this checkout expired', 409)
}

/** End pages asking for more than their invoice owes: paid by hand, credited or voided since they opened. A page opened from
 *  a link the company has withdrawn ends too.
 *  A failure is logged and due work tries again. */
export async function endSettledCheckouts(env: Bindings, db: D1Database) {
  try {
    const stale = await all<{ id: string }>(db, `SELECT s.id FROM pt_stripe_payments s JOIN pt_invoices i ON i.id=s.invoice_id
      WHERE s.status='open' AND s.id NOT LIKE 'terminal:%' AND NOT EXISTS(SELECT 1 FROM pt_autopay_attempts t WHERE t.id=s.id)
        AND (i.void_date IS NOT NULL OR i.link_token IS NULL OR s.amount_cents>i.total_cents-COALESCE((SELECT SUM(a.amount_cents) FROM pt_allocations a
          LEFT JOIN pt_payments p ON a.source_kind='payment' AND p.id=a.source_id
          WHERE a.target_kind='invoice' AND a.target_id=i.id AND a.voided_by IS NULL AND (a.source_kind='credit' OR p.reversal_id IS NULL)),0))
      ORDER BY s.created_at LIMIT 20`)
    const settings = stale.length && !managedInstall(env) ? await stripeSettings(db) : null
    if (!settings) return
    const key = await unseal(env, settings.key_sealed)
    for (const { id } of stale) {
      try {
        await endPage(key, id)
        await run(db, [q("UPDATE pt_stripe_payments SET status='expired',updated_at=? WHERE id=? AND status='open'", now(), id)])
      } catch (error) { console.error('A settled invoice still has an open payment page:', error) }
    }
  } catch (error) { console.error('Settled payment pages could not be checked:', error) }
}
