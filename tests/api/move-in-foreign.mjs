// An invented UK translator leaves the old books with an invoice in euros and a
// bill in dollars. Pantry must keep what each is written in, so that the bank's
// own pounds settle them and the difference is an exchange gain or loss.
// Every expected figure is worked out by hand.
import assert from 'node:assert/strict'
import { tables, tablesDoor } from './move-in-tables.mjs'

const table = 'Hollis month-end table of 31 October 2026'
const line = (...cells) => cells.join(',') + '\n'
const heads = line('number', 'party', 'date', 'due', 'open', 'original', 'account', 'taxDecision', 'currency', 'foreignOpen', 'rate', 'rateSource')

// EUR 2,300.00 at 0.86 is 1,978.00, and USD 120.00 at 0.75 is 90.00.
// Bank 8,215.40 + debtors 3,418.00 = creditors 90.00 + VAT 512.40 + brought forward 11,031.00.
export const foreignTables = {
  ...tables,
  customers: tables.customers + line('Kessler Verlag GmbH', 'kessler@example.test', '30'),
  vendors: tables.vendors + line('LexTools Inc'),
  openInvoices: heads + line('0000412', 'Harbour Press Ltd', '2026-10-12', '2026-11-11', '1440.00', '1440.00', 'Trade debtors', 'included', '', '', '', '')
    + line('0000409', 'Kessler Verlag GmbH', '2026-10-05', '2026-11-04', '1978.00', '1978.00', 'Trade debtors', 'non-taxable', 'EUR', '2300.00', '0.86', table),
  unpaidBills: heads + line('LT-20931', 'LexTools Inc', '2026-10-13', '2026-11-12', '90.00', '90.00', 'Trade creditors', 'non-taxable', 'USD', '120.00', '0.75', table),
  trialBalance: line('account', 'debit', 'credit') + line('Current account', '8215.40', '') + line('Trade debtors', '3418.00', '') + line('Trade creditors', '', '90.00') + line('VAT owed', '', '512.40') + line('Profit brought forward', '', '11031.00'),
}

export async function moveInForeign(t) {
  const { h, read, write, untilDone, signOff, bring } = await tablesDoor(t)
  const { preview, staged, move } = await bring(foreignTables)
  assert.equal(preview.counts.openInvoices.accepted, 2)

  // A rate upside down, or a currency without its rate, never comes in as pounds.
  const wrong = async (from, to) => (await read('move_in.preview', { ...move, files: { ...foreignTables, openInvoices: foreignTables.openInvoices.replace(from, to) } })).refused.map(r => r.reason).join(' ')
  assert.match(await wrong('0.86,', '1.16,'), /not the open amount. rate is GBP for one EUR/)
  assert.match(await wrong('EUR,2300.00,0.86,', 'EUR,2300.00,,'), /Missing: rate/)

  // Taken out again, no amount or rate is left behind.
  await untilDone('move_in.undo', 'undone', staged.id)
  for (const name of ['pt_invoices', 'pt_bills', 'pt_currency_documents', 'pt_currency_rates']) assert.equal((await h.db.prepare(`SELECT count(*) AS n FROM ${name}`).first()).n, 0, name)
  await untilDone('move_in.continue', 'completed', (await write('move_in.stage', { ...move, fingerprint: (await read('move_in.preview', move)).fingerprint })).id)
  await signOff()

  const open = (await read('currency.inspect', { asOf: '2026-11-01' })).open
  assert.deepEqual(open.map(o => [o.number, o.currency, o.foreignOpen, o.bookOpen, o.rateSource]).sort(), [['0000409', 'EUR', 230000, 197800, table], ['LT-20931', 'USD', 12000, 9000, table]])

  // 1,960.50 arrives for the euros after 6.00 of bank fees: 1,966.50 against 1,978.00 is a loss of 11.50.
  const books = await read('books.inspect'), account = code => books.accounts.find(a => a.code === code).id, bank = (await read('move_in.inspect')).banks[0].id
  const [invoice, bill] = ['0000409', 'LT-20931'].map(number => open.find(o => o.number === number).id)
  await write('receipt.record', { invoiceId: invoice, bankAccountId: bank, date: '2026-11-04', amount: '1960.50', foreignAmount: '2300.00', fee: { amount: '6.00', accountId: account('6400') }, exchangeAccountId: account('4950'), reference: 'KESSLER 0000409' })
  // 93.64 leaves for the dollars, 1.84 of it the bank's fee: 91.80 against 90.00 is a loss of 1.80.
  await write('bill.payment.record', { billId: bill, bankAccountId: bank, date: '2026-11-05', amount: '93.64', foreignAmount: '120.00', fee: { amount: '1.84', accountId: account('6400') }, exchangeAccountId: account('4950'), reference: 'LEXTOOLS' })
  const month = await read('currency.inspect', { asOf: '2026-11-30', from: '2026-11-01' })
  assert.deepEqual([month.open, month.realizedGain], [[], -1330])
}
