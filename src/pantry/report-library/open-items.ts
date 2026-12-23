import type { DimensionScope } from '../dimensions/scope'
import { type Data } from '../core'
import { all } from '../db'
import { ageing } from '../reports'
import { movedInDocuments } from '../open-items'
import type { LibraryReport } from './types'
import { homeCurrency } from '../../money'

/** Open documents are filtered by original document date, with balances as of to. */
export async function openItems(db: D1Database, kind: string, from: string, to: string, dimension?: DimensionScope): Promise<Partial<LibraryReport>> {
  const receivable = ['receivables-summary', 'open-invoices', 'customer-balances'].includes(kind)
  const report = await ageing(db, receivable ? 'receivable' : 'payable', to, dimension)
  const items = (report.items as Data[]).filter(i => i.doc_date >= from)
  if (kind.endsWith('-balances')) {
    // Control lines carry the contact, including unapplied payments and credits.
    const rows = await all(db, `SELECT c.id, c.name, SUM(l.debit_cents-l.credit_cents) AS net
      FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id=l.entry_id JOIN pt_accounts a ON a.id=l.account_id
      JOIN pt_contacts c ON c.id=l.contact_id WHERE e.status='posted' AND e.entry_date <= ? AND a.subtype=? ${dimension?`AND l.${dimension.kind}_name=?`:''} GROUP BY c.id ORDER BY c.name`, to, receivable ? 'receivable' : 'payable',...(dimension?[dimension.value]:[]))
    const balances = new Map(rows.map(r => [r.id, { name: r.name, amount: (receivable ? 1 : -1) * Number(r.net) }]))
    for (const d of dimension?.value ? [] : await movedInDocuments(db, receivable ? 'receivable' : 'payable', to)) {
      const balance = balances.get(d.contact_id) ?? { name: d.contact, amount: 0 }
      balance.amount += d.open; balances.set(d.contact_id, balance)
    }
    return { note: 'Balances as of the end date include all earlier activity and unapplied payments and credits. The start date does not discard opening balances.',
      columns: [receivable ? 'Customer' : 'Vendor', 'Balance'], moneyColumns: [1], rows: [...balances].filter(([, b]) => b.amount).sort(([, a], [, b]) => a.name < b.name ? -1 : 1).map(([id, b]) => ({ id, cells: [b.name, b.amount] })),
      totals: [{ label: 'Control account balance', amount: report.control?.balance ?? 0 }] }
  }
  const total = items.reduce((n, i) => n + i.open, 0)
  const note = `Documents dated within the inclusive range, still open as of ${to}. Unapplied money is shown separately on customer/vendor balances; full subledger ${report.subledger / 100} ${homeCurrency()}, control ${(report.control?.balance ?? 0) / 100} ${homeCurrency()}.` + (report.allocationExceptions ? ' Review allocation exceptions on the full aging report.' : '')
  if (kind.endsWith('-summary')) {
    const buckets = items.some(i => i.bucket === null) ? [...report.buckets, 'Unaged'] : report.buckets
    const grouped = new Map<string, Data>()
    for (const i of items) {
      const r = grouped.get(i.contact_id) ?? { id: i.contact_id, name: i.contact, buckets: buckets.map(() => 0), total: 0 }
      r.buckets[buckets.indexOf(i.bucket ?? 'Unaged')] += i.open; r.total += i.open; grouped.set(i.contact_id, r)
    }
    return { note, columns: [receivable ? 'Customer' : 'Vendor', ...buckets, 'Open'],
      moneyColumns: Array.from({ length: buckets.length + 1 }, (_, i) => i + 1),
      rows: [...grouped.values()].map(r => ({ id: r.id, cells: [r.name, ...r.buckets, r.total] })), totals: [{ label: 'Open documents', amount: total }] }
  }
  return { note, columns: ['Date', 'Reference', receivable ? 'Customer' : 'Vendor', 'Due', 'Bucket', 'Original', 'Open'], moneyColumns: [5, 6],
    rows: items.map(i => ({ id: i.id, cells: [i.doc_date, i.ref, i.contact, i.due_date, i.bucket ?? (i.open < 0 ? 'Overapplied' : 'Unaged'), i.total_cents, i.open], record: `${receivable ? 'invoice' : 'bill'}:${i.id}` })), totals: [{ label: 'Open documents', amount: total }] }
}
