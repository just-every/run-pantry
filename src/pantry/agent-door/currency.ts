// Amounts in another currency: what is open, the rate list, and month end.
import { WORKSPACE_CURRENCIES } from '../../money'
import { attestRate } from '../currency'
import { ATTESTED, bookCurrency, confirmedRate, foreignCurrency, plainRate, rateValue, rateWords, settlements, type Rate } from '../currency/foreign'
import { gainOf, openForeign, revaluationPlan, revalue } from '../currency/month-end'
import { date, requireThat, type Data } from '../core'
import { all } from '../db'
import type { ToolContext } from '../../modules/agent-door/index.ts'
import { plain } from './owner-words'
import { amount, askedAt, day, id, month, reason, readTool, schema, writeTool, type Dispatch } from './tools'

const rateNumber = { type: 'string', pattern: '^[0-9]{1,4}(\\.[0-9]{1,8})?$' }
export const currencyCode = { enum: [...WORKSPACE_CURRENCIES] }
export const rateInput = { ...schema({ value: { ...rateNumber, description: 'Book currency for one unit of the other currency: 0.79 when one USD costs 0.79 GBP' },
  source: { ...reason, description: 'Where the rate is published and for which date, or the bank statement that shows it' } }), description: 'Never estimate one. Without it Pantry uses the rate list for exactly this date, or says what it needs' }
/** On a new document or deposit in another currency. */
export const firstOfCurrency = '. Until the owner has confirmed a rate near this one, with a yes to such a call or in the company’s rate list, a company limit counts the sum in that currency, so the call can wait for the owner. Later ones count in the book currency'
const exchangeAccountId = { ...id, description: 'Income or expense account for exchange gains and losses. Needed once, then remembered' }
/** The extra facts a payment, receipt or refund takes when its item is in another currency. */
export const foreignMoney = (moves: string, fee: string) => ({
  amount: { ...amount, description: `${moves}, in the book currency exactly as the bank shows it. Leave it out only for an item in another currency when you have the rate instead` },
  foreignAmount: { ...amount, description: 'For an item in another currency: how much of that currency this settles' },
  rate: rateInput, fee: { ...schema({ amount, accountId: id }), description: 'Only for an item in another currency. ' + fee }, exchangeAccountId })
export const foreignWords = ' For an item in another currency give two of amount, foreignAmount and rate: amount with foreignAmount is best, because the bank’s own figures then give the rate. Pantry settles that share, keeps the fee apart and books the difference as an exchange gain or loss.'

/** What a company limit counts for a document or deposit in another currency. Until a person has confirmed a rate near this one it is the sum
 *  as written, in its own currency, so a rate the agent brings never decides whether the owner is asked. */
export async function countedAs(ctx: ToolContext, written: { currency: string; foreign: number; rate: Rate }) {
  if (await confirmedRate(ctx.db, written.rate, await askedAt(ctx))) return { limit: undefined, unconfirmed: null }
  return { limit: { value: written.foreign, currency: written.currency },
    unconfirmed: `You have confirmed no rate near this one for ${written.currency} yet. A yes confirms ${rateWords(written.currency, written.rate.value, await bookCurrency(ctx.db))}` }
}

const listRate = { need: 'record' as const, async run(c: Parameters<typeof attestRate>[0], b: Data) {
  return b.existing ? { id: b.existing, existing: true } : { id: await attestRate(c, 'record', b), existing: false }
} }

