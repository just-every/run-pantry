// Read an authenticated Pantry sales snapshot from stdin. This report has no
// server credentials and sees only the invoice rows in that snapshot.
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const csv = args[0] === '--csv'
if (csv) args.shift()
if (args.length > 1 || args[0]?.startsWith('--')) {
  console.error('Usage: node delivery-runs.mjs [--csv] [delivery-run search] < sales.json')
  process.exit(2)
}
const search = (args[0] ?? '').trim().toLowerCase()
const { invoices } = JSON.parse(readFileSync(0, 'utf8'))
if (!Array.isArray(invoices)) {
  console.error('Expected the JSON response from /api/pantry/sales.')
  process.exit(1)
}
const rows = invoices.filter(invoice => invoice.kind === 'invoice').flatMap(invoice => {
  const run = JSON.parse(invoice.document_values ?? '{}').delivery_run
  if (!run || !run.toLowerCase().includes(search)) return []
  return [{ invoice: invoice.number, customer: invoice.customer_name, status: invoice.status, deliveryRun: run }]
})
const cell = value => {
  const text = String(value ?? '')
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}
if (csv) {
  process.stdout.write([['Invoice', 'Customer', 'Status', 'Delivery run'], ...rows.map(Object.values)]
    .map(row => row.map(cell).join(',')).join('\r\n') + '\r\n')
} else {
  console.log(JSON.stringify(rows, null, 2))
}
