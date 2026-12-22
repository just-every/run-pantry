// A completed payment or receipt for one item, in the book currency or not.
import { authority, who } from '../access'
import { currencyDocument, decimal, foreignStanding, moneyOf, settle, settledNote, settledResult, settledStatements, settlementFence, type Settled } from '../currency/foreign'
import type { Command } from '../context'
import { cents, requireThat, type Data } from '../core'
import { one, run } from '../db'
import { payableCommands, paymentStatements } from '../payables'

/** The same money again, however it was described the first time. */
async function newSettlement(db: D1Database, target: string, b: Data) {
  const held = await one(db, `SELECT p.id FROM pt_payments p JOIN pt_record_revisions r ON r.subject_kind='currency-settlement' AND r.subject_id=? || ':' || p.id JOIN pt_audit a ON a.id=r.revision
    WHERE p.bank_account_id=? AND p.payment_date=? AND lower(p.reference)=lower(?) AND p.reversal_id IS NULL
      AND (json_extract(a.detail,'$.bank_cents')=? OR json_extract(a.detail,'$.foreign_cents')=?) LIMIT 1`, target, b.bankAccountId, b.date, String(b.reference).trim(),
  b.amount === undefined ? null : cents(b.amount, 'Amount'), b.foreignAmount === undefined ? null : cents(b.foreignAmount, 'Foreign amount'))
  requireThat(!held, `Payment ${held?.id} already records this money: same item, account, date, amount and reference. Read it before deciding. Give separate money its own reference.`, 409)
}

/** The plan for an item in another currency, or null when the ordinary path applies. */
export async function foreignPayment(db: D1Database, kind: 'invoice' | 'bill', item: Data, b: Data) {
  const doc = await currencyDocument(db, kind, item.id), extra = b.foreignAmount !== undefined || b.rate || b.fee || b.exchangeAccountId
  if (!doc) {
    requireThat(!extra, 'This item is in the book currency. Give amount only', 409)
    requireThat(b.amount !== undefined, 'Give the amount the bank shows')
    return null
  }
  await newSettlement(db, item.id, b)
  // Someone already settled part of it in book currency alone, so only the book balance is known.
  if (!extra && b.amount !== undefined && (await foreignStanding(db, doc, item)).foreign === null) return null
  requireThat(item.open_cents > 0, 'The payment is more than the bill has open', 409)
  const s = await settle(db, kind === 'bill' ? 'out' : 'in', b.date, [{ doc, native: item }], moneyOf(b))
  const body = { direction: kind === 'bill' ? 'paid' : 'received', contactId: kind === 'bill' ? item.vendor_id : item.customer_id, bankAccountId: b.bankAccountId, date: b.date, reference: b.reference,
    amount: decimal(s.home), memo: settledNote(s), allocations: [{ targetId: item.id, amount: decimal(s.home) }], exchange: s }
  return { count: 1, value: s.bank, source: [item.revision, item.open_cents, s.foreign, s.bank], body,
    description: (kind === 'bill' ? 'Payment of bill ' + item.reference + ' on ' + b.date + ' from ' : 'Receipt for ' + item.number + ' on ' + b.date + ' into ') + b.bankAccountId + ' · ' + b.reference + ' · ' + settledNote(s)
      + ' · settles ' + decimal(s.home) + (s.fee ? ' · bank fee ' + decimal(s.fee) : '') + (s.gain ? ' · exchange ' + (s.gain > 0 ? 'gain ' : 'loss ') + decimal(Math.abs(s.gain)) : '') }
}

export const recordSettlement: Command = { need: 'record', async run(c, b) {
  const s = b.exchange as Settled | undefined
  if (!s) return payableCommands['payment.record'].run(c, b)
  const by = who(c.actor), p = await paymentStatements(c.db, c.actor, b, { exchange: { bank: s.bank, lines: s.lines } })
  await run(c.db, [authority(c.actor, 'record'), ...await settlementFence(c.db, s.parts.map(x => x.native.id)), ...s.rate.statements(by), ...p.statements, ...settledStatements(by, s, { kind: 'payment', id: p.id }, b.date)])
  return { id: p.id, exchange: s }
} }
export const settledReceipt = (row: Data) => ({ id: row.id, ...(row.exchange ? settledResult(row.exchange) : {}) })
