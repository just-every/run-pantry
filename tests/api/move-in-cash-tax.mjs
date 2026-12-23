// An Australian company that counts GST when it is paid leaves Xero with open
// invoices, bills and credits. The bookkeeper brings them in through the agent
// door and matches Xero's tax names. Every figure below was worked out by hand
// from the documents. All of it is synthetic.
//
//  A1 1,100.00 = 1,000.00 + 100.00                       paid Sep
//  A2 366.66 = 333.33 + 33.33                            paid 100.00 Sep, 100.00 Oct, 166.66 Nov: 90.91 + 9.09, 90.91 + 9.09, 151.51 + 15.15
//  A3 1,100.00, 660.00 paid before the move, open 400.00 + 40.00     paid Oct
//  A4 500.00 + 50.00, and 200.00 GST free, dated in the earlier year  paid Oct
//  A5 200.00 + 20.00                                     written off Nov
//  A6 500.00 + 50.00                                     paid Sep, reversed Oct, paid Nov
//  A7 credit of 100.00 + 10.00                           used on A8 (300.00 + 30.00) Sep. The rest of A8 is paid Oct
//  A10 77.00, whose tax does not add up in the file      paid Nov, stays named until the owner decides
//  B1 rent of 800.00 + 80.00                             paid half Sep, half Oct
//  B2 400.00 + 40.00 and 200.00 + 20.00                  55.00 by supplier credit B3 (50.00 + 5.00) and 605.00 paid, Nov
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide } from './close-routine.mjs'
import { door } from './move-in-guards.mjs'
import { carried } from './owner-today.mjs'

const table = {
  // [net sales, tax on sales, net purchases, tax on purchases, owed, cash profit]
  '2026-09': [159091, 15909, 40000, 4000, 11909, 119091],
  '2026-10': [89091, 6909, 40000, 4000, 2909, 49091],
  '2026-11': [65151, 6515, 55000, 5500, 1015, 8151],
}
// GST on the cash basis: 1,000.00 came in, 178.33 of it inside open items. What is paid brings it back.
const gstAt = { '2026-08-31': 82167, '2026-09-30': 94076, '2026-10-31': 96985, '2026-11-30': 100000 }

