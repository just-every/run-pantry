import { guard, one, PERIOD_LOCKED_MESSAGE } from '../db'

export const STRIPE_DISPUTE_FEE_ACTION = 'stripe-dispute-fee'
export const STRIPE_CLEARING_AGENT = 'pantry:stripe-clearing'
const DISPUTE_FEE_REVIEW = 'Stripe dispute fee is awaiting review.'

export const clearingLedgerTotal = (account: string) => `SELECT COALESCE(SUM(l.debit_cents - l.credit_cents), 0)
  FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
  WHERE l.account_id = ${account} AND e.status = 'posted'`

type Evidence = {
  id: string; sourceId: string | null; date: string; type: string; amountCents: number
  providerAccount: string; clearingAccountId: string; feeAccountId: string
  ledgerCents: number; providerCents: number; observedAt: string; revision: string
}

// The same comparison runs when offering, preparing and committing a correction.
// A fresh scan with identical evidence keeps the proposal current.
const evidence = `SELECT i.id, i.source_id AS sourceId, i.event_date AS date, i.type, -i.net_cents AS amountCents,
    s.account_id AS providerAccount, b.account_id AS clearingAccountId, s.fee_account_id AS feeAccountId,
    x.provider_cents - i.net_cents AS ledgerCents, x.provider_cents AS providerCents, x.observed_at AS observedAt,
    json_array(s.account_id, i.id, i.type, i.source_id, i.event_date, i.amount_cents, i.fee_cents, i.net_cents,
      x.provider_cents, b.account_id, s.fee_account_id) AS revision
  FROM pt_stripe s JOIN pt_bank_accounts b ON b.id = s.bank_account_id
  JOIN pt_stripe_clearing_snapshot x ON x.account_id = s.account_id AND x.ledger_account_id = b.account_id
  JOIN pt_stripe_clearing_items i ON i.account_id = x.account_id AND i.seen_scan = x.scan_id
  JOIN pt_accounts a ON a.id = s.fee_account_id AND a.active = 1 AND a.type = 'expense'
  WHERE s.id = 1 AND s.payout_bank_account_id IS NOT NULL AND s.payouts_error = ''
    AND s.payouts_claim_until IS NULL AND x.complete = 1 AND x.provider_cents IS NOT NULL
    AND x.observed_at >= s.connected_at
    AND i.entry_id IS NULL AND i.fee_entry_id IS NULL AND i.status = 'held' AND i.currency = 'usd'
    AND i.event_date >= s.payouts_from AND i.net_cents < 0 AND i.amount_cents - i.fee_cents = i.net_cents
    AND (i.amount_cents = 0 OR i.fee_cents = 0)
    AND (
      (i.type = 'dispute_fee' AND i.reason IN (?, 'Unsupported Stripe item ' || i.id || ' (dispute_fee); review before posting.'))
      OR (
        (i.type = 'dispute_fee' OR (i.type IN ('stripe_fee', 'fee', 'dispute') AND substr(i.source_id, 1, 3) = 'dp_'
          AND (i.type <> 'dispute' OR i.amount_cents = 0)))
        AND i.reason = ? AND EXISTS (
          SELECT 1 FROM pt_periods p WHERE p.status = 'locked' AND i.event_date BETWEEN p.start_date AND p.end_date)
      )
    )
    AND (${clearingLedgerTotal('b.account_id')}) = x.provider_cents - i.net_cents
    AND NOT EXISTS (SELECT 1 FROM pt_stripe_event_movements m WHERE m.account_id = s.account_id AND m.balance_transaction = i.id)
    AND NOT EXISTS (SELECT 1 FROM pt_customer_refunds r WHERE r.provider_account = s.account_id AND r.provider_id = i.source_id)
    AND NOT EXISTS (SELECT 1 FROM pt_journal_entries e WHERE e.source_kind = 'bank' AND e.source_id = i.id AND e.status = 'posted')
    AND NOT EXISTS (
      SELECT 1 FROM pt_stripe_clearing_items other
      LEFT JOIN pt_journal_entries e ON e.id = other.entry_id
      LEFT JOIN pt_journal_entries f ON f.id = other.fee_entry_id
      WHERE other.account_id = i.account_id AND other.id <> i.id
        AND (other.seen_scan <> x.scan_id OR other.status NOT IN ('posted', 'adopted', 'legacy-covered') OR other.reason <> ''
          OR (other.entry_id IS NOT NULL AND (e.status IS NOT 'posted' OR e.reversed_by_id IS NOT NULL))
          OR (other.fee_entry_id IS NOT NULL AND (f.status IS NOT 'posted' OR f.reversed_by_id IS NOT NULL)))
    )`

export async function disputeFeeEvidence(db: D1Database) {
  return one<Evidence>(db, evidence, DISPUTE_FEE_REVIEW, PERIOD_LOCKED_MESSAGE)
}

export function disputeFeeGuard(id: string, revision: string) {
  return guard(`EXISTS (SELECT 1 FROM (${evidence}) WHERE id = ? AND revision = ?)`, DISPUTE_FEE_REVIEW, PERIOD_LOCKED_MESSAGE, id, revision)
}
