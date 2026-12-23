// An Australian organisation leaves Xero: its exports write the day first, its
// dates of 12 and under read either way, and its books are in Australian dollars.
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { xeroExports } from './xero.mjs'

/** The recorded exports as an Australian organisation's Xero writes them. */
async function australian() {
  const pkg = await xeroExports()
  for (const file of Object.values(pkg.files)) file.content = file.content.replace(/\b(\d\d)\/(\d\d)\/(\d{4})\b/g, '$2/$1/$3').replaceAll(',USD,', ',AUD,')
  const { accounts, contacts, trialBalance } = pkg.files
  contacts.content = contacts.content.replace(/^Bluebird Bakery,.*$/m, 'Bluebird Bakery,BLUE01,orders@bluebird-bakery.example,Rosa,Lind,7 Kitchener Parade,The Hill,NSW,2300,Australia,0491 570 103,,14,DAYSAFTERBILLDATE')
    .replace(/^(Meridian Health Group,.*),30,DAYSAFTERBILLDATE$/m, '$1,20,OFFOLLOWINGMONTH')
    // A supplier saved with nothing but a name is still a supplier, with a bill to pay.
    .replace(/^(Brightline Coworking),.*$/m, '$1,,,,,,,,,,,,,')
  accounts.content = accounts.content.replace('220,Sales Tax,Sales Tax,', '220,GST,GST,').trimEnd() + ['477,Wages and Salaries,Wages Expense', '478,Superannuation,Superannuation Expense', '825,PAYG Withholdings Payable,PAYG Liability', '826,Superannuation Payable,Superannuation Liability'].map(a => `\n${a},BAS Excluded,,No,No,No,`).join('') + '\n'
  trialBalance.content = trialBalance.content.replace('Sales Tax (220)', 'GST (220)')
  return pkg
}

