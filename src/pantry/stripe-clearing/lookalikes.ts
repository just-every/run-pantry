// A card sale somebody already recorded: typed as a journal, or as the receipt
// for an invoice. Pantry names such entries and waits. It never books the money
// a second time, or drops it, on a guess.
import { pantry } from '../access'
import type { Data } from '../core'
import { all, one, type Sql } from '../db'
import { clearingLedgers } from '../processor-payouts/accounts'
import { isPayout } from './provider'

const DAYS = 5
export const REFUND_TYPES = "('refund','refund_failure','payment_refund','payment_failure_refund','partial_capture_reversal')"
export const CASE_TYPES = "('dispute','dispute_reversal')"
export const PAYOUT_TYPES = "('payout','payout_cancel','payout_failure','payout_reversal')"

const FROM = 'FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id=e.id JOIN pt_accounts a ON a.id=l.account_id'
/** Posted entries people, agents and tools made, that no Stripe record of Pantry's own uses. */
const TYPED = `e.status='posted' AND e.reversed_by_id IS NULL AND e.reverses_id IS NULL AND e.source_kind IN ('manual','payment','bank') AND e.prepared_by<>'${pantry('stripe').email}'
  AND NOT EXISTS (SELECT 1 FROM pt_stripe_payments x LEFT JOIN pt_payments p ON p.id=x.payment_id WHERE x.fee_entry_id=e.id OR p.journal_id=e.id)
  AND NOT EXISTS (SELECT 1 FROM pt_stripe_event_movements m WHERE m.entry_id=e.id)
  AND NOT EXISTS (SELECT 1 FROM pt_terminal_payments t WHERE t.journal_id=e.id)
  AND NOT EXISTS (SELECT 1 FROM pt_customer_refunds r WHERE r.journal_id=e.id AND r.method='stripe')
  AND NOT EXISTS (SELECT 1 FROM pt_journal_lines z WHERE z.entry_id=e.id AND z.account_id IN (${clearingLedgers}))`
/** A sale may have been typed to any asset. A payout reaches one bank account. */
const money = (bankLedger: string | null): Sql => bankLedger ? { sql: 'a.id=?', params: [bankLedger] } : { sql: "a.type='asset' AND a.subtype<>'receivable'", params: [] }

const payoutLedger = async (db: D1Database, s: Data): Promise<string | null> => s.payout_bank_account_id
  ? (await one(db, 'SELECT account_id FROM pt_bank_accounts WHERE id=?', s.payout_bank_account_id))?.account_id ?? null : null

/** Say whose receipt or refund an entry is, so the person deciding can compare. */
async function described(db: D1Database, entries: Data[]): Promise<Data[]> {
  if (!entries.length) return entries
  const ids = JSON.stringify(entries.map(e => e.id))
  const rows = await all(db, `SELECT p.journal_id AS id, 'receipt' AS record, p.contact_id AS customer_id, c.name AS customer, p.reference,
      (SELECT group_concat(v.number, ', ') FROM pt_allocations x JOIN pt_invoices v ON v.id=x.target_id WHERE x.source_kind='payment' AND x.source_id=p.id AND x.target_kind='invoice' AND x.voided_by IS NULL) AS invoices
    FROM pt_payments p JOIN pt_contacts c ON c.id=p.contact_id WHERE p.direction='received' AND p.journal_id IN (SELECT value FROM json_each(?))
    UNION ALL SELECT r.journal_id, 'refund', r.customer_id, c.name, r.reason, v.number FROM pt_customer_refunds r JOIN pt_contacts c ON c.id=r.customer_id LEFT JOIN pt_invoices v ON v.id=r.invoice_id
    WHERE r.journal_id IN (SELECT value FROM json_each(?))`, ids, ids)
  const known = new Map(rows.map(r => [r.id, r]))
  return entries.map(e => ({ id: e.id, number: e.number, date: e.date, amount: e.amount, record: 'journal', ...known.get(e.id) }))
}

/** Typed entries moving one of these amounts into the company's money within a few days. */
async function entriesLike(db: D1Database, day: string, amounts: number[], itemId: string, bankLedger: string | null) {
  const into = money(bankLedger)
  return described(db, await all(db, `SELECT e.id, e.number, e.entry_date AS date, SUM(l.debit_cents-l.credit_cents) AS amount
    ${FROM} WHERE ${TYPED} AND e.entry_date BETWEEN date(?,?) AND date(?,?) AND ${into.sql}
      AND NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_items i WHERE i.id<>? AND (i.entry_id=e.id OR i.fee_entry_id=e.id))
    GROUP BY e.id HAVING amount IN (SELECT value FROM json_each(?)) ORDER BY e.entry_date, e.number`,
  day, `-${DAYS} days`, day, `+${DAYS} days`, ...into.params ?? [], itemId, JSON.stringify(amounts.filter(Boolean))))
}

