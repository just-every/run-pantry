// Tax booked by a journal, kept by a signed bookkeeper with only the tools: a UK
// studio with a staff claim, an Australian groomer with cash takings and card
// fees, and a US shop with a filed return. A person acts only where `owner` or
// `h.command` says so. Every expected figure is worked out by hand, in cents.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

const november = { from: '2026-11-01', to: '2026-11-30' }, december = { from: '2026-12-01', to: '2026-12-31' }
const totals = r => [r.taxOnSales, r.taxOnPurchases, r.owed, r.ledger.ties]
const account = r => { const [a] = r.ledger.accounts; return [a.other, a.closing] }

/** 12,500.00 sold with 2,500.00 of VAT. 969.95 of paper with 193.99. Train fares of 90.00 with 18.00, claimed by staff. */
export async function claimedByJournal(t) {
  const { h, mcp, read, write, refused, acct, contact, sell, buy } = await studio(t, { legalName: 'Lantern Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const vat = (await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })).id
  const zero = (await write('tax.code.record', { name: 'VAT zero', country: 'GB', taxName: 'VAT', treatment: 'zero' })).id
  assert.equal((await read('books.inspect')).taxCodes.find(c => c.id === vat).account_id, acct['2200'])
  await contact('vendor', 'Paper Co')
  await sell(await contact('customer', 'Gallery'), '2026-11-04', ['Design', '12500', vat])
  await buy('Paper Co', 'P-1', '2026-11-06', ['Paper', '969.95', vat])
  const staff = (await write('account.record', { code: '2150', name: 'Owed to staff', type: 'liability' })).id
  const claim = (tax, extra = {}) => ({ date: '2026-11-20', memo: 'Train fares claimed by staff', lines: [{ accountId: acct['6300'], debit: '90', ...extra }, { accountId: acct['2200'], debit: '18', ...tax }, { accountId: staff, credit: '108' }] })
  const coded = { taxCode: vat, taxSide: 'purchases', taxNet: '90' }

  assert.match((await refused('journal.record', claim({ taxCode: vat }))).next, /all three/)
  assert.match((await refused('journal.record', claim({ ...coded, taxNet: '108' }))).next, /not the total with tax/)
  assert.match((await refused('journal.record', claim({ ...coded, taxCode: zero }))).next, /no tax line/)
  assert.match((await refused('journal.record', claim({}, { ...coded, taxNet: '450' }))).next, /tax account of that code/)
  const posted = await write('journal.record', claim(coded))
  assert.equal(posted.taxCountedAlready, undefined)

  // 2,500.00 - 193.99 - 18.00 = 2,288.01.
  const right = [250000, 21199, 228801, true]
  const owed = await read('tax.inspect', november)
  assert.deepEqual([totals(owed), account(owed), owed.withoutCode.otherExpenses], [right, [0, 228801], 0])
  assert.deepEqual(owed.entries.filter(e => e.record.kind === 'journal').map(e => [e.side, e.net, e.tax, e.record.id]), [['purchases', 9000, 1800, posted.id]])
  // Nothing is paid yet, so on the cash basis only the journal counts.
  assert.deepEqual(totals(await read('tax.inspect', { ...november, basis: 'cash' })), [0, 1800, -1800, true])
  const evidence = JSON.parse((await mcp('resources/read', { uri: 'pantry://journal/' + posted.id })).value.result.contents[0].text)
  assert.deepEqual(evidence.record.lines.filter(l => l.tax_code).map(l => [l.tax_code, l.tax_side, l.tax_net_cents]), [[vat, 'purchases', 9000]])

  // The owner drafts the same kind of entry on the page, corrects it and posts it.
  const page = net => [{ accountId: acct['6300'], debit: '40', credit: '' }, { accountId: acct['2200'], debit: '8', credit: '', taxCode: vat, taxSide: 'purchases', taxNet: net }, { accountId: staff, debit: '', credit: '48' }]
  await h.command('journal.save-draft', { date: '2026-12-03', memo: 'Taxi', lines: page('48') }, undefined, 400)
  const draft = await h.command('journal.save-draft', { date: '2026-12-03', memo: 'Taxi', lines: page('39.99') })
  const edited = await h.command('journal.save-draft', { id: draft.id, revision: draft.revision, date: '2026-12-03', memo: 'Taxi', lines: page('40') })
  assert.equal(totals(await read('tax.inspect', december))[1], 0)
  await h.command('journal.post', { id: edited.id, revision: edited.revision })
  assert.deepEqual(totals(await read('tax.inspect', december)), [0, 800, -800, true])

  // Reversed in December: November stays, and December gives the 18.00 back. A bill then carries it instead.
  await write('journal.reverse', { id: posted.id, date: '2026-12-02', memo: 'The railway sent an invoice' })
  assert.deepEqual(totals(await read('tax.inspect', november)), right)
  assert.deepEqual(totals(await read('tax.inspect', december)), [0, 800 - 1800, 1000, true])
  await contact('vendor', 'Railway')
  const bill = await buy('Railway', 'R-1', '2026-12-04', ['Train fares', '90', vat])
  const twice = await write('journal.record', { ...claim(coded), date: '2026-12-05' })
  assert.deepEqual(twice.taxCountedAlready.records.map(r => [r.kind, r.id]), [['bill', bill.id]])
  await write('journal.reverse', { id: twice.id, date: '2026-12-05', memo: 'The bill carries this tax' })
  assert.deepEqual(totals(await read('tax.inspect', december)), [0, 800, -800, true])

  // A repeating entry keeps its code each time it posts.
  const monthly = await h.command('recurring-journal.save', { name: 'Desk rent', memo: 'Desk rent', startDate: '2027-01-05', endDate: '2027-01-05', every: 1, cadence: 'month', mode: 'post', lines: page('40') })
  assert.equal((await h.command('recurring-journal.approve', { id: monthly.id, revision: monthly.revision })).status, 'active')
}

/** GST is a tenth. A card sale of 800.00 with 80.00. Cash takings of 608.30 hold 55.30. Card fees of 63.58 hold 5.78. */
export async function takingsByJournal(t) {
  const { read, write, refused, acct, bank, contact, sell } = await studio(t, { legalName: 'Happy Tails Grooming Pty Ltd', currency: 'AUD', taxMethod: 'cash', timeZone: 'Australia/Sydney', booksStart: '2026-10-31' })
  const gst = (await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })).id
  await contact('vendor', 'Square')
  const sale = await sell(await contact('customer', 'Card customers'), '2026-11-05', ['Grooming', '800', gst])
  await write('payout.record', { bankAccountId: bank.id, payout: { id: 'po-1', provider: 'square', arrivalDate: '2026-11-09', currency: 'AUD', amount: '816.42' },
    lines: [{ id: 'sale-1', type: 'sale', date: '2026-11-05', gross: '880', fee: '63.58', references: [sale.number] }], fees: { supplier: 'Square', accountId: acct['6300'] } })
  const till = (await write('account.record', { code: '1090', name: 'Till', type: 'asset' })).id
  const takings = tax => ({ date: '2026-11-30', memo: 'Cash takings', lines: [{ accountId: till, debit: '608.30' }, { accountId: acct['4000'], credit: '553' }, { accountId: acct['2200'], credit: '55.30', ...tax }] })
  await write('journal.record', takings())

  // Without a code the journal still posts. The report leaves its tax out, lists it and says how to count it.
  const before = await read('tax.inspect', november)
  assert.deepEqual([totals(before), account(before), before.withoutCode.processorFees], [[8000, 0, 8000, true], [5530, 13530], 6358])
  assert.match(before.next, /left out of owed.*open month.*63\.58 of card processor fees.*tax invoice/)
  // The same takings with the code would book the money twice.
  assert.match((await refused('journal.record', takings({ taxCode: gst, taxSide: 'sales', taxNet: '553' }))).next, /Do not post the money again.*open month/)

  const { id: statementId } = await write('statement.import', { bankAccountId: bank.id, fileName: 'november.csv', confirmLast4: '1234', start: november.from, end: november.to, opening: '0', closing: '816.42', content: 'Date,Description,Amount\n2026-11-09,SQUARE PAYOUT,816.42\n' })
  await write('match.record', { statementId })
  await write('reconciliation.complete', { statementId })
  await write('close.prepare', { period: '2026-11' })
  for (const task of (await read('close.inspect', { period: '2026-11' })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked' })
  await write('period.lock', { period: '2026-11' })

  // November is locked. Two journals in December count both amounts and move no balance but the fee's own GST.
  const count = date => ({ date, memo: 'Count the GST in the November takings', lines: [{ accountId: acct['2200'], debit: '55.30' }, { accountId: acct['2200'], credit: '55.30', taxCode: gst, taxSide: 'sales', taxNet: '553' }] })
  assert.equal((await refused('journal.record', count('2026-11-30'))).code, 'period_locked')
  assert.equal((await write('journal.record', count('2026-12-01'))).taxCountedAlready, undefined)
  await write('journal.record', { date: '2026-12-01', memo: 'GST in the November card fees', lines: [{ accountId: acct['2200'], debit: '5.78', taxCode: gst, taxSide: 'purchases', taxNet: '57.80' }, { accountId: acct['6300'], credit: '5.78' }] })
  // 80.00 in November, then 55.30 - 5.78 = 49.52 in December: 129.52 in all.
  for (const basis of ['cash', 'accrual']) {
    assert.deepEqual(totals(await read('tax.inspect', { ...november, basis })), [8000, 0, 8000, true], basis)
    const after = await read('tax.inspect', { ...december, basis })
    assert.deepEqual([totals(after), account(after), after.withoutCode.otherExpenses], [[5530, 578, 4952, true], [-5530, 12952], 0], basis)
    assert.equal(after.next, undefined)
  }
  const whole = await read('tax.inspect', { from: november.from, to: december.to })
  assert.deepEqual([totals(whole), account(whole), whole.withoutCode.processorFees], [[13530, 578, 12952, true], [0, 12952], 0])
  assert.equal((await read('tax.inspect', { from: november.from, to: december.to, basis: 'cash', purchasesBasis: 'accrual' })).owed, 12952)

  // Counting it a second time, however much later, is named. Its reversal takes it back.
  const again = await write('journal.record', count('2027-03-01'))
  assert.deepEqual(again.taxCountedAlready.records.map(r => [r.kind, r.date]), [['journal', '2026-12-01']])
  await write('journal.reverse', { id: again.id, date: '2027-03-01', memo: 'Counted already' })
  assert.equal((await read('tax.inspect', { from: '2027-03-01', to: '2027-03-31' })).owed, 0)
}

/** US sales tax at 8%: market takings of 432.00 hold 32.00. The return is filed on 32.00 and stays so. */
export async function filedWithJournal(t) {
  const { h, read, write, acct } = await studio(t, { legalName: 'Corner Shop Ltd', currency: 'USD', taxMethod: 'accrual', booksStart: '2025-12-31' })
  const tax = (await h.command('tax-code.save', { name: 'NY 8%', rate: '8', state: 'NY', accountId: acct['2200'] })).id
  const market = (date, net, amount, total) => write('journal.record', { date, memo: 'Market takings', lines: [{ accountId: acct['1000'], debit: total }, { accountId: acct['4000'], credit: net }, { accountId: acct['2200'], credit: amount, taxCode: tax, taxSide: 'sales', taxNet: net }] })
  await market('2026-01-10', '400', '32', '432')
  const january = async basis => { const r = await h.view('reports/sales-tax?from=2026-01-01&to=2026-01-31&basis=' + basis); return [r.totals.taxable, r.totals.owed, r.ledger.accounts[0].fromSales, r.ledger.ties] }
  for (const basis of ['accrual', 'cash']) {
    assert.deepEqual(await january(basis), [40000, 3200, 3200, true], basis)
    for (const line of [['total', '', 'owed'], ['account', acct['2200'], 'fromSales']]) {
      const figure = await h.view(`reports/detail?report=sales-tax&line=${encodeURIComponent(JSON.stringify(line))}&from=2026-01-01&to=2026-01-31&basis=${basis}`)
      assert.deepEqual([figure.figure, figure.rows.length, figure.rows[0].amount], [3200, 1, 3200], line.join())
    }
  }
  const filing = await h.command('sales-tax.save-deadline', { state: 'NY', from: '2026-01-01', to: '2026-01-31', dueDate: '2026-02-20', basis: 'accrual' })
  const { id: remittanceId } = await write('journal.record', { date: '2026-02-10', memo: 'NY sales tax paid', lines: [{ accountId: acct['2200'], debit: '32' }, { accountId: acct['1000'], credit: '32' }] })
  await h.command('sales-tax.record-return', { id: filing.id, revision: filing.revision, filedOn: '2026-02-10', name: 'january.pdf', base64: Buffer.from('%PDF-1.4\nSynthetic return\n%%EOF\n').toString('base64'), expectedOwed: 3200, remittanceId })
  // Takings found later change the books and never the filed amount.
  await market('2026-01-20', '100', '8', '108')
  assert.deepEqual((await january('accrual')).slice(0, 2), [50000, 4000])
  assert.deepEqual((await h.view('sales-tax/calendar')).periods.map(p => [p.status, p.owed]), [['filed', 3200]])
}
