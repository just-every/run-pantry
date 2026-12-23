// What the books hold today for one tool's entries. Reads only.
import type { Data } from '../core'
import { settlements } from '../currency/foreign'
import { openForeign } from '../currency/month-end'
import { all } from '../db'
import { ageingEvidence } from '../reports'
import { salesTaxContributions } from '../sales-tax'
import type { Link } from './links'

const OF_SOURCE = (kind: string) => `(SELECT json_extract(a.detail,'$.recordId') FROM pt_record_revisions r JOIN pt_audit a ON a.id=r.revision
  WHERE r.subject_kind='sales-ledger' AND r.subject_id>=?1 AND r.subject_id<?2 AND json_extract(a.detail,'$.recordKind')='${kind}')`

/** Each linked record's state and journal. */
export async function records(db: D1Database, source: string) {
  const range = [source + ':', source + ';']
  const [invoices, payments, refunds] = await Promise.all([
    all(db, `SELECT id,number,journal_id,CASE WHEN void_date IS NOT NULL OR early_reversal_id IS NOT NULL THEN 'reversed' WHEN status='issued' THEN 'standing' ELSE 'waiting' END AS state FROM pt_invoices WHERE id IN ${OF_SOURCE('invoice')}`, ...range),
    all(db, `SELECT id,journal_id,CASE WHEN reversal_id IS NULL THEN 'standing' ELSE 'reversed' END AS state FROM pt_payments WHERE id IN ${OF_SOURCE('payment')}`, ...range),
    all(db, `SELECT id,journal_id,CASE WHEN status='succeeded' THEN 'standing' ELSE 'reversed' END AS state FROM pt_customer_refunds WHERE id IN ${OF_SOURCE('refund')}`, ...range)])
  const states = new Map<string, Data>([...invoices, ...payments, ...refunds].map(r => [r.id, r]))
  return { invoices: new Set<string>(invoices.map(r => r.id)), journals: new Set<string>([...states.values()].flatMap(r => r.journal_id ? [r.journal_id] : [])),
    journal: (link: Link) => states.get(link.record.id)?.journal_id as string | undefined,
    state: (link: Link): 'standing' | 'waiting' | 'reversed' => link.record.kind === 'application' ? 'standing' : states.get(link.record.id)?.state ?? 'reversed' }
}

type Figure = 'customersOwe' | 'taxOnSales' | 'sales' | 'money'
export type Movement = { date: string; record: string } & Record<Figure, number>
const none = () => ({ customersOwe: 0, taxOnSales: 0, sales: 0, money: 0 })

/** This tool's records in another currency, with the month-end entries on them. They are compared in their own currency. */
export async function abroad(db: D1Database, links: Link[], held: Awaited<ReturnType<typeof records>>) {
  const ids = new Set(links.map(l => l.record.id)), journals = new Set(links.flatMap(l => held.journal(l) ?? []))
  if (ids.size) for (const x of await all(db, "SELECT x.journal_id,d.target_id FROM pt_currency_bill_revaluations x JOIN pt_currency_documents d ON d.id=x.document_id WHERE d.kind='invoice'")) if (ids.has(x.target_id)) journals.add(x.journal_id)
  return { ids, journals }
}

/** What the books hold for this tool's records in one currency: both open balances, and the money of the period. */
export async function currencyFigures(db: D1Database, currency: string, from: string, to: string, links: Link[], held: Awaited<ReturnType<typeof records>>) {
  const ids = new Set(links.filter(l => held.state(l) === 'standing').map(l => l.record.id)), sum = { owed: 0 as number | null, opening: 0, bookOwed: 0, billed: 0, money: 0, fees: 0, gain: 0 }
  for (const o of await openForeign(db, to, currency)) if (ids.has(o.target_id)) {
    const sign = o.item === 'credit' ? -1 : 1
    sum.owed = sum.owed === null || o.open.foreign === null ? null : sum.owed + sign * o.open.foreign
    sum.bookOwed += sign * o.open.home
  }
  for (const d of await all(db, "SELECT i.id,i.opening,i.issue_date,d.home_cents,d.foreign_cents FROM pt_currency_documents d JOIN pt_invoices i ON d.kind='invoice' AND i.id=d.target_id WHERE d.currency=? AND i.kind='invoice' AND i.issue_date<=?", currency, to)) if (ids.has(d.id)) {
    // An invoice from the opening balances was owed before the tool's entries start. It is no sale of these books.
    if (d.opening) sum.opening += d.foreign_cents
    else if (d.issue_date >= from) sum.billed += d.home_cents
  }
  for (const e of await settlements(db)) if (e.currency === currency && e.day >= from && e.day <= to && e.source_kind !== 'credit' && ids.has(e.refund_id ?? e.source_id)) {
    // A returned payment is already below zero. A paid credit is money out.
    sum.money += e.source_kind === 'customer-refund' ? -e.bank_cents : e.bank_cents
    sum.fees += e.fee_cents; sum.gain += e.gain_cents
  }
  return sum
}