const head = '*ContactName,EmailAddress,*InvoiceNumber,*InvoiceDate,*DueDate,Total,TaxTotal,InvoiceAmountPaid,InvoiceAmountDue,*Description,*Quantity,*UnitAmount,LineAmount,*AccountCode,*TaxType,TaxAmount,Currency,Type,Status\n'
const rows = (type, party, number, day, total, taxTotal, due, lines) => lines.map(([what, net, tax, code, name]) => [party, '', number, day, '30/09/2026', total, taxTotal, (total - due).toFixed(2), due, what, 1, net, net, code, name, tax, 'AUD', type, 'Awaiting Payment'].join(',') + '\n').join('')
const sale = (number, day, total, tax, due, ...lines) => rows('Sales invoice', 'Wattle Books', number, day, total, tax, due, lines)
const files = {
  accounts: '*Code,*Name,*Type,*Tax Code\n' + ['090,Cheque Account,Bank', '200,Sales,Revenue', '260,Other Revenue,Revenue', '400,Advertising,Expense', '453,Office Expenses,Expense', '469,Rent,Expense', '600,Bad Debts,Expense', '610,Accounts Receivable,Accounts Receivable', '800,Accounts Payable,Accounts Payable', '820,GST,GST', '960,Retained Earnings,Retained Earnings'].map(a => a + ',BAS Excluded\n').join(''),
  contacts: '*ContactName,AccountNumber,EmailAddress\nWattle Books,,wattle@example.test\nBanksia Properties,,\nGum Tree Media,,\n',
  invoices: head + sale('A1', '03/08/2026', '1100.00', '100.00', '1100.00', ['Design', '1000.00', '100.00', 200, 'GST on Income']) + sale('A2', '04/08/2026', '366.66', '33.33', '366.66', ['Design', '333.33', '33.33', 200, 'GST on Income'])
    + sale('A3', '05/08/2026', '1100.00', '100.00', '440.00', ['Design', '1000.00', '100.00', 200, 'GST on Income']) + sale('A4', '10/06/2026', '750.00', '50.00', '750.00', ['Design', '500.00', '50.00', 200, 'GST on Income'], ['Export work', '200.00', '0.00', 260, 'GST Free Income'])
    + sale('A5', '06/08/2026', '220.00', '20.00', '220.00', ['Design', '200.00', '20.00', 200, 'GST on Income']) + sale('A6', '07/08/2026', '550.00', '50.00', '550.00', ['Design', '500.00', '50.00', 200, 'GST on Income'])
    + rows('Sales credit note', 'Wattle Books', 'A7', '20/08/2026', '110.00', '10.00', '110.00', [['Returned proofs', '100.00', '10.00', 200, 'GST on Income']]) + sale('A8', '21/08/2026', '330.00', '30.00', '330.00', ['Design', '300.00', '30.00', 200, 'GST on Income'])
    + sale('A10', '22/08/2026', '77.00', '9.00', '77.00', ['Design', '70.00', '7.00', 200, 'GST on Income']),
  bills: head + rows('Bill', 'Banksia Properties', 'B1', '01/08/2026', '880.00', '80.00', '880.00', [['Rent', '800.00', '80.00', 469, 'GST on Expenses']])
    + rows('Bill', 'Gum Tree Media', 'B2', '12/08/2026', '660.00', '60.00', '660.00', [['Campaign', '400.00', '40.00', 400, 'GST on Expenses'], ['Printing', '200.00', '20.00', 453, 'GST on Expenses']])
    + rows('Bill credit note', 'Gum Tree Media', 'B3', '15/08/2026', '55.00', '5.00', '55.00', [['Campaign short', '50.00', '5.00', 400, 'GST on Expenses']]),
  trialBalance: 'Trial Balance\nWattle Lane Pty Ltd\nAs at 31 August 2026\n\nAccount,Debit,Credit\nSales (200),,7588.66\nAdvertising (400),350.00,\nOffice Expenses (453),200.00,\nRent (469),800.00,\nCheque Account (090),10000.00,\nAccounts Receivable (610),3723.66,\nAccounts Payable (800),,1485.00\nGST (820),,1000.00\nRetained Earnings (960),,5000.00\nTotal,15073.66,15073.66\n',
  bankTransactions: 'Account Transactions\nWattle Lane Pty Ltd\nFor the period 1 August 2026 to 31 August 2026\n\nDate,Source,Description,Reference,Debit,Credit,Running Balance\nCheque Account (090)\nOpening Balance,,,,,,10000.00\nClosing Balance,,,,,,10000.00\n',
}

