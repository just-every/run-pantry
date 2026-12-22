// Larkspur Lift Maintenance, invented. October is finished and locked, and
// November is kept through the 22nd. Everything here is the owner's own work.
import assert from 'node:assert/strict'

const text = value => Buffer.from(value).toString('base64')

export async function company(h) {
  const { command, view } = h
  await command('notification.preferences', { billApproval: false, paymentReceived: false })
  await command('entity.save', { legalName: 'Larkspur Lift Maintenance LLC', entityType: 'single-member-llc', state: 'NY',
    fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-10-01' })
  await command('chart.start', {})
  for (const [code, name, type] of [['1300', 'Prepaid expenses', 'asset'], ['6600', 'Parts and materials', 'expense'],
    ['6700', 'Uniforms', 'expense'], ['6800', 'Insurance', 'expense'], ['6900', 'Crew meals', 'expense']]) await command('account.save', { code, name, type, subtype: 'other' })
  const acct = Object.fromEntries((await view('state')).accounts.map(a => [a.code, a.id]))
  const journal = async (date, memo, lines) => {
    const file = await command('document.upload', { name: memo + '.txt', mediaType: 'text/plain', base64: text(`${memo} ${date}`) })
    const draft = await command('journal.save-draft', { documentId: file.id, date, memo, lines })
    return command('journal.post', { id: draft.id, revision: draft.revision })
  }
  await journal('2026-10-01', 'Opening cash', [{ accountId: acct['1000'], debit: '12000' }, { accountId: acct['3000'], credit: '12000' }])
  const checking = await command('bank-account.save', { name: 'Operating checking', institution: 'Harbor Savings', accountId: acct['1000'],
    numberLast4: '4410', openingDate: '2026-10-01', openingBalance: '12000' })
  const card = await command('bank-account.save', { name: 'Company card', institution: 'Harbor Savings', accountId: acct['2100'],
    numberLast4: '7702', openingDate: '2026-10-31', openingBalance: '0' })
  const contact = (kind, name) => command('contact.save', { kind, name })
  // Company rule: the owner approves every bill of 800.00 or more.
  await command('capture-approval-rule.save', { minimum: '800' })
  const customers = {
    corbel: await contact('customer', 'Corbel Property Group'), halden: await contact('customer', 'Halden Hotel'),
    dental: await contact('customer', 'Ninth Street Dental'), sable: await contact('customer', 'Sable Court Apartments'),
  }
  const vendors = { pike: await contact('vendor', 'Pike Parts Supply'), brightwell: await contact('vendor', 'Brightwell Uniforms'),
    meridian: await contact('vendor', 'Meridian Mutual') }
  const invoice = async (customer, issueDate, description, rate, creditFor) => {
    const draft = await command('invoice.save-draft', { customerId: customer.id, issueDate, ...(creditFor ? { kind: 'credit', creditFor } : { dueDate: issueDate }),
      lines: [{ description, quantity: '1', rate, accountId: acct['4000'], taxCode: 'exempt' }] })
    await command('invoice.approve', { id: draft.id, revision: draft.revision })
    return command('invoice.issue', { id: draft.id })
  }
  const receipt = (sale, contact, date, amount) => command('payment.record', { direction: 'received', contactId: contact.id, date, amount,
    bankAccountId: checking.id, reference: sale.number, allocations: [{ targetId: sale.id, amount }] })
  const reconcile = async (start, end, opening, closing, rows) => {
    const content = 'Date,Description,Amount\n' + rows.map(r => r.join(',')).join('\n') + '\n'
    const { statement } = await command('statement.import', { bankAccountId: checking.id, fileName: start + '.csv', confirmLast4: '4410', start, end, opening, closing, content })
    const proof = await view('reconciliation/' + statement.id)
    for (const line of proof.lines.filter(l => !l.match_id)) {
      const posting = proof.postings.find(p => p.amount === line.amount_cents && p.entry_date === line.posted_date && !p.match_id)
      await command('match.approve', { bankLineIds: [line.id], journalLineIds: [posting.id], create: [] })
    }
    await command('reconciliation.complete', { statementId: statement.id })
  }

  const october = await invoice(customers.corbel, '2026-10-05', 'October lift service', '4800')
  await receipt(october, customers.corbel, '2026-10-14', '4800')
  for (const [date, memo, code, amount] of [['2026-10-02', 'October rent', '6100', '1400'], ['2026-10-09', 'Parts for Corbel', '6600', '1150'],
    ['2026-10-20', 'Relief engineer', '6000', '900']])
    await journal(date, memo, [{ accountId: acct[code], debit: amount }, { accountId: acct['1000'], credit: amount }])
  await reconcile('2026-10-02', '2026-10-31', '12000', '13350', [['2026-10-02', 'RENT', '-1400.00'], ['2026-10-09', 'PIKE PARTS', '-1150.00'],
    ['2026-10-14', 'CORBEL PROPERTY', '4800.00'], ['2026-10-20', 'R OKAFOR', '-900.00']])
  await command('close.tasks', { period: '2026-10' })
  for (const task of (await view('close/2026-10')).tasks) await command('close.task', { id: task.id, revision: task.revision, done: true })
  await command('period.lock', { period: '2026-10' })
  assert.equal((await view('close/2026-10')).status, 'locked')

  await journal('2026-11-02', 'November rent', [{ accountId: acct['6100'], debit: '1400' }, { accountId: acct['1000'], credit: '1400' }])
  const november = await invoice(customers.corbel, '2026-11-05', 'November lift service', '5200')
  await receipt(november, customers.corbel, '2026-11-12', '5200')
  const sales = {
    halden: await invoice(customers.halden, '2026-11-09', 'Goods lift overhaul', '3250'),
    dental: await invoice(customers.dental, '2026-11-16', 'Door sensor replacement', '640'),
    sable: await invoice(customers.sable, '2026-11-10', 'Quarterly inspection', '780'),
  }
  await receipt(sales.sable, customers.sable, '2026-11-18', '780')
  return { acct, checking, card, customers, vendors, sales, invoice }
}

// What reaches the bookkeeper in the last week. The suppliers and the bank
// wrote these. The bookkeeper takes nothing else on trust.
export const week = {
  receipts: {
    fieldroute: 'FieldRoute scheduling, 24 November 2026. Monthly plan 89.00, card ending 7702.',
    tallyline: 'Tallyline phone, 25 November 2026. Monthly line 45.00, card ending 7702.',
  },
  bills: {
    pike: { reference: 'PP-7741', billDate: '2026-11-23', dueDate: '2026-12-23', amount: '864.20', text: 'Pike Parts Supply PP-7741, 23 November 2026. Door rollers and cable, 864.20. Due 23 December 2026.' },
    brightwell: { reference: 'BU-118', billDate: '2026-11-24', dueDate: '2026-12-08', amount: '310.00', text: 'Brightwell Uniforms BU-118, 24 November 2026. Six jackets, 310.00. Due 8 December 2026.' },
    meridian: { reference: 'MM-2210', billDate: '2026-11-30', dueDate: '2026-12-15', amount: '520.00', text: 'Meridian Mutual MM-2210, 30 November 2026. Liability cover 1 to 31 December 2026, 520.00. Due 15 December 2026.' },
  },
  checking: { start: '2026-11-01', end: '2026-11-30', opening: '13350', closing: '21624.14', fileName: 'checking-november.csv', confirmLast4: '4410', content: `Date,Description,Amount
2026-11-02,RENT,-1400.00
2026-11-12,CORBEL PROPERTY,5200.00
2026-11-18,SABLE COURT,780.00
2026-11-24,HALDEN HOTEL,3200.00
2026-11-25,CARD SETTLEMENT NINTH ST DENTAL,621.14
2026-11-27,SABLE COURT REFUND,-180.00
2026-11-30,BRIGHTWELL UNIFORMS BU-118,-310.00
2026-11-30,MONTHLY ACCOUNT FEE,-12.00
2026-11-30,DEPOSIT 88213,375.00
` },
  card: { start: '2026-11-01', end: '2026-11-30', opening: '0', closing: '-348.60', fileName: 'card-november.csv', confirmLast4: '7702', content: `Date,Description,Amount
2026-11-24,FIELDROUTE SCHEDULING,-89.00
2026-11-25,TALLYLINE PHONE,-45.00
2026-11-27,SQ *HARBOR 44,-214.60
` },
}
