// An item that moved in open, read as the cash basis reads any other document.
// The opening entry holds its income or costs and its tax as if they had
// counted already. So the cash basis first sets the open amount aside, on the
// opening day, and each settlement then counts its share.
import type { Component, Doc } from '../basis'
import { cutover } from '../allocation-dates'
import { all, one } from '../db'
import { fiscalYearStart } from '../reports'
import type { Data } from '../core'
import { counted, OPENING_ITEMS, splits, type Split, type SplitLine } from './store'

/** Income and costs of an earlier year have been closed to retained earnings, so that is where the opening entry holds them. */
export const heldInRetained = (itemDate: string, cutoverDate: string, startMonth: number, accountType: string) =>
  ['income', 'expense'].includes(accountType) && itemDate < fiscalYearStart(cutoverDate, startMonth)

function parts(item: Data, split: Split, taxAccounts: Map<string, string>, control: string): Component[] {
  const sale = item.kind === 'invoice', side: 1 | -1 = sale === (item.document === 'credit') ? 1 : -1
  const part = (value: number, rest: Omit<Component, 'sign' | 'magnitude'>): Component => ({ ...rest, sign: (value < 0 ? -side : side) as 1 | -1, magnitude: Math.abs(value) })
  // Tax the old books' returns already counted stays out of the tax figures, and out of the tax account's.
  const filed = split.earlierReturns === 'when-invoiced'
  return split.lines.flatMap((l: SplitLine) => {
    const code = l.taxCode === 'none' ? null : l.taxCode, coded = filed ? null : sale ? code ?? 'exempt' : code
    return [
      ...(l.net ? [part(l.net, { accountId: l.accountId!, role: filed ? 'filed' : sale ? 'sale' : 'expense', description: l.description, taxCode: coded, taxRole: !filed && !sale && code ? 'net' : null })] : []),
      ...(l.tax ? [part(l.tax, filed ? { accountId: control, role: 'filed', description: `Tax counted in the earlier books' returns · ${l.description}`, taxCode: null }
        : { accountId: taxAccounts.get(code!)!, role: sale ? 'tax' : 'expense', description: `${sale ? 'Sales tax' : 'Tax'} · ${l.description}`, taxCode: code, taxRole: sale ? null : 'tax' })] : []),
    ]
  })
}

/** The moved-in items whose split counts, each with the day it may count from and what is set aside then. */
export async function openingDocuments(db: D1Database, controls: Map<string, string>): Promise<Doc[]> {
  const counts = await counted(db)
  if (!counts.size) return []
  const opening = await one(db, `SELECT e.id, r.entry_date AS reversed_on FROM pt_cutovers k JOIN pt_journal_entries e ON e.id = k.opening_entry_id LEFT JOIN pt_journal_entries r ON r.id = e.reversed_by_id WHERE k.status = 'accepted'`)
  const items = (await all(db, `SELECT o.*, c.name AS contact_name, ${cutover} AS cutover_date
    FROM ${OPENING_ITEMS} o JOIN pt_contacts c ON c.id = o.contact_id WHERE ${cutover} IS NOT NULL ORDER BY o.kind, o.date, o.number, o.id`)).filter(o => counts.has(`${o.kind}:${o.id}`))
  if (!opening || !items.length) return []
  // A class, location or project follows from the opening entry only where it holds the whole account under one.
  const only = (tag: string) => `CASE WHEN count(DISTINCT ${tag}) = 1 THEN min(${tag}) ELSE '' END AS ${tag}`
  const tags = new Map((await all(db, `SELECT account_id, ${['class_name', 'location_name', 'project_name'].map(only)} FROM pt_journal_lines WHERE entry_id = ? GROUP BY account_id`, opening.id))
    .map(({ account_id, ...rest }) => [account_id as string, rest as Partial<Component>]))
  const held = await splits(db), startMonth = (await one(db, 'SELECT fiscal_year_start FROM pt_entity WHERE id = 1'))!.fiscal_year_start
  const accounts = await all(db, 'SELECT id, type, subtype FROM pt_accounts ORDER BY code'), types = new Map(accounts.map(a => [a.id as string, a.type as string]))
  const retained = accounts.find(a => a.subtype === 'retained')?.id
  const taxAccounts = new Map((await all(db, 'SELECT id, account_id FROM pt_tax_codes')).map(t => [t.id as string, t.account_id as string]))
  return items.map(item => {
    const split = held.get(`${item.kind}:${item.id}`)!, control = controls.get(item.kind === 'invoice' ? 'receivable' : 'payable')!
    const heldIn = (p: Component): string => heldInRetained(item.date, item.cutover_date, startMonth, types.get(p.accountId)!) ? retained : p.accountId
    const own = parts(item, split, taxAccounts, control).map(p => ({ ...p, ...tags.get(heldIn(p)) })), kind = item.document as Doc['kind']
    const bill = kind === 'bill' || item.kind === 'vendor-credit'
    return { kind, id: item.id, ref: item.number, journalId: item.journal_id ?? opening.id, total: item.open, contactId: item.contact_id, contactName: item.contact_name,
      control: { ...tags.get(control), accountId: control, sign: bill === (kind === 'credit') ? 1 : -1, magnitude: item.open, role: 'control', description: bill ? `${item.contact_name} ${item.number}` : `${item.number} ${item.contact_name}`, taxCode: null }, parts: own,
      moved: { opened: item.cutover_date, reversed: opening.reversed_on, from: split.countsFrom ?? item.cutover_date, entry: opening.id,
        aside: own.filter(p => p.accountId !== control).map(p => ({ ...p, accountId: heldIn(p) })) } }
  })
}
