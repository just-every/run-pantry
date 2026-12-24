// Month end for what is still open in another currency: one entry per item at
// the closing rate, reversed the next day. Settlement balances never change.
import { authority, who } from '../access'
import { controlAccount } from '../accounts'
import type { Command, Context } from '../context'
import { addDays, requireThat, uid, type Data } from '../core'
import { all, assertOpen, audit, changed, guard, q, run, type Sql } from '../db'
import { entryStatements, postStatements, type Line } from '../journal'
import { billOpenAt } from '../open-items'
import { exchangeAccount, foreignStandings, rateFor, rateWords, bookCurrency, needRate, type Rate } from './foreign'
import { homeAmount } from './worksheets'

/** Every document in another currency that the books held on a date, with what was open in both currencies. */
export async function openForeign(db: D1Database, asOf: string, currency?: string) {
  const rows = await all(db, `SELECT * FROM (
    SELECT d.*,b.reference AS number,b.bill_date AS doc_date,b.total_cents AS native_total,'bill' AS item FROM pt_currency_documents d JOIN pt_bills b ON d.kind='bill' AND b.id=d.target_id
      WHERE b.bill_date<=?1 AND ${billOpenAt.replace('?', '?1')}
    UNION ALL SELECT d.*,i.number,i.issue_date,i.total_cents,i.kind FROM pt_currency_documents d JOIN pt_invoices i ON d.kind='invoice' AND i.id=d.target_id
      WHERE i.status='issued' AND i.issue_date<=?1 AND (i.void_date IS NULL OR i.void_date>?1)) o
    JOIN (SELECT id AS rate_ref,usd_per_unit,source,rate_date FROM pt_currency_rates) r ON r.rate_ref=o.issue_rate_id
    ORDER BY o.doc_date,o.number,o.id`, asOf)
  const wanted = rows.filter(row => !currency || row.currency === currency)
  const standing = await foreignStandings(db, wanted.map(row => ({ doc: row, native: { id: row.target_id, kind: row.item, total_cents: row.native_total } })), asOf)
  const out = wanted.map((row, i): Data => ({ ...row, open: standing[i] })).filter(row => row.open.home)
  const posted = await all(db, 'SELECT document_id FROM pt_currency_bill_revaluations WHERE as_of=?', asOf), done = new Set(posted.map(p => p.document_id))
  return out.map((o): Data => ({ ...o, revalued: done.has(o.id) }))
}

/** One batch stays well inside a database transaction. The next call takes the rest. */
const PER_CALL = 25

export async function revaluationPlan(db: D1Database, b: Data) {
  const day = lastDay(b.month), book = await bookCurrency(db)
  await assertOpen(db, day)
  await assertOpen(db, addDays(day, 1))
  const rate = await rateFor(db, b.currency, book, day, b.rate)
  if (!rate) throw needRate()
  const items = (await openForeign(db, day, b.currency)).filter(o => !o.revalued)
  const changes = items.filter(o => o.open.foreign !== null).map(o => {
    const value = homeAmount(o.open.foreign, rate.value)
    // A credit is owed to the customer, so it moves receivables the other way.
    return { ...o, value, difference: (value - o.open.home) * (o.item === 'credit' ? -1 : 1) } as Data
  })
  const moving = changes.filter(o => o.difference)
  const accountId = moving.length ? await exchangeAccount(db, b.exchangeAccountId) : null
  return { day, rate, currency: b.currency as string, book, accountId, now: moving.slice(0, PER_CALL), remaining: Math.max(0, moving.length - PER_CALL),
    unchanged: changes.length - moving.length, unknown: items.filter(o => o.open.foreign === null).map(o => o.target_id as string) }
}
export const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10)

type Plan = Awaited<ReturnType<typeof revaluationPlan>>
export const gainOf = (o: Data) => o.kind === 'bill' ? -o.difference : o.difference as number