export async function movedInCashTax(t) {
  const { h, ask, adopt, today, read, write, refused, untilDone } = await door(t, { legalName: 'Wattle Lane Pty Ltd', entityType: 'other', state: undefined, currency: 'AUD', fiscalYearStart: 7, taxMethod: 'cash', booksStart: '2026-08-31', timeZone: 'Australia/Sydney' })
  const move = { source: 'xero', files, banks: [{ account: 'Cheque Account', institution: 'Synthetic Bank', last4: '1190', statementBalance: '10000.00' }], stop: [] }, preview = await read('move_in.preview', move)
  assert.equal(preview.ready, true, JSON.stringify(preview))
  await untilDone('move_in.continue', 'completed', (await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })).id)

  // The files name the tax. A person or an agent says which code each name stands for, and nothing is guessed.
  const items = await read('move_in.items')
  assert.deepEqual([items.counts.lacking, items.oldTaxNames.map(n => [n.name, n.net, n.tax]).sort()], [12, [['GST Free Income', 20000, 0], ['GST on Expenses', 145000, 14500], ['GST on Income', 333333, 33333]]])
  const { id: taxed } = await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' }), { id: free } = await write('tax.code.record', { name: 'GST free', country: 'AU', taxName: 'GST', treatment: 'zero' })
  await refused('move_in.split', { taxNames: [{ name: 'GST on Income', taxCode: free }] })
  const named = await write('move_in.split', { taxNames: [{ name: 'GST on Income', taxCode: taxed }, { name: 'GST on Expenses', taxCode: taxed }, { name: 'GST Free Income', taxCode: free }], earlierReturns: 'when-paid' })
  assert.deepEqual([named.counting, named.waitingForOwner], [11, 0])
  const [cut] = (await h.view('move-in')).cutovers
  await h.command('move-in.accept', { id: cut.id, revision: cut.revision })

  const all = async sql => Object.fromEntries((await h.db.prepare(sql).all()).results.map(r => [r.name, r.id])), sales = await all('SELECT number AS name, id FROM pt_invoices'), bills = await all('SELECT reference AS name, id FROM pt_bills'), credits = await all('SELECT reference AS name, id FROM pt_vendor_credits'), accounts = await all('SELECT code AS name, id FROM pt_accounts')
  const bankAccountId = (await read('move_in.inspect')).banks[0].id
  const receive = (number, date, amount) => write('receipt.record', { invoiceId: sales[number], bankAccountId, date, amount, reference: number + ' ' + date }), pay = (number, date, amount) => write('bill.payment.record', { billId: bills[number], bankAccountId, date, amount, reference: number + ' ' + date })
  await receive('A1', '2026-09-03', '1100.00'); await receive('A2', '2026-09-04', '100.00'); const bounced = await receive('A6', '2026-09-07', '550.00')
  await write('credit.apply', { kind: 'customer', creditId: sales.A7, targetId: sales.A8, date: '2026-09-08', amount: '110.00' }); await pay('B1', '2026-09-10', '440.00')
  await receive('A2', '2026-10-05', '100.00'); await receive('A3', '2026-10-06', '440.00'); await receive('A4', '2026-10-07', '750.00'); await write('receipt.reverse', { paymentId: bounced.id, date: '2026-10-08', reason: 'The bank returned it' })
  await receive('A8', '2026-10-09', '220.00'); await pay('B1', '2026-10-12', '440.00')
  await receive('A2', '2026-11-03', '166.66'); await receive('A6', '2026-11-04', '550.00'); await receive('A10', '2026-11-05', '77.00')
  await write('credit.apply', { kind: 'supplier', creditId: credits.B3, targetId: bills.B2, date: '2026-11-06', amount: '55.00' }); await pay('B2', '2026-11-09', '605.00')
  // The owner writes A5 off. An agent never can.
  let lost = await h.command('write-off.prepare', { invoiceId: sales.A5, date: '2026-11-20', accountId: accounts['600'], reason: 'Customer closed' })
  lost = await h.command('invoice.approve', { id: lost.id, revision: lost.revision }); await h.command('invoice.issue', { id: lost.id })

  const range = month => ({ from: month + '-01', to: month + (month === '2026-10' ? '-31' : '-30') }), tax = (month, basis = 'cash') => read('tax.inspect', { ...range(month), basis })
  const profit = async (month, basis = 'cash') => (await h.view(`reports/profit-and-loss?from=${range(month).from}&to=${range(month).to}&basis=${basis}`)).netIncome
  const net = (report, side) => report.entries.filter(e => e.side === side).reduce((n, e) => n + e.net, 0)
  const figures = async month => { const r = await tax(month); assert.equal(r.ledger.ties, true, month); return [net(r, 'sales'), r.taxOnSales, net(r, 'purchases'), r.taxOnPurchases, r.owed, await profit(month)] }
  for (const [month, expected] of Object.entries(table)) {
    assert.deepEqual(await figures(month), expected, month)
    assert.equal((await h.view(`package/${month}?basis=cash`)).profitAndLoss.period.netIncome, expected[5], 'package ' + month)
    // On the invoice date all of it belongs to the old books. Only the bad debt is new.
    const accrual = await tax(month, 'accrual')
    assert.deepEqual([accrual.owed, accrual.entries.length, accrual.movedIn, await profit(month, 'accrual')], [0, 0, null, month === '2026-11' ? -22000 : 0])
  }
  for (const [day, expected] of Object.entries(gstAt)) { const r = await h.view(`reports/trial-balance?to=${day}&basis=cash`), gst = r.rows.find(a => a.code === '820'); assert.equal(gst.credit - gst.debit, expected, day) }
  // The books as signed are still the old trial balance.
  assert.deepEqual((await h.view('reports/trial-balance?to=2026-08-31&basis=accrual')).rows.map(r => [r.code, r.debit - r.credit]).filter(r => r[1]).sort(),
    [['090', 1000000], ['200', -758866], ['400', 35000], ['453', 20000], ['469', 80000], ['610', 372366], ['800', -148500], ['820', -100000], ['960', -500000]])

  // One payment still waits, and an agent can see for what. The invoice turns up late, so the owner says where it counts.
  const [open] = (await read('move_in.items', { state: 'lacking' })).items
  assert.deepEqual([open.number, open.settled.map(s => [s.date, s.amount, s.waitsFor]), (await tax('2026-11')).movedIn.items.map(i => [i.number, i.amount])], ['A10', [['2026-11-05', 7700, ['split']]], [['A10', 7700]]])
  // This owner reads such a call first, in words: whose invoice, its amounts, account and tax code. No ID and no yes for a filed month.
  const lines = { items: [{ kind: 'invoice', id: open.id, lines: [{ description: 'Design', accountId: accounts['200'], net: '70.00', tax: '7.00', taxCode: taxed }] }], earlierReturns: 'when-paid', evidence: 'The invoice itself', idempotency_key: 'late-lines' }
  await adopt(approvalPolicy())
  const pending = await ask('move_in.split', lines), held = (await today(carried(pending))).value
  assert.deepEqual([held.state, held.ask], ['pending', { title: 'Say what moved-in open items are made of', subject: 'Wattle Books', lines: ['Say what A10 from the earlier books is made of', 'A10, Wattle Books: AUD 77.00 open at the move',
    'A10, Design: AUD 70.00 and tax 7.00, account 200 Sales, tax code GST 10%', 'The old tax returns counted tax when it was paid, so this tax is still to come', 'From: The invoice itself',
    'What was paid in a month that ended counts only once you say from when, on the Move in page', 'The opening balances stay as signed'] }])
  assert.equal((await decide(h, pending, 'approve')).state, 'executed')
  await adopt(autonomousPolicy())
  const late = await read('move_in.split', lines)
  assert.deepEqual([late.waitingForOwner, late.touches[0].days, await figures('2026-11')], [1, ['2026-11-05'], table['2026-11']])

  // While no tax basis is declared, both reads ask for it, the page shows the choice that waits, and lines that are known are not called missing.
  await h.db.prepare("UPDATE pt_entity SET tax_method = 'undeclared'").run()
  const [listed, unsaid, inspected] = [await read('move_in.items'), await read('tax.inspect', range('2026-11')), await read('move_in.inspect')]
  assert.match(listed.next, /^The company has declared no tax basis\. .*decides at \/app\/move-in/); assert.doesNotMatch(listed.next, /missing split|needs none/)
  assert.deepEqual([unsaid.movedIn, unsaid.basis.sales, inspected.taxInOpenItems.waitingForOwner, (await h.view('move-in/items')).needed], [null, 'accrual', 1, true]); assert.match(unsaid.next, /declared no tax basis.*basis cash/)
  const chosen = await tax('2026-11')
  assert.deepEqual([chosen.movedIn.items.map(i => i.number), chosen.owed], [['A10'], 1015]); assert.doesNotMatch(chosen.next ?? '', /declared no tax basis/); assert.match(chosen.restsOn.join(' '), /77\.00 received.*not in these figures yet/); assert.doesNotMatch(chosen.restsOn.join(' '), /nobody has said/)
  await h.db.prepare("UPDATE pt_entity SET tax_method = 'cash'").run()
  await h.command('move-in.split-decide', { from: '2026-12-01' })
  assert.deepEqual(await figures('2026-11'), table['2026-11'])
  assert.deepEqual([(await tax('2026-12')).owed, await profit('2026-12')], [700, 7000])
  assert.equal((await read('move_in.items')).counts.counting, 12)
}
