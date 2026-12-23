// A Canadian invoice names the tax its province charges: HST in Ontario, GST in Alberta.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

export async function canadianNames(t) {
  const { h, write, acct, contact, sell } = await studio(t, { legalName: 'Larch Lane Design Inc.', currency: 'CAD', taxMethod: 'accrual' })
  const code = async (name, treatment, rate) => (await write('tax.code.record', { name, country: 'CA', taxName: 'GST', treatment, ...(rate ? { rate } : {}) })).id
  const hst = await code('HST Ontario', 'standard', '13'), gst = await code('GST', 'reduced', '5'), abroad = await code('Export', 'zero')
  const customer = await contact('customer', 'Mill Street Interiors')
  const printed = async (...lines) => {
    const { id } = await sell(customer, '2026-07-10', ...lines)
    const row = await h.db.prepare('SELECT document FROM pt_invoice_documents WHERE invoice_id = ?').bind(id).first()
    return JSON.parse(row.document).totals[1]
  }
  assert.ok(acct['4000'])
  assert.deepEqual(await printed(['Signs', '100', hst]), ['HST 13%', 'CA$13.00'])
  assert.deepEqual(await printed(['Signs', '100', gst]), ['GST 5%', 'CA$5.00'])
  assert.equal((await printed(['Catalogue', '100', abroad]))[0], 'GST')
  assert.deepEqual(await printed(['Signs', '100', hst], ['Work in Calgary', '100', gst]), ['GST/HST', 'CA$18.00'])
}