/** Entries that may already record this item, by date and by its amount before or after the fee. */
export async function lookalikes(db: D1Database, s: Data, item: Data): Promise<Data[]> {
  if (!item.event_date) return []
  if (!isPayout({ type: item.type })) return entriesLike(db, item.event_date, [item.amount_cents, item.net_cents], item.id, null)
  const bank = await payoutLedger(db, s)
  return bank ? entriesLike(db, item.event_date, [-item.amount_cents], item.id, bank) : []
}

/** Entries that look like this item's fee, typed on its own. */
export const feeLookalikes = (db: D1Database, item: Data) => entriesLike(db, item.event_date, [-item.fee_cents], item.id, null)

export const named = (entries: Data[]) => entries.map(e =>
  `${e.record === 'journal' ? '' : `the ${e.record}${e.invoices ? ` for invoice ${e.invoices}` : ''}, `}entry ${e.number} of ${e.date}`).join('; ')

// Items Pantry booked itself, or that somebody said a typed entry stands for. An
// invoice paid on Pantry's own card page is known for certain and never asked about.
const BOOKED = `i.entry_id IS NOT NULL AND i.currency='usd' AND (i.status='posted' OR EXISTS (SELECT 1 FROM pt_audit d WHERE d.action='stripe.item-same' AND d.subject_kind='stripe-item' AND d.subject_id=i.id))`
const SELLING = `(i.type IN ('charge','payment') OR i.type IN ${REFUND_TYPES} OR i.type IN ${CASE_TYPES})`
const PAYOUT = `i.type IN ${PAYOUT_TYPES}`

/** What was said about the sale a refund returns: `same` is the entry that sale is, `others` the refunds of receipts it is not. */
export async function saleAnswer(db: D1Database, item: Data): Promise<{ sale: Data; same: string | null; others: Set<string> } | null> {
  if (!item.payment_intent || item.amount_cents >= 0) return null
  const sale = await one(db, "SELECT * FROM pt_stripe_clearing_items WHERE account_id=? AND payment_intent=? AND type IN ('charge','payment') AND amount_cents>0", item.account_id, item.payment_intent)
  if (!sale) return null
  const answers = (await all(db, "SELECT action, detail FROM pt_audit WHERE subject_kind='stripe-item' AND subject_id=? AND action IN ('stripe.item-same','stripe.item-separate')", sale.id)).map(a => ({ action: a.action, ...JSON.parse(a.detail) }))
  const others = new Set<string>()
  for (const entry of answers.flatMap(a => a.action === 'stripe.item-separate' ? a.separateFrom : []))
    for (const refund of await refundsOf(db, entry)) others.add(refund.id)
  return { sale, same: answers.some(a => a.action === 'stripe.item-same' && a.entryId === sale.entry_id) ? sale.entry_id : null, others }
}

