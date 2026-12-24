// One write batch for money a customer paid before any invoice: the bank's own
// amount, a fee it kept, and the whole deposit as a liability until an invoice
// takes it. The page and the agent door both use it.
import { authority, who } from '../access'
import { nativeApprovalAuthority } from '../access-policy/approvals'
import { bankAuthority } from '../access-policy/banks'
import { contact } from '../contacts'
import type { Context } from '../context'
import { METHODS } from '../contractors'
import { cents, date, now, optionalText, requireThat, text, uid, type Data } from '../core'
import { bookCurrency, foreignCurrency, movedRate, rateWords } from '../currency/foreign'
import { assertOpen, audit, guard, one, q, run } from '../db'
import { dimensionRefusal, dimensionTags } from '../dimensions'
import { entryStatements } from '../journal'
import type { FormRecord } from '../repeats'
import { depositCurrencyEvent } from './held'

/** What the customer paid is what the bank shows plus the fee it kept. */
export async function depositMoney(db: D1Database, b: Data) {
  const day = date(b.date), bank = cents(b.amount, 'Deposit amount'), fee = b.fee ? cents(b.fee.amount, 'Bank fee') : 0, book = await bookCurrency(db)
  const currency = foreignCurrency(b.currency, book), home = bank + fee
  requireThat(!!currency === (b.foreignAmount !== undefined), 'Give currency and foreignAmount together, for a deposit paid in another currency')
  if (fee) requireThat(await one(db, "SELECT 1 FROM pt_accounts WHERE id=? AND active=1 AND type='expense' AND subtype='other'", b.fee.accountId), 'Choose an active expense account for the bank fee')
  if (!currency) return { day, bank, fee, home, book, paidIn: null }
  const foreign = cents(b.foreignAmount, 'Foreign amount')
  return { day, bank, fee, home, book, paidIn: { currency, foreign, home, rate: await movedRate(db, currency, day, home, foreign) } }
}

export async function recordDeposit(c: Pick<Context, 'db' | 'actor'>, b: Data, form: FormRecord = {}) {
  const customer = await contact(c.db, text(b.customerId, 'Customer'), 'customer')
  requireThat(customer.active, 'Customer is inactive', 409)
  const { day, bank: received, fee, home, book, paidIn } = await depositMoney(c.db, b), reference = text(b.reference, 'Deposit reference', 80), method = text(b.method, 'Deposit method')
  requireThat((['unrecorded', ...METHODS] as string[]).includes(method), 'Choose a supported payment method')
  await assertOpen(c.db, day)
  const bank = await one(c.db, 'SELECT b.*,a.active,a.type FROM pt_bank_accounts b JOIN pt_accounts a ON a.id=b.account_id WHERE b.id=?', text(b.bankAccountId, 'Bank account'))
  requireThat(bank?.active && bank.type === 'asset', 'Choose an active bank asset account', 409)
  const liability = await one(c.db, "SELECT * FROM pt_accounts WHERE id=? AND type='liability' AND subtype='other' AND active=1", text(b.liabilityAccountId, 'Customer-deposit liability account'))
  requireThat(liability, 'Choose an active other-liability account for customer deposits', 409)
  const tags = dimensionTags(b), refusal = await dimensionRefusal(c.db, [bank.account_id, liability.id], tags)
  requireThat(!refusal, refusal ?? 'Invalid deposit dimensions', 409)
  const id = form.id ?? uid(), journalId = uid(), by = who(c.actor)
  const memo = [optionalText(b.memo, 'Memo', 500), paidIn && `${paidIn.currency} ${b.foreignAmount} at ${rateWords(paidIn.currency, paidIn.rate.value, book)}`].filter(Boolean).join(' · ').slice(0, 500)
  await run(c.db, [authority(c.actor, 'post'), ...nativeApprovalAuthority(c.actor, 'payment', home, 'post'), ...bankAuthority(c.actor, [bank.id], 'post'),
    guard("EXISTS(SELECT 1 FROM pt_accounts WHERE id=? AND active=1 AND type='liability' AND subtype='other')", liability.id),
    ...entryStatements({ id: journalId, date: day, memo: `Advance deposit from ${customer.name}`, sourceKind: 'manual', sourceId: id, preparedBy: c.actor.email, preparedKind: by.business ? 'agent' : 'person', lines: [
      { ...tags, accountId: bank.account_id, debit: received, credit: 0, contactId: customer.id },
      ...(fee ? [{ ...tags, accountId: b.fee.accountId as string, debit: fee, credit: 0, memo: 'Bank fee on the deposit' }] : []),
      { ...tags, accountId: liability.id, debit: 0, credit: home, contactId: customer.id }] }, c.actor.email),
    q('INSERT INTO pt_customer_deposits(id,customer_id,date,amount_cents,bank_account_id,liability_account_id,method,reference,memo,journal_id,revision,recorded_by,created_at)VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', id, customer.id, day, home, bank.id, liability.id, method, reference, memo, journalId, uid(), c.actor.email, now()),
    audit(by, 'customer-deposit.record', 'customer-deposit', id, { ...tags, customerId: customer.id, amount: home, date: day, journalId, ...(form.request ? { request: form.request } : {}) }),
    ...(paidIn ? [depositCurrencyEvent(by, id, paidIn)] : [])])
  return { id, journalId, held: home, paidIn }
}
