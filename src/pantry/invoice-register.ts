import type { Data } from './core'
import { invoiceFields } from './invoice-fields'
import { csv, csvNumber } from './portability/format'

export function invoiceRegister(invoices: Data[]) {
  const rows = invoices.map(invoice => ({
    invoice,
    fields: new Map(invoiceFields(invoice).map(({ key, value }) => [key, value])),
  }))
  const keys = [...new Set(rows.flatMap(({ fields }) => [...fields.keys()]))].sort()
  return csv([
    ['Kind', 'Number', 'Customer', 'Issue date', 'Due date', 'Status', 'Amount (USD)', ...keys.map(key => `Custom field: ${key}`)],
    ...rows.map(({ invoice: i, fields }) => [
      i.kind, i.number, i.customer_name, i.issue_date, i.due_date, i.status,
      csvNumber(i.kind === 'credit' ? -i.total_cents : i.total_cents),
      ...keys.map(key => fields.get(key)),
    ]),
  ])
}