export function currencyTools(dispatch: Dispatch) {
  return [
    readTool({
      name: 'currency.inspect', scope: 'currency:read', clause: 'CURRENCY-001', title: 'Read amounts in other currencies',
      description: 'Read the bills, invoices and credits recorded in another currency that are open on asOf: what is open in that currency and in the book currency, the rate each was recorded at and its source, and whether that date is already revalued. With from it also lists each settlement between the dates with the bank amount, fee and exchange gain (below zero is a loss), and the month-end revaluations. rates is the list the company attested. All amounts are minor units. foreign null means part was settled without its foreign amount. A gain counted here is realized; revaluations reverse the next day.',
      input: schema({ asOf: day, from: day }, ['asOf']),
    }, async (b, { db }) => {
      const asOf = date(b.asOf, 'As of'), from = b.from ? date(b.from, 'From') : null
      requireThat(!from || from <= asOf, 'The period ends on or after it starts')
      const book = await bookCurrency(db), open = await openForeign(db, asOf)
      const rates = await all(db, `SELECT r.id,r.currency,r.rate_date,r.usd_per_unit,r.source FROM pt_currency_rates r WHERE ${ATTESTED} AND r.rate_date<=? ORDER BY r.rate_date DESC,r.created_at DESC,r.id LIMIT 50`, asOf)
      const standing = new Set((await all(db, "SELECT id FROM pt_payments WHERE reversal_id IS NULL UNION ALL SELECT id FROM pt_customer_refunds WHERE status='succeeded' UNION ALL SELECT id FROM pt_invoices WHERE kind='credit' AND status='issued'")).map(r => r.id))
      const settled = from ? (await settlements(db)).filter(e => e.day >= from && e.day <= asOf && standing.has(e.refund_id ?? e.source_id)) : []
      const revaluations = from ? await all(db, `SELECT x.as_of,x.journal_id,x.reversal_id,d.kind,d.target_id,d.currency,r.usd_per_unit,r.source,
          (SELECT l.debit_cents-l.credit_cents FROM pt_journal_lines l WHERE l.entry_id=x.journal_id AND l.line_no=1) AS gain
        FROM pt_currency_bill_revaluations x JOIN pt_currency_documents d ON d.id=x.document_id JOIN pt_currency_rates r ON r.id=x.rate_id WHERE x.as_of BETWEEN ? AND ? ORDER BY x.as_of,x.id`, from, asOf) : []
      const result = { asOf, currency: book, unit: 'minor',
        open: open.map(o => ({ kind: o.item, id: o.target_id, number: o.number, date: o.doc_date, currency: o.currency, foreignTotal: o.foreign_cents, foreignOpen: o.open.foreign, bookOpen: o.open.home,
          rate: rateWords(o.currency, o.usd_per_unit, book), rateDate: o.rate_date, rateSource: o.source, revalued: o.revalued })),
        rates: rates.map(r => ({ currency: r.currency, date: r.rate_date, value: plainRate(r.usd_per_unit), source: r.source })),
        ...(from ? { from, settlements: settled.map(e => ({ kind: e.refund_id ? 'customer-refund' : e.source_kind, id: e.refund_id ?? e.source_id, item: e.target_id, date: e.day, currency: e.currency, foreign: e.foreign_cents, settled: e.home_cents,
          bank: e.bank_cents, fee: e.fee_cents, exchangeGain: e.gain_cents, rate: rateWords(e.currency, e.rate, book), rateSource: e.rateSource })), realizedGain: settled.reduce((n, e) => n + e.gain_cents, 0),
          revaluations: revaluations.map(x => ({ item: x.target_id, kind: x.kind, asOf: x.as_of, currency: x.currency, exchangeGain: x.gain, rate: rateWords(x.currency, x.usd_per_unit, book), rateSource: x.source, journalId: x.journal_id, reversalId: x.reversal_id })) } : {}) }
      return { result, count: 1 + open.length + rates.length + settled.length + revaluations.length }
    }),
    writeTool(dispatch, {
      name: 'currency.rate.record', scope: 'currency-rates:record', clause: 'CURRENCY-001', title: 'Add a rate to the company’s rate list',
      description: 'Add one published rate to the list the company attests. Pantry then uses it wherever a document, settlement or month end on exactly that date names no rate. Copy it from the named source. Never estimate it or carry it over from another day. The newest rate for a date applies, so record a corrected one the same way; records already posted keep theirs. Use rate on the document instead for a single use.',
      input: schema({ currency: currencyCode, date: day, value: rateInput.properties!.value, source: rateInput.properties!.source }),
      command: listRate, receipt: row => row,
      async inspect(db, b) {
        const book = await bookCurrency(db), value = rateValue(b.value, book)
        requireThat(foreignCurrency(b.currency, book), 'Choose a supported two-decimal foreign currency other than the book currency')
        const newest = (await all(db, `SELECT r.id,r.usd_per_unit,r.source FROM pt_currency_rates r WHERE r.currency=? AND r.rate_date=? AND ${ATTESTED} ORDER BY r.created_at DESC,r.id LIMIT 1`, b.currency, date(b.date)))[0]
        const existing = newest && newest.usd_per_unit === value && newest.source === String(b.source).trim() ? newest.id : null
        return { count: 1, source: newest?.id, body: { currency: b.currency, date: b.date, usdPerUnit: b.value, source: b.source, existing },
          description: 'Add a rate for ' + b.date + ' to the rate list', facts: [rateWords(b.currency, value, book), 'Source: ' + b.source] }
      },
    }),
    writeTool(dispatch, {
      name: 'currency.revalue', scope: 'currency:revalue', clause: 'CURRENCY-001', title: 'Revalue open foreign amounts at month end',
      description: 'Post the exchange difference on every bill, invoice and credit still open in one currency at the end of a month, one entry each, and reverse them on the first day of the next month. Run it once per currency after the month’s statements are loaded and its payments are recorded, and before the lock. It cannot be taken back, and afterwards no payment dated in that month or earlier can be recorded for a revalued item. Both months must be open. rate is the closing rate on the last day of the month, or the last one published before it when that day has none, such as a Sunday: name its own day in source. Each item is revalued once for a month, so check the rate first. remaining above zero: call again with a new idempotency_key. unknown lists items whose foreign balance is not known. Open balances for payment do not change.',
      input: schema({ month, currency: currencyCode, rate: rateInput, exchangeAccountId }, ['month', 'currency']),
      financial: true, command: revalue, receipt: row => row,
      async inspect(db, b) {
        const book = await bookCurrency(db)
        requireThat(foreignCurrency(b.currency, book), 'Choose a supported two-decimal foreign currency other than the book currency')
        const plan = await revaluationPlan(db, b)
        return { count: Math.max(1, plan.now.length), value: plan.now.reduce((n, o) => n + Math.abs(gainOf(o)), 0), source: plan.now.map(o => [o.id, o.open, o.value]), body: plan,
          description: 'Revalue ' + plan.now.length + ' open ' + b.currency + ' item' + (plan.now.length === 1 ? '' : 's') + ' on ' + plan.day, sumLabel: 'Exchange differences',
          facts: ['Rate: ' + rateWords(b.currency, plan.rate.value, book), 'Source: ' + plan.rate.source, 'It reverses the next day and cannot be taken back',
            ...plan.now.map(o => `${o.item[0].toUpperCase() + o.item.slice(1)} ${o.number}: ${b.currency} ${plain(o.open.foreign)}, in the books ${plain(o.open.home)}, now ${plain(o.value)}`)] }
      },
    }),
  ]
}
