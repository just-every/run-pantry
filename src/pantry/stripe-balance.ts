// A billing tool can send a payment or refund before Pantry's own Stripe
// connection hears of it, and keep it in another bank account. While Pantry reads
// Stripe's payouts itself, that money has to pass through the Stripe balance.
import { pantry } from './access'
import { uid, type Data } from './core'
import { one, type Sql } from './db'
import { entryStatements } from './journal'

/** Moves `cents` from the account that holds the record into the Stripe balance. A refund moves the other way, below zero. */
export async function intoStripeBalance(db: D1Database, settings: Data, bankAccountId: string, move: { cents: number; day: string; id: string }): Promise<Sql[]> {
  if (!settings.payout_bank_account_id || bankAccountId === settings.bank_account_id) return []
  const ledger = async (id: string) => (await one(db, 'SELECT account_id FROM pt_bank_accounts WHERE id = ?', id))!.account_id as string
  const [from, to] = await Promise.all([ledger(bankAccountId), ledger(settings.bank_account_id)]), memo = `Stripe balance takes ${move.id}`, value = Math.abs(move.cents), into = move.cents > 0
  return entryStatements({ id: uid(), date: move.day, memo, sourceKind: 'bank', sourceId: move.id, preparedBy: pantry('stripe').email, preparedKind: 'import', lines: [
    { accountId: to, debit: into ? value : 0, credit: into ? 0 : value, memo }, { accountId: from, debit: into ? 0 : value, credit: into ? value : 0, memo }] }, pantry('stripe').email)
}
