import type { Data } from './core'
import { invoiceFields } from './invoice-fields'
import { csv, csvNumber } from './portability/format'

export function invoiceListCsv(invoices: Data[]) {
  const rows = invoices.map(invoice => ({ invoice, fields: new Map(invoiceFields(invoice).map(({ key, value }) => [key, value])) }))
  const keys = [...new Set(rows.flatMap(({ fields }) => [...fields.keys()]))].sort()
  const headers = ['Customer', 'Number', 'Kind', 'Issue date', 'Due date', 'Total (USD)', 'Open balance (USD)', 'Status', ...keys.map(key => `custom:${key}`)]
  const body = csv([headers]) + rows.map(({ invoice: i, fields }) => csv([[
    i.customer_name, i.number, i.kind, i.issue_date, i.due_date, csvNumber(i.total_cents),
    ['issued', 'void'].includes(i.status) ? csvNumber(i.open_cents) : '', i.status,
    ...keys.map(key => fields.get(key)),
  ]])).join('')
  return new Response(body, { headers: {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="pantry-invoices.csv"',
    'cache-control': 'no-store',
  } })
}