/** Stripe items the books hold and that a typed entry repeats. An answer, or a reversal, ends each one. */
export async function bookedTwice(db: D1Database, period?: { start: string; end: string }): Promise<Data[]> {
  const s = await one(db, 'SELECT account_id, payout_bank_account_id FROM pt_stripe WHERE id=1')
  if (!s) return []
  const pairs = (kind: string, amount: string, bankLedger: string | null) => {
    const into = money(bankLedger)
    return all(db, `WITH typed AS (SELECT e.id, e.number, e.entry_date AS date, SUM(l.debit_cents-l.credit_cents) AS amount
        ${FROM} WHERE ${TYPED} AND ${into.sql}
          AND NOT EXISTS (SELECT 1 FROM pt_stripe_clearing_items i WHERE i.entry_id=e.id OR i.fee_entry_id=e.id)
          AND NOT EXISTS (SELECT 1 FROM pt_periods p WHERE p.status='locked' AND e.entry_date BETWEEN p.start_date AND p.end_date)
          AND NOT EXISTS (SELECT 1 FROM pt_audit d JOIN pt_stripe_clearing_items i ON i.entry_id=json_extract(d.detail,'$.separateFrom') WHERE d.action='journal.post' AND d.subject_kind='journal' AND d.subject_id=e.id)
        GROUP BY e.id HAVING amount<>0)
      SELECT i.id AS item_id, i.type, i.event_date, i.amount_cents, i.fee_cents, i.net_cents, i.entry_id, i.account_id, i.payment_intent, b.number AS entry_number, t.*
      FROM pt_stripe_clearing_items i JOIN typed t ON ${amount} AND t.date BETWEEN date(i.event_date,'-${DAYS} days') AND date(i.event_date,'+${DAYS} days')
      JOIN pt_journal_entries b ON b.id=i.entry_id AND b.reversed_by_id IS NULL
      WHERE i.account_id=? AND ${BOOKED} AND ${kind}
        AND NOT EXISTS (SELECT 1 FROM pt_audit d, json_each(d.detail,'$.separateFrom') x WHERE d.action='stripe.item-separate' AND d.subject_kind='stripe-item' AND d.subject_id=i.id AND x.value=t.id)
      ORDER BY i.event_date, i.id, t.number`, ...into.params ?? [], s.account_id)
  }
  const bank = await payoutLedger(db, s)
  const rows = [...await pairs(SELLING, '(t.amount=i.amount_cents OR t.amount=i.net_cents)', null), ...bank ? await pairs(PAYOUT, 't.amount=-i.amount_cents', bank) : []]
  const typed = new Map((await described(db, rows)).map(e => [e.id, e])), items = new Map<string, Data>()
  const within = (day: string) => !period || day >= period.start && day <= period.end
  for (const r of rows.filter(r => within(r.date) || within(r.event_date))) {
    if ((await saleAnswer(db, r))?.others.has(r.id)) continue
    const item = items.get(r.item_id) ?? { id: r.item_id, type: r.type, date: r.event_date, amount: r.amount_cents, fee: r.fee_cents, net: r.net_cents, entryId: r.entry_id, entryNumber: r.entry_number, lookalikes: [] }
    item.lookalikes.push(typed.get(r.id))
    items.set(r.item_id, item)
  }
  return [...items.values()]
}

/** Stripe items the books already hold that an entry about to be typed would repeat. */
export async function bookedLike(db: D1Database, day: string, lines: { accountId: string; debit: number; credit: number }[]): Promise<Data[]> {
  const s = await one(db, 'SELECT account_id, payout_bank_account_id FROM pt_stripe WHERE id=1')
  if (!s) return []
  const assets = new Set((await all(db, "SELECT id FROM pt_accounts WHERE type='asset' AND subtype<>'receivable'")).map(a => a.id)), bank = await payoutLedger(db, s)
  const sum = (counts: (id: string) => boolean) => lines.filter(l => counts(l.accountId)).reduce((n, l) => n + l.debit - l.credit, 0)
  const moved = sum(id => assets.has(id)), banked = sum(id => id === bank)
  return all(db, `SELECT i.id, i.type, i.event_date AS date, i.entry_id FROM pt_stripe_clearing_items i JOIN pt_journal_entries b ON b.id=i.entry_id AND b.reversed_by_id IS NULL
    WHERE i.account_id=? AND ${BOOKED} AND i.event_date BETWEEN date(?,'-${DAYS} days') AND date(?,'+${DAYS} days')
      AND (${SELLING} AND ?<>0 AND ? IN (i.amount_cents, i.net_cents) OR ${PAYOUT} AND ?<>0 AND ?=-i.amount_cents) ORDER BY i.event_date, i.id`, s.account_id, day, day, moved, moved, banked, banked)
}

/** Refunds somebody recorded against the invoice this receipt paid. The books' own links say so, not a likeness.
 *  Where several receipts paid the invoice, only a refund that names its receipt counts. */
export async function refundsOf(db: D1Database, receiptEntry: string): Promise<Data[]> {
  return all(db, `SELECT r.journal_id AS id, r.amount_cents AS amount FROM pt_payments p JOIN pt_customer_refunds r ON r.method='recorded' AND r.status='succeeded'
    JOIN pt_journal_entries e ON e.id=r.journal_id AND e.reversed_by_id IS NULL
    WHERE p.journal_id=? AND p.direction='received' AND (r.payment_id=p.id OR r.source_kind='payment' AND r.source_id=p.id
      OR r.payment_id IS NULL AND EXISTS (SELECT 1 FROM pt_allocations x WHERE x.source_kind='payment' AND x.source_id=p.id AND x.target_kind='invoice' AND x.target_id=r.invoice_id AND x.voided_by IS NULL)
        AND 1=(SELECT COUNT(*) FROM pt_allocations x JOIN pt_payments o ON o.id=x.source_id AND o.reversal_id IS NULL WHERE x.source_kind='payment' AND x.target_kind='invoice' AND x.target_id=r.invoice_id AND x.voided_by IS NULL))`, receiptEntry)
}