export const revalue: Command = { need: 'post', async run(c: Context, plan: Data) {
  const { day, rate, currency, book, accountId, now: items, remaining, unchanged, unknown } = plan as Plan
  if (items.length) {
    const by = who(c.actor), next = addDays(day, 1), kind = c.actor.kind === 'agent' ? 'agent' as const : 'person' as const
    const controls = { bill: await controlAccount(c.db, 'payable'), invoice: await controlAccount(c.db, 'receivable') }
    const statements: Sql[] = [authority(c.actor, 'post'), ...(rate as Rate).statements(by)]
    for (const o of items) {
      const id = uid(), journalId = uid(), reversalId = uid(), gain = gainOf(o), n = Math.abs(gain), title = `${o.kind === 'bill' ? 'Bill' : o.item === 'credit' ? 'Credit' : 'Invoice'} ${o.number}`
      const lines: Line[] = [{ accountId: controls[o.kind as 'bill' | 'invoice'].id, debit: gain > 0 ? n : 0, credit: gain < 0 ? n : 0, contactId: o.contact_id, memo: `${currency} at ${rateWords(currency, rate.value, book)}` },
        { accountId: accountId!, debit: gain < 0 ? n : 0, credit: gain > 0 ? n : 0, memo: `Unrealized exchange ${gain > 0 ? 'gain' : 'loss'}` }]
      const prepared = { preparedBy: by.email, preparedKind: kind }
      statements.push(guard('NOT EXISTS (SELECT 1 FROM pt_currency_bill_revaluations WHERE document_id=? AND as_of=?)', o.id, day),
        ...entryStatements({ id: journalId, date: day, memo: `Month-end FX revaluation · ${title}`, sourceKind: 'manual', sourceId: id, lines, ...prepared }, by.email),
        ...entryStatements({ id: reversalId, date: next, memo: `FX revaluation reversal · ${title}`, sourceKind: 'reversal', sourceId: journalId, lines: lines.map(l => ({ ...l, debit: l.credit, credit: l.debit })), ...prepared }),
        q('UPDATE pt_journal_entries SET reverses_id=? WHERE id=?', journalId, reversalId), changed(), ...postStatements(reversalId, by.email),
        q('UPDATE pt_journal_entries SET reversed_by_id=? WHERE id=? AND reversed_by_id IS NULL', reversalId, journalId), changed(),
        q('INSERT INTO pt_currency_bill_revaluations (id,document_id,rate_id,as_of,revision,journal_id,reversal_id) VALUES (?,?,?,?,?,?,?)', id, o.id, rate.id, day, uid(), journalId, reversalId),
        audit(by, 'currency.revalue', 'currency-revaluation', id, { document_id: o.id, target_id: o.target_id, as_of_date: day, currency, foreign_cents: o.open.foreign, home_cents: o.open.home, value_cents: o.value, gain_cents: gain,
          rate: rate.value, rateSource: rate.source, rate_id: rate.id, exchange_account_id: accountId, journal_id: journalId, reversal_id: reversalId }))
    }
    await run(c.db, statements)
  }
  return { id: day, asOf: day, reversedOn: addDays(day, 1), currency, rate: rateWords(currency, rate.value, book), rateSource: rate.source, revalued: items.length, exchangeGain: items.reduce((n, o) => n + gainOf(o), 0), unchanged, remaining, unknown }
} }

/** What the close shows when open foreign amounts were left at their old rates. */
export async function notRevalued(db: D1Database, month: string) {
  requireThat(/^\d{4}-\d{2}$/.test(month), 'Month is YYYY-MM')
  const day = lastDay(month), open = await openForeign(db, day)
  // An item already at the closing rate moves by nothing and gets no entry, so the others tell that rate.
  const closing = await all(db, 'SELECT DISTINCT r.currency, r.usd_per_unit AS value FROM pt_currency_bill_revaluations x JOIN pt_currency_rates r ON r.id=x.rate_id WHERE x.as_of=?', day)
  const atClosing = (o: Data) => o.open.foreign !== null && closing.some(r => r.currency === o.currency && homeAmount(o.open.foreign, r.value) === o.open.home)
  return { open: open.length, notRevalued: open.filter(o => !o.revalued && !atClosing(o)).length }
}
