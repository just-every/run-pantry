import type { Data } from './core'
import { invoiceFields } from './invoice-fields'
import { invoiceListRows } from './invoices'
import { csv, csvNumber } from './portability/format'

export function invoiceRegisterRows(db: D1Database) {
  return invoiceListRows(db, `i.kind, i.number, c.name AS customer_name, i.issue_date, i.due_date,
    CASE WHEN i.void_date IS NULL THEN i.status ELSE 'void' END AS status, i.total_cents,
    json_object('fields', json_extract(i.document_template, '$.fields')) AS document_template, i.document_values`)
}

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
