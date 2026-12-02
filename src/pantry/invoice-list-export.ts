import { homeCurrency } from '../money'
import type { Data } from './core'
import { invoiceFields } from './invoice-fields'
import { csv, csvNumber } from './portability/format'

export function invoiceListCsv(invoices: Data[]) {
  const rows = invoices.map(invoice => ({ invoice, fields: new Map(invoiceFields(invoice).map(({ key, value }) => [key, value])) }))
  const keys = [...new Set(rows.flatMap(({ fields }) => [...fields.keys()]))].sort()
  const currency = homeCurrency()
  const headers = ['Customer', 'Number', 'Kind', 'Issue date', 'Due date', `Total (${currency})`, `Open balance (${currency})`, 'Status', ...keys.map(key => `custom:${key}`)]
  const body = csv([headers, ...rows.map(({ invoice: i, fields }) => [
    i.customer_name, i.number, i.kind, i.issue_date, i.due_date, csvNumber(i.kind === 'credit' ? -i.total_cents : i.total_cents),
    ['issued', 'void'].includes(i.status) ? csvNumber(i.open_cents) : '', i.status,
    ...keys.map(key => fields.get(key)),
  ])])
  return new Response(body, { headers: {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="pantry-invoices.csv"',
    'cache-control': 'no-store',
  } })
}
