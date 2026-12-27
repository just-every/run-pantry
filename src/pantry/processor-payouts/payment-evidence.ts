// Credit refunds use only money applied to their parent invoice. Keep each
// receipt separate, including when this payout is still being planned.
import { all } from '../db'
import type { Sale } from './match'
import { ofSeller, refundIdentity } from './refund-identity'
import { plain } from './shape'

type Identity = ReturnType<typeof refundIdentity>
export type Receipt = { id: string; applied: number; identity: Identity }
export type Returned = { id: string; amount: number; identity: Identity }

export async function readPayments(db: D1Database, invoiceIds: string) {
  const [receipts, refunds] = await Promise.all([
    all(db, `SELECT p.id, p.payment_date, i.id AS invoice_id,
      (SELECT COALESCE(SUM(a.amount_cents), 0) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id
        AND a.target_kind = 'invoice' AND a.target_id = i.id AND a.voided_by IS NULL) AS applied,
      p.amount_cents - (SELECT COALESCE(SUM(a.amount_cents), 0) FROM pt_allocations a WHERE a.source_kind = 'payment' AND a.source_id = p.id AND a.voided_by IS NULL) AS extra,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM pt_customer_refunds WHERE source_kind = 'payment' AND source_id = p.id AND status IN ('approved','pending','succeeded')) AS returned,
      (SELECT json_group_array(x.ref) FROM (SELECT p.reference AS ref
        UNION SELECT source_id FROM pt_stripe_clearing_items WHERE entry_id = p.journal_id
        UNION SELECT payment_intent FROM pt_stripe_clearing_items WHERE entry_id = p.journal_id
        UNION SELECT payment_intent FROM pt_stripe_payments WHERE payment_id = p.id) x WHERE x.ref IS NOT NULL) AS refs
      FROM pt_payments p JOIN json_each(?) t JOIN pt_invoices i ON i.id = t.value
      WHERE p.direction = 'received' AND p.reversal_id IS NULL AND p.customer_deposit_id IS NULL AND p.contact_id = i.customer_id
        AND (applied > 0 OR substr(p.memo, -length(' for ' || i.number)) = ' for ' || i.number)`, invoiceIds),
    all(db, `SELECT c.credit_for AS invoice_id, r.id, r.amount_cents, r.payment_intent, r.provider_account,
        l.payment_intent AS intent, l.source_id
      FROM pt_customer_refunds r JOIN pt_invoices c ON c.id = r.source_id
      LEFT JOIN pt_stripe_clearing_items l ON l.entry_id = r.journal_id AND l.type IN ('refund','payment_refund')
      WHERE r.source_kind = 'credit' AND r.status IN ('approved','pending','succeeded') AND c.credit_for IN (SELECT value FROM json_each(?1))
      UNION ALL SELECT invoice_id, id, amount_cents, NULL, NULL, NULL, NULL FROM pt_invoice_refunds
        WHERE status IN ('approved','recorded') AND invoice_id IN (SELECT value FROM json_each(?1))`, invoiceIds),
  ])
  return (invoiceId: string) => {
    const paid = receipts.filter(p => p.invoice_id === invoiceId)
    const payments: Receipt[] = paid.map(p => ({ id: p.id, applied: p.applied, identity: refundIdentity(JSON.parse(p.refs)) }))
    const returned: Returned[] = refunds.filter(r => r.invoice_id === invoiceId).map(r => {
      const identity = refundIdentity([r.payment_intent, r.intent, r.source_id].filter(Boolean))
      return { id: r.id, amount: r.amount_cents, identity: { ...identity, account: identity.account ?? r.provider_account ?? undefined } }
    })
    return { payments, returned,
      returnable: payments.reduce((n, p) => n + p.applied, 0) - returned.reduce((n, r) => n + r.amount, 0),
      extra: paid.reduce((n, p) => n + p.extra, 0),
      onAccount: paid.filter(p => p.extra > p.returned).map(p => ({ paymentId: p.id, date: p.payment_date, left: p.extra - p.returned })) }
  }
}

export function matchingPayments(sale: Sale, { intent, account }: Identity) {
  return ofSeller(sale.payments.filter(p => !intent || p.identity.intent?.local === intent.local), p => p.identity.account, account)
}

/** An earlier refund with no known payment might have used this receipt. It
 *  cannot safely be assigned to a different instalment to make this one fit. */
export function paymentLimit(sale: Sale, identity: Identity, amount: number, existing?: string) {
  const fits = matchingPayments(sale, identity).filter(p => p.applied > 0)
  if (!fits.length) return `Missing the original payment${identity.intent ? ' ' + identity.intent.full : ''} for ${sale.number}.`
  if (fits.length !== 1 || fits[0].identity.conflict) return `Check which payment of ${sale.number} this refund belongs to.`
  const paid = fits[0], account = paid.identity.account ?? identity.account
  if (paid.applied === sale.total && sale.shop?.payment && paid.identity.intent && sale.shop.payment.local !== paid.identity.intent.local)
    return `The shop and the receipt name different payments for ${sale.number}.`
  const possible = sale.returned.filter(r => r.id !== existing && (r.identity.conflict ||
    (!r.identity.intent || !paid.identity.intent || r.identity.intent.local === paid.identity.intent.local)
    && (!r.identity.account || !account || r.identity.account === account)))
  const left = paid.applied - possible.reduce((n, r) => n + r.amount, 0)
  if (left < amount) return `The payment ${paid.identity.intent?.full ?? paid.id} for ${sale.number} has only ${plain(Math.max(0, left))} available for this refund.`
}