export async function australianXero(t) {
  const h = await harness(); t.after(() => h.close())
  await h.command('entity.save', { legalName: 'Juniper Lane Design Pty Ltd', entityType: 'other', currency: 'AUD', fiscalYearStart: 7, taxMethod: 'cash', booksStart: '2026-09-01' })
  const pkg = await australian(), preview = await h.command('move-in.preview', pkg)
  assert.deepEqual([preview.refused, preview.checks.filter(c => !c.ok)], [[], []])
  assert.deepEqual([preview.counts.openInvoices.accepted, preview.counts.unpaidBills.accepted], [2, 2])
  await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint })
  const { results } = await h.db.prepare("SELECT number, issue_date, due_date FROM pt_invoices ORDER BY number").all()
  assert.deepEqual(results.map(i => [i.number, i.issue_date, i.due_date]), [['INV-0112', '2026-07-15', '2026-08-14'], ['INV-0118', '2026-08-10', '2026-09-09']])

  // A customer keeps their own days to pay, phone and address. Days Pantry cannot count are named, not guessed.
  const customer = await h.db.prepare("SELECT phone, billing_address, terms_days FROM pt_contacts WHERE kind = 'customer' AND name = 'Bluebird Bakery'").first()
  assert.deepEqual(Object.values(customer), ['0491 570 103', '7 Kitchener Parade\nThe Hill NSW 2300\nAustralia', 14])
  assert.match(preview.notImported.find(n => n.what === 'Payment terms counted from a month').why, /have 30 days: Meridian Health Group\./)

  // Credit a customer or a supplier still holds comes in as credit, and lowers what is owed.
  const held = await australian(), { invoices, bills, trialBalance } = held.files
  invoices.content = invoices.content.replace(/(CN-0003,.*?,200\.00,0\.00,)200\.00,0\.00(.*),Paid/, '$1150.00,50.00$2,Awaiting Payment')
  bills.content = bills.content.trimEnd() + '\n' + bills.content.split('\n').find(l => l.includes('BR-0826')).replace('BR-0826', 'CN-203').replaceAll('1600.00', '88.00').replace(',Bill,', ',Bill credit note,') + '\n'
  trialBalance.content = trialBalance.content.replace('(120),"9,183.45"', '(120),"9,133.45"').replace('(200),,"2,317.08"', '(200),,"2,229.08"').replace('(400),,"58,317.50"', '(400),,"58,267.50"').replace('(500),"17,450.15"', '(500),"17,362.15"')
  const h2 = await harness(); t.after(() => h2.close())
  await h2.command('entity.save', { legalName: 'Juniper Lane Design Pty Ltd', entityType: 'other', currency: 'AUD', fiscalYearStart: 7, taxMethod: 'cash', booksStart: '2026-09-01' })
  const credited = await h2.command('move-in.preview', held)
  assert.deepEqual([credited.refused, credited.checks.filter(c => !c.ok)], [[], []])
  await h2.command('move-in.commit', { ...held, fingerprint: credited.fingerprint })
  const [cut] = (await h2.view('move-in')).cutovers, staged = async (sql) => (await h2.db.prepare(sql).all()).results.map(r => Object.values(r))
  assert.deepEqual(await staged("SELECT number, total_cents FROM pt_invoices WHERE kind = 'credit'"), [['CN-0003', 5000]])
  assert.deepEqual(await staged('SELECT reference, amount_cents FROM pt_vendor_credits'), [['CN-203', 8800]])
  await h2.command('move-in.accept', { id: cut.id, revision: cut.revision })
  for (const side of ['receivables', 'payables']) assert.equal((await h2.view(`reports/${side}?to=2026-08-31`)).agrees, true, side)
  // What each customer owes and each supplier is owed includes what came with the move, credit too.
  for (const [kind, side] of [['customer-balances', 'receivables'], ['vendor-balances', 'payables']]) {
    const r = await h2.view(`reports/${kind}?from=2026-08-31&to=2026-08-31`), aged = await h2.view(`reports/${side}?to=2026-08-31`)
    assert.ok(r.rows.length > 1)
    assert.equal(r.rows.reduce((n, row) => n + row.cells[1], 0), aged.subledger, kind)
  }
  // Money a customer paid too much is in the balance and in none of these exports. The check says where to look.
  trialBalance.content = trialBalance.content.replace('"9,133.45"', '"9,088.45"').replace('"58,267.50"', '"58,222.50"')
  const over = (await h.command('move-in.preview', held)).checks.find(c => c.key === 'ar')
  assert.equal(over.ok, false); assert.match(over.detail, /A\$45\.00 more than the trial balance.*overpayment or prepayment/)

  // GST keeps the sales tax role, so its codes and figures use the balance that came in. Payroll accounts are ordinary ones.
  const roles = (await h.db.prepare("SELECT name, type, subtype FROM pt_accounts WHERE code IN ('220', '477', '478', '825', '826') ORDER BY code").all()).results
  assert.deepEqual(roles.map(a => [a.name, a.type, a.subtype]), [['GST', 'liability', 'tax'], ['Wages and Salaries', 'expense', 'other'], ['Superannuation', 'expense', 'other'], ['PAYG Withholdings Payable', 'liability', 'other'], ['Superannuation Payable', 'liability', 'other']])

  // On the cash basis, the GST in an old invoice is due when it is paid. Xero's report has stopped by then, so Pantry names the money and the move says how much tax is in it.
  assert.match(preview.notImported.find(n => n.what === 'Tax inside open invoices').why, /period of each payment: INV-0118 A\$453\.45 of A\$5,933\.45\./)
  const [move] = (await h.view('move-in')).cutovers
  await h.command('move-in.accept', { id: move.id, revision: move.revision })
  const id = async sql => (await h.db.prepare(sql).first()).id
  const customerId = await id("SELECT customer_id AS id FROM pt_invoices WHERE number = 'INV-0118'"), targetId = await id("SELECT id FROM pt_invoices WHERE number = 'INV-0118'"), bankAccountId = await id("SELECT id FROM pt_bank_accounts WHERE number_last4 = '4821'")
  const september = { from: '2026-09-01', to: '2026-09-30' }, report = basis => h.view(`tax-owed?from=${september.from}&to=${september.to}&basis=${basis}`)
  assert.equal((await report('cash')).movedIn, null)
  await h.command('payment.record', { direction: 'received', contactId: customerId, bankAccountId, date: '2026-09-04', method: 'ach', amount: '2000.00', reference: 'Part of INV-0118', allocations: [{ targetId, amount: '2000.00' }] })
  // A customer who paid part of an old invoice owes the rest. They are not in credit, and the figure opens to both.
  const balances = await h.view('reports/customer-balances?from=2026-09-01&to=2026-09-30'), row = balances.rows.find(r => r.id === customerId)
  assert.equal(row.cells[1], 393345)
  const behind = await h.view(`reports/detail?report=customer-balances&line=${encodeURIComponent(JSON.stringify([customerId, '1']))}&from=2026-09-01&to=2026-09-30&basis=accrual`)
  assert.deepEqual([behind.ties, behind.rows.map(r => r.amount)], [true, [593345, -200000]])
  const cash = await report('cash')
  assert.deepEqual([cash.owed, cash.movedIn.received, cash.movedIn.paid, cash.movedIn.items.map(i => [i.number, i.date, i.amount])], [0, 200000, 0, [['INV-0118', '2026-09-04', 200000]]])
  assert.ok(cash.restsOn.some(line => /tax inside A\$2,000\.00 received on invoices that came in.*not in these figures/.test(line)))
  assert.equal((await report('accrual')).movedIn, null, 'billed before the move, so the old report has it')

  // Months later someone matches Xero's tax names. September has ended, so nothing changes there until the owner says so.
  const gst = await h.command('tax-code.save', { name: 'GST at Xero’s rate', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '8.275' })
  const waiting = await h.command('move-in.split', { taxNames: [{ name: 'Tax on Sales', taxCode: gst.id }, { name: 'Tax Exempt', taxCode: 'none' }], earlierReturns: 'when-paid' })
  assert.deepEqual([waiting.waitingForOwner, waiting.touches.map(x => [x.number, x.days]), (await report('cash')).owed], [1, [['INV-0118', ['2026-09-04']]], 0])
  await h.command('move-in.split-decide', { from: 'when-paid' })
  // 2,000.00 of 5,933.45 is 152.85 of the 453.45 of GST and 1,847.15 of the 5,480.00 before it.
  const counted = await report('cash')
  assert.deepEqual([counted.owed, counted.movedIn, counted.entries.map(e => [e.record.number, e.net, e.tax]), counted.ledger.ties], [15285, null, [['INV-0118', 184715, 15285]], true])

  // Two orders in one move cannot both be right. Nothing is guessed.
  const mixed = await australian()
  mixed.files.bills = (await xeroExports()).files.bills
  assert.match(JSON.stringify(await h.command('move-in.preview', mixed, undefined, 400)), /only reads day first and .* only month first/)
}
