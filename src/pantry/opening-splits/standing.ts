// Where each item that moved in open stands: what settled it, which of those
// days an owner has to decide about, and what it still lacks before it counts.
import { cutover } from '../allocation-dates'
import type { Data } from '../core'
import { all, one } from '../db'
import { businessDay, sendingSettings } from '../delivery'
import { heldInRetained } from './documents'
import { OPENING_ITEMS, type EarlierReturns, type ItemKind, type SplitLine } from './store'

export type Settled = { id: string; date: string; amount: number; how: 'payment' | 'payment-reversed' | 'credit' | 'credit-reversed' | 'bad-debt' | 'refund' }
export type OpeningItem = { kind: ItemKind; document: 'invoice' | 'bill' | 'credit'; id: string; number: string; party: string; date: string; open: number; memo: string; foreign_currency: string | null; foreign_open: number | null; settled: Settled[] }

/** Every item that moved in open, with the money and credit that has settled it since. */
export async function openingItems(db: D1Database): Promise<OpeningItem[]> {
  const items = await all(db, `SELECT o.kind, o.document, o.id, o.number, c.name AS party, o.date, o.open, o.memo, d.currency AS foreign_currency, d.foreign_cents AS foreign_open FROM ${OPENING_ITEMS} o JOIN pt_contacts c ON c.id = o.contact_id
    LEFT JOIN pt_currency_documents d ON d.kind = o.kind AND d.target_id = o.id ORDER BY o.kind DESC, o.date, o.number, o.id`)
  if (!items.length) return []
  const rows = await all(db, `SELECT a.id, a.source_kind, a.source_id, a.target_id, a.amount_cents, a.allocation_date, r.entry_date AS reversed_on, a.voided_on, coalesce(w.write_off, 0) AS write_off FROM pt_allocations a
    LEFT JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id LEFT JOIN pt_journal_entries r ON r.id = p.reversal_id
    LEFT JOIN pt_invoices w ON a.source_kind = 'credit' AND w.id = a.source_id`)
  const by = new Map<string, Settled[]>(items.map(i => [i.id as string, []]))
  const add = (id: string, s: Settled) => by.get(id)?.push(s)
  for (const a of rows) for (const id of [a.target_id, ...(a.source_kind === 'credit' ? [a.source_id] : [])]) {
    const credit = a.source_kind === 'credit', back = a.reversed_on ?? a.voided_on
    add(id, { id: a.id, date: a.allocation_date, amount: a.amount_cents, how: a.write_off ? 'bad-debt' : credit ? 'credit' : 'payment' })
    if (back) add(id, { id: a.id, date: back, amount: -a.amount_cents, how: credit ? 'credit-reversed' : 'payment-reversed' })
  }
  for (const r of await all(db, "SELECT id, source_id, refund_date, amount_cents FROM pt_customer_refunds WHERE source_kind = 'credit' AND status = 'succeeded'")) add(r.source_id, { id: r.id, date: r.refund_date, amount: r.amount_cents, how: 'refund' })
  return items.map(i => ({ ...i, settled: by.get(i.id)!.sort((a, b) => a.date.localeCompare(b.date)) }) as OpeningItem)
}

export type Facts = Awaited<ReturnType<typeof bookFacts>>
/** What decides whether a split may count by itself: the opening day, months that ended, locks and recorded filings. */
export async function bookFacts(db: D1Database) {
  const entity = (await one(db, 'SELECT tax_method, fiscal_year_start FROM pt_entity WHERE id = 1'))!
  const day = (await one(db, `SELECT coalesce(${cutover}, (SELECT cutover_date FROM pt_cutovers ORDER BY cutover_date DESC LIMIT 1)) AS day`))!.day as string | null
  const today = businessDay((await sendingSettings(db)).time_zone)
  const locks = await all(db, "SELECT id, start_date, end_date FROM pt_periods WHERE status = 'locked'"), filings = await all(db, 'SELECT state, period_start, period_end, filed_on FROM pt_sales_tax_filings WHERE filed_on IS NOT NULL')
  const accounts = await all(db, 'SELECT id, code, name, type, subtype, active FROM pt_accounts ORDER BY code'), codes = await all(db, 'SELECT * FROM pt_tax_codes')
  const locked = (d: string) => locks.some(p => p.start_date <= d && d <= p.end_date)
  const filed = (d: string) => filings.find(f => f.period_start <= d && d <= f.period_end)
  return { taxMethod: entity.tax_method as string, cutoverDate: day, today, locked, filed, startMonth: entity.fiscal_year_start as number, accounts: new Map(accounts.map(a => [a.id as string, a])), codes: new Map(codes.map(c => [c.id as string, c])), retained: accounts.some(a => a.subtype === 'retained') }
}

/** The days on which counting this item would change a month that has ended, is locked or has a recorded filing. Each is the owner's to decide.
 *  Pantry does not know which VAT or GST returns went in, so an ended month counts as one that may have been filed. */
export const daysToDecide = (item: OpeningItem, f: Facts) => {
  const past = [...new Set(item.settled.map(s => s.date))].filter(d => d.slice(0, 7) < f.today.slice(0, 7) || f.locked(d) || f.filed(d))
  return f.cutoverDate && f.locked(f.cutoverDate) && !past.includes(f.cutoverDate) ? [f.cutoverDate, ...past] : past
}

export type Missing = { what: 'split' | 'account' | 'tax-code' | 'earlier-returns' | 'owner' | 'retained-earnings' | 'changed'; why: string }
/** What a split still lacks before the item can count, the owner's choice aside. */
export function lacks(item: OpeningItem, s: { open: number; lines: SplitLine[]; earlierReturns: EarlierReturns | null } | undefined, f: Facts): Missing[] {
  if (!s?.lines.length) return [{ what: 'split', why: 'Nobody has said what this amount is made of: its amount before tax, its tax and its accounts.' }]
  if (s.open !== item.open) return [{ what: 'changed', why: 'The open amount changed after these lines were given. Give them again.' }]
  const out: Missing[] = [], accounts = s.lines.filter(l => !l.accountId), names = new Set(s.lines.filter(l => l.taxCode === null).map(l => l.taxName))
  if (accounts.length) out.push({ what: 'account', why: `The account is not known for: ${accounts.map(l => l.description).join('; ')}.` })
  for (const name of names) out.push({ what: 'tax-code', why: name ? `No Pantry tax code is chosen for "${name}".` : 'A line does not say how it is taxed.' })
  if (!s.earlierReturns) out.push({ what: 'earlier-returns', why: 'Nobody has said whether the old books’ tax returns already counted this tax on the item’s own date.' })
  if (f.cutoverDate && !f.retained && s.lines.some(l => l.accountId && heldInRetained(item.date, f.cutoverDate!, f.startMonth, f.accounts.get(l.accountId)?.type))) out.push({ what: 'retained-earnings', why: 'The item is from an earlier year. Add a retained earnings account, which is where its income or cost was closed.' })
  return out
}
