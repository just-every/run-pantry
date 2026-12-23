// A completed payment or receipt for one item, in the book currency or not.
import { authority, who } from '../access'
import { bookCurrency, currencyDocument, decimal, foreignStanding, moneyOf, settle, settledNote, settledResult, settledStatements, settlementFence, type Settled } from '../currency/foreign'
import type { Command } from '../context'
import { cents, requireThat, type Data } from '../core'
import { one, run } from '../db'
import { payableCommands, paymentStatements } from '../payables'
import { bankName, sum, type OwnerWords } from './owner-words'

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
  return { count: 1, value: s.bank, limit: { value: s.size }, source: [item.revision, item.open_cents, s.foreign, s.bank], body, ...await settlementWords(db, kind, item, b, [
    'Settles ' + settledNote(s), 'In the books: ' + sum(s.home, s.book), s.fee && (kind === 'bill' ? 'Bank fee in it: ' : 'The bank kept: ') + sum(s.fee, s.book), s.gain && 'Exchange ' + (s.gain > 0 ? 'gain: ' : 'loss: ') + sum(Math.abs(s.gain), s.book)]) }
}

/** What the owner reads before a payment already made goes into the books. */
export async function settlementWords(db: D1Database, kind: 'invoice' | 'bill', item: Data, b: Data, exchange: OwnerWords['facts'] = []): Promise<OwnerWords> {
  const bank = await bankName(db, b.bankAccountId), open = sum(item.open_cents, await bookCurrency(db)) + ', due ' + item.due_date
  return { party: kind === 'bill' ? item.vendor_name : item.customer_name, sumLabel: kind === 'bill' ? 'Paid' : 'Received',
    description: kind === 'bill' ? 'Record a payment already made for bill ' + item.reference + ' on ' + b.date : 'Record money received for invoice ' + item.number + ' on ' + b.date,
    facts: [...exchange, (kind === 'bill' ? 'From ' : 'Into ') + bank, 'Reference: ' + b.reference, `Open on the ${kind} before it: ${open}`, 'This moves no money'] }
}

export const recordSettlement: Command = { need: 'record', async run(c, b) {
  const s = b.exchange as Settled | undefined
  if (!s) return payableCommands['payment.record'].run(c, b)
  const by = who(c.actor), p = await paymentStatements(c.db, c.actor, b, { exchange: { bank: s.bank, lines: s.lines } })
  await run(c.db, [authority(c.actor, 'record'), ...await settlementFence(c.db, s.parts.map(x => x.native.id)), ...s.rate.statements(by), ...p.statements, ...settledStatements(by, s, { kind: 'payment', id: p.id }, b.date)])
  return { id: p.id, exchange: s }
} }
export const settledReceipt = (row: Data) => ({ id: row.id, ...(row.exchange ? settledResult(row.exchange) : {}) })
