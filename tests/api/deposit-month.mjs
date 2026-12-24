// A customer pays before any invoice, in euros and in pounds. The bookkeeper holds
// the money as a liability and sets it against the invoice once the work is billed.
// Every expected figure is worked out by hand.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

export async function depositMonth(t) {
  const { h, read, write, refused, acct, bank, contact } = await studio(t, { legalName: 'Tidewater Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const held = (await write('account.record', { code: '2300', name: 'Customers paid ahead', type: 'liability' })).id
  const exchange = (await write('account.record', { code: '4950', name: 'Exchange differences', type: 'income' })).id
  const customerId = await contact('customer', 'Norrland Forlag AB'), other = await contact('customer', 'Local Books Ltd')
  const paidAhead = more => ({ customerId, bankAccountId: bank.id, liabilityAccountId: held, date: '2026-11-17', reference: 'NORRLAND PREPAID', amount: '424.00', ...more })
  const balance = async (code, to) => (await h.db.prepare(`SELECT COALESCE(SUM(l.debit_cents-l.credit_cents),0) n FROM pt_journal_lines l
    JOIN pt_journal_entries e ON e.id=l.entry_id AND e.status='posted' JOIN pt_accounts a ON a.id=l.account_id WHERE a.code=? AND e.entry_date<=?`).bind(code, to).first('n'))
  const waiting = async asOf => (await read('receivables.aging', { asOf })).depositsHeld

  // EUR 500.00 arrived as 424.00 after a 6.00 fee, so the bank paid 0.86 and 430.00 is owed to the customer.
  assert.equal(await waiting('2026-11-17'), undefined)
  const euros = { foreignAmount: '500.00', currency: 'EUR', fee: { amount: '6.00', accountId: acct['6400'] } }
  const deposit = await write('deposit.record', paidAhead(euros))
  assert.deepEqual([deposit.held, deposit.currency, deposit.foreignHeld], [43000, 'EUR', 50000])
  assert.equal((await refused('deposit.record', paidAhead(euros))).code, 'already_recorded')
  assert.deepEqual((await waiting('2026-11-17')).map(d => [d.depositId, d.remaining, d.currency, d.foreignRemaining, d.rate]), [[deposit.depositId, 43000, 'EUR', 50000, '0.86']])
  assert.deepEqual([await balance('1000', '2026-11-17'), await balance('2300', '2026-11-17'), await balance('6400', '2026-11-17'), await balance('4000', '2026-11-17')], [42400, -43000, 600, 0])

  // The job is EUR 800.00 at 0.87, which is 696.00. EUR 300.00 of the deposit is 258.00 as it
  // arrived and 261.00 on the invoice, a loss of 3.00. EUR 200.00 more is 172.00 against 174.00.
  const rate = { value: '0.87', source: 'Synthetic published table, 24 November' }
  const sale = await write('invoice.issue', { customerId, issueDate: '2026-11-24', currency: 'EUR', rate, lines: [{ description: 'Catalogue', rate: '800.00', accountId: acct['4000'], taxCode: 'exempt' }] })
  const use = { depositId: deposit.depositId, invoiceId: sale.id, date: '2026-11-24' }
  assert.equal((await refused('deposit.apply', { ...use, amount: '430.00' })).code, 'foreign_amount_needed')
  assert.equal((await refused('deposit.apply', { ...use, foreignAmount: '500.01', exchangeAccountId: exchange })).code, 'more_than_held')
  assert.equal((await refused('deposit.apply', { ...use, foreignAmount: '300.00' })).code, 'exchange_account_needed')
  const first = await write('deposit.apply', { ...use, foreignAmount: '300.00', exchangeAccountId: exchange })
  assert.deepEqual([first.applied, first.exchangeGain, first.invoiceOpen, first.stillHeld, first.foreignStillHeld], [25800, -300, 43500, 17200, 20000])
  assert.equal((await refused('deposit.apply', { ...use, foreignAmount: '300.00' })).code, 'more_than_held')

  // Set against the wrong invoice, it goes back to being held and can be used again.
  await write('receipt.reverse', { paymentId: first.id, date: '2026-11-24', reason: 'Meant for a later invoice' })
  assert.deepEqual((await waiting('2026-11-24')).map(d => [d.remaining, d.foreignRemaining]), [[43000, 50000]])
  const whole = await write('deposit.apply', { ...use, date: '2026-11-25', foreignAmount: '500.00' })
  assert.deepEqual([whole.applied, whole.exchangeGain, whole.invoiceOpen, whole.stillHeld], [43000, -500, 26100, 0])
  const open = (await read('currency.inspect', { asOf: '2026-11-30', from: '2026-11-01' }))
  assert.deepEqual([open.open.map(o => [o.foreignOpen, o.bookOpen]), open.realizedGain], [[[30000, 26100]], -500])
  assert.equal(await waiting('2026-11-30'), undefined)
  // What was held on an earlier day still reads as it stood then.
  assert.deepEqual((await waiting('2026-11-20')).map(d => d.remaining), [43000])

  // In pounds the amount is all it needs, and it never meets an invoice in euros or somebody else's.
  const pounds = await write('deposit.record', { ...paidAhead(), customerId: other, reference: 'LOCAL PREPAID', amount: '200.00' })
  assert.equal((await refused('deposit.apply', { depositId: pounds.depositId, invoiceId: sale.id, date: '2026-11-25', amount: '200.00' })).code, 'currencies_differ')
  const local = await write('invoice.issue', { customerId: other, issueDate: '2026-11-25', lines: [{ description: 'Leaflet', rate: '150.00', accountId: acct['4000'], taxCode: 'exempt' }] })
  const used = await write('deposit.apply', { depositId: pounds.depositId, invoiceId: local.id, date: '2026-11-25', amount: '150.00' })
  assert.deepEqual([used.applied, used.invoiceOpen, used.stillHeld], [15000, 0, 5000])

  // Bank 424.00 + 200.00. Held 50.00. Owed EUR 300.00 at 0.87. Sales 696.00 + 150.00.
  assert.deepEqual(await Promise.all(['1000', '1200', '2300', '4000', '4950', '6400'].map(code => balance(code, '2026-11-30'))), [62400, 26100, -5000, -84600, 500, 600])
  // What came in is what customers paid, once each, before the 6.00 fee: setting a deposit against an invoice is no new money.
  const came = (await read('receivables.aging', { asOf: '2026-11-30', receivedFrom: '2026-11-17' })).moneyReceived
  assert.deepEqual(came.currencies, [{ currency: 'EUR', received: 50000, receivedInBook: 43000, givenBack: 0, givenBackInBook: 0 },
    { currency: 'GBP', received: 20000, receivedInBook: 20000, givenBack: 0, givenBackInBook: 0 }])
  assert.deepEqual([came.receivedTotal, came.deposits, came.payments, came.feesKept], [63000, 63000, 0, 600])
  assert.deepEqual(came.received.map(r => [r.customer, r.kind, r.date, r.amount, r.inBook]).sort(),
    [['Local Books Ltd', 'deposit', '2026-11-17', 20000, 20000], ['Norrland Forlag AB', 'deposit', '2026-11-17', 50000, 43000]])
  assert.equal((await read('receivables.aging', { asOf: '2026-11-30' })).moneyReceived, undefined)
  // The owner's own page shows the deposit and leaves the euro one to its bookkeeper.
  const page = await h.view('customer-deposits')
  assert.deepEqual(page.deposits.map(d => d.remaining_cents).sort(), [0, 5000])
}