/** The two sums behind what customers owe: what is open on bills, and the money and credits held for customers and not used yet.
 *  The balance alone hides that one customer owes while another is ahead. */
export async function owedParts(db: D1Database, to: string, apart: { ids: Set<string> }) {
  const { report, adjustments } = await ageingEvidence(db, 'receivable', to), here = (...ids: string[]) => !ids.some(id => apart.ids.has(id))
  return { openBills: (report.items as Data[]).reduce((n, i) => n + (here(i.id) ? i.open : 0), 0),
    heldForCustomers: (adjustments as Data[]).reduce((n, a) => n + (here(a.id, a.sourceId, a.target) ? a.amount : 0), 0) }
}

/** Pantry's own four figures, split between this tool's records and everything else. */
export async function pantryFigures(db: D1Database, from: string, to: string, linked: { invoices: Set<string>; journals: Set<string> }, apart: { ids: Set<string>; journals: Set<string> }) {
  const mine = none(), others = new Map<string, Movement>()
  const add = (own: boolean, key: string, row: { date: string; record: string }, figure: Figure, amount: number) => {
    if (apart.journals.has(key)) return
    if (own) { mine[figure] += amount; return }
    const m = others.get(key) ?? { date: row.date, record: row.record, ...none() }
    m[figure] += amount
    others.set(key, m)
  }
  const receivable = await all(db, `SELECT e.id,COALESCE(e.reverses_id,e.id) AS original,e.entry_date,e.memo,SUM(l.debit_cents-l.credit_cents) AS amount
    FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id=e.id JOIN pt_accounts a ON a.id=l.account_id
    WHERE e.status='posted' AND a.subtype='receivable' AND e.entry_date<=? GROUP BY e.id`, to)
  for (const e of receivable) add(linked.journals.has(e.original), e.original, { date: e.entry_date, record: e.memo }, 'customersOwe', e.amount)
  for (const c of await salesTaxContributions(db, from, to)) {
    if (c.set !== 'accrual' || (c.metric !== 'charged' && c.metric !== 'taxable')) continue
    if (apart.ids.has(c.source.id)) continue
    const s = c.source, own =['invoice', 'credit', 'reversal'].includes(s.kind) && linked.invoices.has(s.id)
    add(own, s.journal_id ?? s.line_id, { date: c.day, record: String(s.number) }, c.metric === 'charged' ? 'taxOnSales' : 'sales', c.amount)
  }
  // Money received from customers, less what went back or was reversed, each on its own date.
  const money = await all(db, `SELECT p.journal_id,p.payment_date AS day,p.amount_cents AS amount,'Payment '||p.reference AS record FROM pt_payments p WHERE p.direction='received' AND p.customer_deposit_id IS NULL AND p.payment_date BETWEEN ?1 AND ?2
    UNION ALL SELECT p.journal_id,e.entry_date,-p.amount_cents,'Reversed payment '||p.reference FROM pt_payments p JOIN pt_journal_entries e ON e.id=p.reversal_id WHERE p.direction='received' AND p.customer_deposit_id IS NULL AND e.entry_date BETWEEN ?1 AND ?2
    UNION ALL SELECT journal_id,refund_date,-amount_cents,'Refund: '||reason FROM pt_customer_refunds WHERE status='succeeded' AND refund_date BETWEEN ?1 AND ?2`, from, to)
  for (const m of money) add(linked.journals.has(m.journal_id), m.journal_id, { date: m.day, record: m.record }, 'money', m.amount)
  const elsewhere = [...others.values()].filter(m => m.customersOwe || m.taxOnSales || m.sales || m.money).sort((a, b) => b.date.localeCompare(a.date) || a.record.localeCompare(b.record))
  const other = none()
  for (const m of elsewhere) for (const f of Object.keys(other) as Figure[]) other[f] += m[f]
  return { mine, other, elsewhere }
}
