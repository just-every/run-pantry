// A dollar invoice stays open over a month end and is brought to the closing rate.
// "Who owes us" must still answer for that very day, and agree with the books.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

export async function valuedReceivables(t) {
  const { read, write, acct, contact } = await studio(t, { legalName: 'Tidewater Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const exchange = (await write('account.record', { code: '4950', name: 'Exchange differences', type: 'income' })).id
  const rate = value => ({ value, source: 'Synthetic published table, November 2026' })
  // USD 390.00 at 0.752 is 293.28, and 296.40 at 0.76.
  await write('invoice.issue', { customerId: await contact('customer', 'Harbor Books LLC'), issueDate: '2026-11-12', currency: 'USD', rate: rate('0.752'), lines: [{ description: 'Leaflet', rate: '390.00', accountId: acct['4000'], taxCode: 'exempt' }] })
  const owed = async asOf => { const r = await read('receivables.aging', { asOf }); return [r.openTotal, r.valuation, r.controlBalance, r.unexplained, r.agrees] }
  assert.deepEqual(await owed('2026-11-30'), [29328, undefined, 29328, 0, true])
  await write('currency.revalue', { month: '2026-11', currency: 'USD', rate: rate('0.76'), exchangeAccountId: exchange })
  assert.deepEqual(await owed('2026-11-30'), [29328, 312, 29640, 0, true])
  assert.deepEqual(await owed('2026-12-01'), [29328, undefined, 29328, 0, true])
}
