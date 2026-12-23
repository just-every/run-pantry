// An invented UK translator leaves the old books with an invoice in euros and a
// bill in dollars. Pantry must keep what each is written in, so that the bank's
// own pounds settle them and the difference is an exchange gain or loss.
// Every expected figure is worked out by hand.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, error } from './close-routine.mjs'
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

// The same company also holds EUR 900.00 a customer paid ahead at 0.86, which is 774.00.
// It lowers the debtors from 3,418.00 to 2,644.00 and the profit brought forward with them.
const heldTables = {
  ...foreignTables,
  customers: foreignTables.customers + line('Ateliers Morvan SARL', 'morvan@example.test', '30'),
  openInvoices: foreignTables.openInvoices + line('AHEAD-1', 'Ateliers Morvan SARL', '2026-10-20', '', '-774.00', '-774.00', 'Trade debtors', 'non-taxable', 'EUR', '-900.00', '0.86', table),
  trialBalance: foreignTables.trialBalance.replace('3418.00', '2644.00').replace('11031.00', '10257.00'),
}

export async function moveInPaidAhead(t) {
  const { h, ask, adopt, read, write, refused, signOff, bring } = await tablesDoor(t)
  await bring(heldTables)
  await signOff()
  const arrived = await read('move_in.inspect')
  assert.deepEqual([arrived.receivables.open, arrived.receivables.credits, arrived.receivables.net, arrived.receivables.agrees], [341800, 77400, 264400, true])
  const [credit] = arrived.credits, books = await read('books.inspect'), account = code => books.accounts.find(a => a.code === code).id
  assert.deepEqual([credit.party, credit.number, credit.remaining], ['Ateliers Morvan SARL', 'AHEAD-1', 77400])

  // The job is billed at EUR 1,500.00 and 0.862, which is 1,293.00. The 900.00 paid ahead goes against it at what it came in for.
  const customerId = (await h.db.prepare("SELECT id FROM pt_contacts WHERE name = 'Ateliers Morvan SARL'").first()).id
  const sale = await write('invoice.issue', { customerId, issueDate: '2026-11-10', currency: 'EUR', rate: { value: '0.862', source: table }, lines: [{ description: 'Catalogue', rate: '1500.00', accountId: account('4000'), taxCode: 'exempt' }] })
  const use = { kind: 'customer', creditId: credit.creditId, targetId: sale.id, date: '2026-11-10' }
  assert.equal((await refused('credit.apply', { ...use, amount: '774.00' })).code, 'foreign_amount_needed')
  assert.equal((await refused('credit.apply', { ...use, foreignAmount: '900.01' })).code, 'more_than_open')
  const applied = await write('credit.apply', { ...use, foreignAmount: '900.00' })
  assert.deepEqual([applied.applied, applied.remaining], [77400, 0])
  const open = (await read('currency.inspect', { asOf: '2026-11-10' })).open
  assert.deepEqual(open.filter(o => o.number === sale.number).map(o => [o.foreignOpen, o.bookOpen]), [[60000, 51900]])
  assert.equal(open.some(o => o.number === 'AHEAD-1'), false)

  // The owner approves, and the customer's mail asks for, what is left of the sale in euros. The mail names the whole sale too.
  await adopt(approvalPolicy())
  const send = { invoiceId: sale.id, idempotency_key: 'approved-mail' }, held = await ask('invoice.send', send)
  const { approval } = (await h.send('/agents/api/approvals/' + error(held).approval.id, undefined, { cookie: h.owner })).value
  assert.match(JSON.stringify(approval.summary), new RegExp(`Email invoice ${sale.number}, 600\\.00 EUR due `))
  assert.equal((await decide(h, held, 'approve')).state, 'executed')
  assert.equal((await ask('invoice.send', send)).value.result.structuredContent.accepted, 1)
  await adopt(autonomousPolicy())
  assert.match(h.mail.at(-1).subject, /€600\.00 due/)
  assert.match(h.mail.at(-1).text, /for €1,500\.00, due .+ €600\.00 of it is left to pay\./)
  const [issued, copy] = h.mail.at(-1).attachments.map(a => Buffer.from(a.content, 'base64').toString('latin1')), euros = amount => '\\200' + amount + ')'
  assert.ok(issued.includes(euros('1,500.00')) && !issued.includes('(Credited)'))
  for (const words of ['(Copy of Invoice ' + sale.number + ')', '(Credited)', '(-' + euros('900.00'), '(' + euros('600.00')]) assert.ok(copy.includes(words), words)
  assert.ok(!copy.includes('(Paid)'))

  // The last EUR 600.00 brings 515.40 before a 6.00 fee: 3.60 under the 519.00 the books still held.
  const bank = arrived.banks[0].id
  await write('receipt.record', { invoiceId: sale.id, bankAccountId: bank, date: '2026-11-26', amount: '509.40', foreignAmount: '600.00', fee: { amount: '6.00', accountId: account('6400') }, exchangeAccountId: account('4950'), reference: 'MORVAN' })
  const month = await read('currency.inspect', { asOf: '2026-11-30', from: '2026-11-01' })
  assert.deepEqual([month.open.some(o => o.number === sale.number), month.realizedGain], [false, -360])
}

export async function moveInForeign(t) {
  const { h, read, write, refused, untilDone, signOff, bring } = await tablesDoor(t)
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

  // The customer has the old product's invoice. Pantry's copy holds only the opening balance in pounds, so it never goes out.
  const moved = open.find(o => o.number === '0000409').id
  assert.equal((await refused('invoice.send', { invoiceId: moved })).code, 'foreign_invoice')
  await assert.rejects(h.command('invoice.send', { id: moved }), /book currency only/)
  assert.equal(h.mail.length, 0)

  // 1,960.50 arrives for the euros after 6.00 of bank fees: 1,966.50 against 1,978.00 is a loss of 11.50.
  const books = await read('books.inspect'), account = code => books.accounts.find(a => a.code === code).id, bank = (await read('move_in.inspect')).banks[0].id
  const [invoice, bill] = ['0000409', 'LT-20931'].map(number => open.find(o => o.number === number).id)
  await write('receipt.record', { invoiceId: invoice, bankAccountId: bank, date: '2026-11-04', amount: '1960.50', foreignAmount: '2300.00', fee: { amount: '6.00', accountId: account('6400') }, exchangeAccountId: account('4950'), reference: 'KESSLER 0000409' })
  // 93.64 leaves for the dollars, 1.84 of it the bank's fee: 91.80 against 90.00 is a loss of 1.80.
  await write('bill.payment.record', { billId: bill, bankAccountId: bank, date: '2026-11-05', amount: '93.64', foreignAmount: '120.00', fee: { amount: '1.84', accountId: account('6400') }, exchangeAccountId: account('4950'), reference: 'LEXTOOLS' })
  const month = await read('currency.inspect', { asOf: '2026-11-30', from: '2026-11-01' })
  assert.deepEqual([month.open, month.realizedGain], [[], -1330])
}
