// What a refund returns, to whom and from which payment. A person's draft and a
// signed bookkeeper's refund are planned and written the same way.
import { now, cents, date, requireThat, text, uid, type Data } from '../core'
import { assertOpen, one, q } from '../db'
import type { Context } from '../context'
import { stripeSettings } from '../stripe'
import { stripeCall, unseal } from '../stripe-api'
import { refundSource, RESERVED } from './store'

type Books = Pick<Context, 'db' | 'env'>

export async function refundPlan(c: Books, b: Data) {
  const kind = text(b.sourceKind, 'Refund source'); requireThat(['payment','credit'].includes(kind), 'Choose a payment or credit')
  const sourceId = text(b.sourceId, 'Refund source'), source = await refundSource(c.db, kind, sourceId)
  const amount = cents(b.amount, 'Refund amount'), day = date(b.date, 'Refund date'), reason = text(b.reason, 'Refund reason', 500)
  requireThat(amount <= source.available, 'Refund exceeds the available customer balance', 409)
  requireThat(day >= (source.row.payment_date ?? source.row.issue_date), 'Refund on or after the source date')
  await assertOpen(c.db, day)
  const method = text(b.method, 'Refund method'); requireThat(['recorded','stripe'].includes(method), 'Record an outside refund or refund through Stripe')
  const paymentId: string | null = kind === 'payment' ? sourceId : b.paymentId ? text(b.paymentId, 'Original Stripe payment') : null
  let paymentIntent: string | null = null
  let bankId = text(b.bankAccountId, 'Refund bank account'), providerAccount: string | null = null
  if (method === 'stripe') {
    const payment = await one(c.db, "SELECT s.*,p.contact_id FROM pt_stripe_payments s JOIN pt_payments p ON p.id=s.payment_id WHERE s.payment_id=? AND s.status='succeeded' AND p.reversal_id IS NULL", paymentId)
    const stripe = await stripeSettings(c.db); requireThat(stripe, 'Connect Stripe first', 409)
    if (payment) {
      requireThat(payment.contact_id === source.row.customer_id, 'Choose this customer’s successful original Stripe payment', 409)
      paymentIntent = payment.payment_intent
    } else {
      const original = await one(c.db, "SELECT * FROM pt_payments WHERE id=? AND direction='received' AND reversal_id IS NULL", paymentId)
      requireThat(original && original.contact_id === source.row.customer_id, 'Choose this customer’s original payment', 409)
      const intent = await stripeCall(await unseal(c.env,stripe.key_sealed),'GET',`/payment_intents/${encodeURIComponent(original.reference)}`)
      requireThat(intent.status === 'succeeded' && intent.currency === 'usd' && intent.amount_received === original.amount_cents && intent.metadata?.pantry_invoice && await one(c.db, "SELECT 1 FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_kind='invoice' AND target_id=?", original.id, intent.metadata.pantry_invoice), 'Stripe must confirm the exact recorded payment and its invoice', 409)
      paymentIntent = intent.id
    }
    if (kind === 'credit') requireThat(await one(c.db, "SELECT 1 FROM pt_allocations WHERE source_kind='payment' AND source_id=? AND target_id=?", paymentId, source.row.credit_for), 'Refund the payment for the credited invoice', 409)
    bankId = stripe.bank_account_id; providerAccount = stripe.account_id
  }
  const bank = await one(c.db, 'SELECT b.id FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id WHERE b.id=? AND a.active=1 AND a.type=\'asset\'', bankId)
  requireThat(bank, 'Choose an active bank account')
  return { kind, sourceId, customerId: source.row.customer_id as string, invoiceId: (kind === 'credit' ? source.row.credit_for : null) as string | null,
    paymentId, amount, day, bankId, method, reason, providerAccount, paymentIntent }
}
export type RefundPlan = Awaited<ReturnType<typeof refundPlan>>

export const draftRefund = (id: string, plan: RefundPlan, by: string) =>
  q("INSERT INTO pt_customer_refunds(id,source_kind,source_id,customer_id,invoice_id,payment_id,amount_cents,refund_date,bank_account_id,method,reason,status,revision,prepared_by,provider_account,payment_intent,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?,?,?)",
    id, plan.kind, plan.sourceId, plan.customerId, plan.invoiceId, plan.paymentId, plan.amount, plan.day, plan.bankId, plan.method, plan.reason, uid(), by, plan.providerAccount, plan.paymentIntent, now(), now())

/** The Stripe payment for a credited invoice that can still return `amount`. */
export async function creditPayment(db: D1Database, creditId: string, amount: number) {
  return one(db, `SELECT p.id FROM pt_allocations a JOIN pt_invoices c ON c.id=? AND a.target_kind='invoice' AND a.target_id=c.credit_for
    JOIN pt_payments p ON a.source_kind='payment' AND p.id=a.source_id AND p.reversal_id IS NULL
    LEFT JOIN pt_stripe_payments s ON s.payment_id=p.id
    WHERE a.voided_by IS NULL AND (s.status='succeeded' OR s.id IS NULL AND p.bank_account_id=(SELECT bank_account_id FROM pt_stripe WHERE id=1))
      AND p.amount_cents-COALESCE((SELECT SUM(r.amount_cents) FROM pt_customer_refunds r WHERE r.payment_id=p.id AND r.status IN ${RESERVED}),0)>=?
    ORDER BY p.payment_date,p.id LIMIT 1`, creditId, amount)
}

/** Stripe's own record of the payment, so a refund made there or a dispute counts before its event arrives. */
export async function assertReturnable(c: Books, plan: RefundPlan) {
  const stripe = (await stripeSettings(c.db))!
  const intent = await stripeCall(await unseal(c.env, stripe.key_sealed), 'GET', `/payment_intents/${encodeURIComponent(plan.paymentIntent!)}`, { expand: ['latest_charge'] })
  const charge = intent.latest_charge
  requireThat(charge && Number.isSafeInteger(charge.amount) && Number.isSafeInteger(charge.amount_refunded), 'Stripe did not return the original charge', 409)
  requireThat(!charge.disputed, 'The customer’s bank is disputing this payment', 409)
  const known = Number((await one(c.db, `SELECT COALESCE(SUM(amount_cents),0) AS n FROM pt_customer_refunds WHERE payment_id=? AND method='stripe' AND status IN ${RESERVED}`, plan.paymentId))!.n)
  requireThat(charge.amount_refunded <= known, 'Stripe holds a refund of this payment that is not in the books yet', 409)
  requireThat(plan.amount <= charge.amount - known, 'Refund exceeds what is left of the original payment', 409)
}
