import { pantry } from '../access'
import { moneyText, now, requireThat, uid, type Data } from '../core'
import { all, audit, changed, guard, one, q, run, type Sql } from '../db'
import { releaseAllocations } from '../refunds/release'
import { refundOutcome } from '../refunds/posting'
import { stripeCall } from '../stripe-api'
import { intoStripeBalance } from '../stripe-balance'
import { accountFence, amount, objectId, returnDay, safe, type EventContext } from './provider'
import type { CompleteEvent } from './returns'

const journalOf = '(SELECT journal_id FROM pt_customer_refunds WHERE id=?)'

async function ownership(c: EventContext, outcome: Data, refund: Data): Promise<Sql[]> {
  if (outcome.status !== 'succeeded') return []
  const btId = objectId(outcome.balance_transaction)
  requireThat(btId, 'Stripe refund has no balance transaction yet; compare it again after settlement', 409)
  const bt = await stripeCall(c.key, 'GET', `/balance_transactions/${encodeURIComponent(btId)}`)
  requireThat(bt.currency === 'usd' && bt.amount === -refund.amount_cents, 'Stripe refund balance differs from its USD amount', 409)
  const item = await one(c.db, 'SELECT entry_id FROM pt_stripe_clearing_items WHERE id=? AND entry_id IS NOT NULL', btId)
  requireThat(!item || item.entry_id === refund.journal_id, 'This refund was already imported; reconcile the existing Stripe journal before posting it to the invoice', 409)
  return [guard(`NOT EXISTS(SELECT 1 FROM pt_stripe_clearing_items WHERE id=? AND entry_id IS NOT NULL AND entry_id IS NOT ${journalOf})`, btId, refund.id),
    q(`INSERT INTO pt_stripe_event_movements(account_id,balance_transaction,source_id,kind,amount_cents,refund_id) VALUES(?,?,?,'refund',?,?) ON CONFLICT(account_id,balance_transaction) DO NOTHING`, c.settings.account_id, btId, outcome.id, -refund.amount_cents, refund.id),
    guard('EXISTS(SELECT 1 FROM pt_stripe_event_movements WHERE account_id=? AND balance_transaction=? AND refund_id=? AND amount_cents=?)', c.settings.account_id, btId, refund.id, -refund.amount_cents)]
}

/** The refund of this payment, or of its invoice's credit, recorded before Stripe told Pantry. `told` when a billing tool sent it
 *  or a payout booked it. One a person recorded may be other money of the same amount. */
const recordedRefund = (db: D1Database, row: Data, cents: number, day: string) => one(db, `SELECT * FROM (SELECT r.id,r.bank_account_id,r.refund_date,r.source_kind,
    EXISTS(SELECT 1 FROM pt_audit WHERE action='sales-ledger.record' AND json_extract(detail,'$.recordId')=r.id) OR EXISTS(SELECT 1 FROM pt_stripe_clearing_items i WHERE i.entry_id=r.journal_id AND i.account_id LIKE 'payouts:%') AS told
  FROM pt_customer_refunds r JOIN pt_journal_entries j ON j.id=r.journal_id
  WHERE r.status='succeeded' AND r.method='recorded' AND r.provider_id IS NULL AND j.reversed_by_id IS NULL AND r.amount_cents=?1
    AND (r.source_kind='payment' AND r.source_id=?2 OR r.source_kind='credit' AND r.source_id IN (SELECT id FROM pt_invoices WHERE kind='credit' AND credit_for=?3)))
  ORDER BY told DESC,source_kind='payment' DESC,abs(julianday(refund_date)-julianday(?4)),id LIMIT 1`, cents, row.payment_id, row.invoice_id, day)

