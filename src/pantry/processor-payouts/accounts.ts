// Money a processor holds between the sale and the bank. Each processor has one
// clearing account, opened with its first payout and registered beside the
// provider comparisons under its own key. It has no bank statement: what it
// holds is the payout lines still waiting for their sale, refund or bill.
import { who, type Actor } from '../access'
import { accountInsert } from '../accounts'
import { addDays, now, uid, type Data } from '../core'
import { all, audit, one, q, type Sql } from '../db'
import { nextCode } from '../stripe'

const KEY = 'payouts:'
export const processorKey = (provider: string) => KEY + provider
const titled = (provider: string) => provider.replace(/(^|\s)\S/g, c => c.toUpperCase())
const DISPUTES = 'Disputed payments'

export type Clearing = { bankAccountId: string; ledgerId: string; name: string; disputesId: string }
export async function clearingAccounts(db: D1Database, actor: Actor, provider: string, firstDay: string): Promise<Clearing & { statements: Sql[] }> {
  const held = await one(db, `SELECT b.id, b.account_id, a.name FROM pt_stripe_clearing_snapshot s JOIN pt_bank_accounts b ON b.account_id = s.ledger_account_id
    JOIN pt_accounts a ON a.id = b.account_id WHERE s.account_id = ?`, processorKey(provider))
  const disputes = await one(db, "SELECT id FROM pt_accounts WHERE name = ? AND type = 'asset' AND active = 1", DISPUTES)
  const statements: Sql[] = [], clearing = { bankAccountId: held?.id ?? uid(), ledgerId: held?.account_id ?? uid(), name: held?.name ?? titled(provider) + ' payouts', disputesId: disputes?.id ?? uid() }
  if (!held) {
    const account = { code: await nextCode(db, 1050), name: clearing.name, type: 'asset', subtype: 'bank', description: `Money ${titled(provider)} holds between a sale and the bank. Payout lines without a sale wait here.` }
    statements.push(accountInsert(clearing.ledgerId, account),
      q('INSERT INTO pt_bank_accounts (id, name, account_id, institution, number_last4, routing, opening_date, opening_cents, revision) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)', clearing.bankAccountId, clearing.name, clearing.ledgerId, titled(provider), '0000', '', addDays(firstDay, -1), uid()),
      q("INSERT INTO pt_stripe_clearing_snapshot (account_id, observed_at, provider_cents, complete, reason, scan_id, ledger_account_id, account_name) VALUES (?, ?, NULL, 0, '', ?, ?, ?)", processorKey(provider), now(), uid(), clearing.ledgerId, clearing.name),
      audit(who(actor), 'account.create', 'account', clearing.ledgerId, account))
  }
  if (!disputes) {
    const account = { code: await nextCode(db, 1250), name: DISPUTES, type: 'asset', subtype: 'other', description: 'Money a processor took back while a customer’s dispute is open' }
    statements.push(accountInsert(clearing.disputesId, account), audit(who(actor), 'account.create', 'account', clearing.disputesId, account))
  }
  return { ...clearing, statements }
}

/** Ledger accounts that clear payouts. They are reconciled line by line, never against a statement. */
export const clearingLedgers = `SELECT ledger_account_id FROM pt_stripe_clearing_snapshot WHERE account_id LIKE '${KEY}%'`

/** An entry the payout tools made that a dated reversal may take back: the money reaching the bank, an open dispute, or a line settled to an account. */
export const payoutEntry = (db: D1Database, entryId: string) => one(db, `SELECT 1 FROM pt_stripe_clearing_items WHERE account_id LIKE '${KEY}%' AND entry_id = ?1 AND type <> 'dispute_won' AND (status = 'posted' OR fee_entry_id = entry_id)
  UNION ALL SELECT 1 FROM pt_stripe_payouts p WHERE p.entry_id = ?1 AND p.id IN (SELECT payout_id FROM pt_stripe_clearing_items WHERE account_id LIKE '${KEY}%') LIMIT 1`, entryId)

/** What the close shows about payouts. Waiting lines are named and never hold up the month. */
export async function payoutsCheck(db: D1Database, end: string, money: (cents: number) => string) {
  const accounts = await all(db, `SELECT s.account_name AS name, COALESCE((SELECT SUM(l.debit_cents - l.credit_cents) FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
    WHERE l.account_id = s.ledger_account_id AND e.status = 'posted' AND e.entry_date <= ?), 0) AS balance FROM pt_stripe_clearing_snapshot s JOIN pt_bank_accounts b ON b.account_id = s.ledger_account_id WHERE s.account_id LIKE '${KEY}%' AND b.opening_date < ? ORDER BY s.account_name`, end, end)
  // A month before the first payout keeps the evidence it was reviewed with.
  if (!accounts.length) return null
  // A waiting line belongs to its event day even after the payout reaches the bank.
  const waiting = await all(db, `SELECT i.id, i.type, i.event_date, i.amount_cents, CASE i.status WHEN 'held' THEN i.reason ELSE 'its entry was reversed' END AS reason
    FROM pt_stripe_clearing_items i LEFT JOIN pt_journal_entries e ON e.id = i.entry_id
    WHERE i.account_id LIKE '${KEY}%' AND (i.status = 'held' OR e.reversed_by_id IS NOT NULL) AND i.event_date <= ? ORDER BY i.event_date, i.id`, end)
  return { key: 'payouts', title: 'Card payouts explained', ok: true,
    items: waiting.map((w: Data) => ({ kind: 'payout-line', id: w.id, label: `${w.type} ${w.id} · ${money(w.amount_cents)} · ${w.reason}`, date: w.event_date, amount_cents: w.amount_cents })),
    detail: `${accounts.map(a => `${a.name} holds ${money(a.balance)}`).join('; ')}. ${waiting.length ? `${waiting.length} payout ${waiting.length === 1 ? 'line waits' : 'lines wait'} for a sale, refund or bill and ${waiting.length === 1 ? 'does' : 'do'} not hold up the close.` : 'Every payout line is matched.'}` }
}
