// Hours somebody typed on the Time page, and an agent that writes the invoice:
// each hour is billed once, and the total is what the agent asked for.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

export async function hoursOnce(t) {
  const { h, read, write, refused, acct, contact } = await studio(t, { legalName: 'Larch Lane Design Inc.', currency: 'CAD', taxMethod: 'accrual' })
  const abroad = await contact('customer', 'Harbor Goods'), quiet = await contact('customer', 'No Hours Co')
  const service = await h.command('item.save', { name: 'Design hour', kind: 'service', rate: '110', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const project = await h.command('time-project.save', { customerId: abroad, name: 'Catalogue' })
  const typed = (date, hours) => h.command('time.save', { customerId: abroad, projectId: project.id, itemId: service.id, date, hours, note: 'late again' })
  const [first, second] = [await typed('2026-07-06', '7.5'), await typed('2026-07-07', '2')]
  const waits = async () => (await read('receivables.aging', { asOf: '2026-07-31' })).hoursNotBilled
  assert.deepEqual(await waits(), [{ customerId: abroad, customer: 'Harbor Goods', hours: 9.5, atItemRates: 104500 }])

  const line = quantity => ({ description: 'Catalogue design', quantity, rate: '110', accountId: acct['4000'], taxCode: 'exempt' })
  const sale = { customerId: abroad, issueDate: '2026-07-31', lines: [line('7.5')], currency: 'USD', rate: { value: '1.4', source: 'Bank rate list' } }
  const told = await refused('invoice.issue', sale)
  assert.equal(told.code, 'hours_waiting')
  for (const entry of [first, second]) assert.ok(told.next.includes(entry.id))
  assert.doesNotMatch(told.next, /late again/)
  assert.equal((await h.view('sales')).invoices.length, 0)

  // The lines are the whole sale: 7.5 × USD 110 at 1.4. The named hours are used up and the others wait.
  const issued = await write('invoice.issue', { ...sale, hoursBilled: [first.id] })
  assert.equal(issued.total, 115500)
  const document = async id => JSON.parse((await h.db.prepare('SELECT document FROM pt_invoice_documents WHERE invoice_id = ?').bind(id).first()).document)
  assert.deepEqual((await document(issued.id)).lines, [{ description: 'Catalogue design', quantity: '7.5 × $110.00', amount: '$825.00' }])
  assert.deepEqual((await waits())[0].hours, 2)
  assert.match((await refused('invoice.issue', { ...sale, hoursBilled: [first.id] })).next, /Leave hoursBilled out/)
  assert.equal((await write('invoice.issue', { customerId: abroad, issueDate: '2026-07-31', lines: [{ ...line('1'), description: 'Hosting' }], hoursBilled: [] })).total, 11000)
  assert.equal((await waits())[0].hours, 2)

  // A wrong invoice is voided: its hours wait again and the right one takes them.
  await write('invoice.void', { invoiceId: issued.id, date: '2026-07-31', reason: 'Wrong rate' })
  assert.equal((await waits())[0].hours, 9.5)
  await write('invoice.issue', { ...sale, lines: [line('9.5')], hoursBilled: [first.id, second.id] })
  assert.equal(await waits(), undefined)

  // Nobody is asked about hours where none wait.
  assert.equal((await write('invoice.issue', { customerId: quiet, issueDate: '2026-07-31', lines: [line('1')] })).total, 11000)
}