const ASKED = 'May already be recorded'
/** What the owner said about one Stripe refund, with the fences and history that commit beside it. */
export type RefundAnswer = { refundId: string; same: boolean; statements: Sql[] }
/** Held events that ask whether a refund somebody recorded is this one. */
export const askedRefunds = (db: D1Database, account: string) => all(db, `SELECT id,object_id FROM pt_stripe_events WHERE account_id=? AND status='held' AND reason LIKE '${ASKED}%' ORDER BY type LIKE 'refund.%' DESC,provider_created,id`, account)

/** Provider-side refunds are recorded facts. This path never asks Stripe to move money. False when no Pantry record explains the refund. */
export async function recordRefund(c: EventContext & { answer?: RefundAnswer }, row: Data | null, charge: Data, outcome: Data, completeStatements: (sessionId?: string) => Sql[], finish: CompleteEvent): Promise<boolean> {
  const cents = amount(outcome.amount), intent = objectId(charge.payment_intent)
  requireThat(outcome.currency === 'usd' && objectId(outcome.charge) === charge.id && (!outcome.payment_intent || objectId(outcome.payment_intent) === intent), 'Stripe refund does not match its charge', 409)
  const metadataId = outcome.metadata?.pantry_refund
  let refund = await one(c.db, 'SELECT * FROM pt_customer_refunds WHERE provider_id=? OR id=?', outcome.id, String(metadataId ?? ''))
  if (metadataId) requireThat(refund && refund.id === metadataId, 'Stripe refund names an unknown Pantry refund; reconcile its identity', 409)
  if (refund) {
    requireThat(refund.method === 'stripe' && refund.provider_account === c.settings.account_id && refund.payment_intent === intent && (!refund.provider_id || refund.provider_id === outcome.id) && refund.amount_cents === cents, 'Stripe refund differs from its retained Pantry instruction', 409)
    if (row) requireThat(refund.payment_id === row.payment_id, 'Stripe refund belongs to a different original receipt', 409)
  } else {
    if (!row) return false
    requireThat(row.payment_id && row.status !== 'returned', 'Stripe refund is waiting for its successful invoice receipt', 409)
    const payment = await one(c.db, 'SELECT * FROM pt_payments WHERE id=?', row.payment_id)
    requireThat(payment && !payment.reversal_id && cents <= payment.amount_cents, 'Stripe refund source is no longer an unreversed customer payment', 409)
    const id = uid(), day = returnDay(c, outcome.created, payment.payment_date), reason = `Refund issued in Stripe: ${safe(outcome.reason ?? 'provider refund')}`
    const recorded = ['failed', 'canceled'].includes(outcome.status) ? null : await recordedRefund(c.db, row, cents, day)
    if (recorded) requireThat(outcome.status === 'succeeded', 'The books already hold a refund like this one and Stripe has not finished it; compare it again after settlement', 409)
    const answer = c.answer?.refundId === outcome.id ? c.answer : null
    if (recorded && !recorded.told) requireThat(answer, `${ASKED}: a refund of ${moneyText(cents)} for invoice ${(await one(c.db, 'SELECT number FROM pt_invoices WHERE id=?', row.invoice_id))!.number} is in the books on ${recorded.refund_date}. The owner says under Online payments (Stripe) whether Stripe refund ${outcome.id} is that one or another`, 409)
    const told = recorded?.told || answer?.same ? recorded : null
    if (told) {
      await run(c.db, [...answer?.statements ?? [], accountFence(c), q(`UPDATE pt_customer_refunds SET method='stripe',provider_account=?,provider_id=?,provider_status=?,provider_created=?,payment_intent=?,payment_id=?,updated_at=? WHERE id=? AND provider_id IS NULL`, c.settings.account_id, outcome.id, outcome.status, outcome.created, intent, row.payment_id, now(), told.id), changed(),
        ...await intoStripeBalance(c.db, c.settings, told.bank_account_id, { cents: -cents, day, id: outcome.id }),
        audit(pantry('stripe'), 'stripe.refund-observed', 'invoice', row.invoice_id, { refundId: told.id, providerId: outcome.id, amount: cents })])
    } else await run(c.db, [...answer?.statements ?? [], accountFence(c), q(`INSERT INTO pt_customer_refunds(id,source_kind,source_id,customer_id,invoice_id,payment_id,amount_cents,refund_date,bank_account_id,method,reason,status,revision,prepared_by,approved_by,provider_account,provider_id,provider_status,provider_created,payment_intent,created_at,updated_at)
      VALUES(?,'payment',?,?,?,?,?,?,?,'stripe',?,'pending',?,?,?,?,?,?,?,?,?,?)`, id, row.payment_id, payment.contact_id, row.invoice_id, row.payment_id, cents, day, c.settings.payout_bank_account_id ? c.settings.bank_account_id : payment.bank_account_id, reason, uid(), pantry('stripe').email, pantry('stripe').email, c.settings.account_id, outcome.id, outcome.status, outcome.created, intent, now(), now()),
    audit(pantry('stripe'), 'stripe.refund-observed', 'invoice', row.invoice_id, { refundId: id, providerId: outcome.id, amount: cents })])
    refund = (await one(c.db, 'SELECT * FROM pt_customer_refunds WHERE id=?', told?.id ?? id))!
  }
  const statusWrites: Sql[] = row ? [q(`UPDATE pt_stripe_payments SET refunded_cents=(SELECT COALESCE(SUM(amount_cents),0) FROM pt_customer_refunds WHERE payment_id=? AND status='succeeded')+?,charge_id=?,updated_at=? WHERE id=?`, row.payment_id, outcome.status === 'succeeded' && refund.status !== 'succeeded' ? cents : 0, charge.id, now(), row.id),
    q("UPDATE pt_stripe_payments SET status=CASE WHEN refunded_cents>=amount_cents THEN 'refunded' ELSE status END WHERE id=? AND status NOT IN ('returned','disputed')", row.id)] : []
  if (['succeeded','failed','canceled'].includes(refund.status)) {
    requireThat(refund.status === outcome.status, 'Stripe changed a terminal refund outcome; reconcile the refund and its retained journal', 409)
    await finish([accountFence(c), ...await ownership(c, outcome, refund), ...statusWrites], row?.id)
    return true
  }
  const release = outcome.status === 'succeeded' && refund.source_kind === 'payment' && row ? await releaseAllocations(c.db, pantry('stripe'), row.payment_id, refund, `Stripe refund ${refund.provider_id} removed a counted payment`) : []
  // refundOutcome commits the journal first, these release/ownership/event statements,
  // then its status update. A retry can never expose a refund without its correction.
  const posted = await refundOutcome(c.db, refund.id, outcome, [accountFence(c), ...release, ...await ownership(c, outcome, refund), ...statusWrites, ...completeStatements(row?.id)])
  // A person can finish an approved refund between our read and refundOutcome's
  // read. Its terminal fast path then has no extras to commit; retain our event
  // and ownership without adding the refund amount to the payment twice.
  const marker = await one(c.db, 'SELECT status FROM pt_stripe_events WHERE account_id=? AND id=?', c.settings.account_id, c.event.id)
  if (marker && ['pending','held'].includes(marker.status) && ['succeeded','failed','canceled'].includes(posted.status)) {
    requireThat(posted.status === outcome.status, 'Stripe refund changed while its outcome was being recorded; reconcile its retained journal', 409)
    await finish([accountFence(c), ...await ownership(c, outcome, posted), ...(row ? [q("UPDATE pt_stripe_payments SET refunded_cents=(SELECT COALESCE(SUM(amount_cents),0) FROM pt_customer_refunds WHERE payment_id=? AND status='succeeded') WHERE id=?", row.payment_id, row.id), q("UPDATE pt_stripe_payments SET status='refunded' WHERE id=? AND refunded_cents>=amount_cents AND status NOT IN ('returned','disputed')", row.id)] : [])], row?.id)
  }
  return true
}
