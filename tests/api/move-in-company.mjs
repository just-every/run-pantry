// Marigold & Finch Event Rentals, invented: eight people, a July fiscal year,
// books in QuickBooks Online, moved on 30 November 2026. One small ledger
// writes every export, so the files agree with each other the way a real
// company's do, and carry the same mess. Run the file to write them out:
//   node tests/api/move-in-company.mjs DIRECTORY
//
// Where each file's shape comes from. MOVE-IN.md gives the report layouts;
// these public pages add what it does not say:
//   Customer Contact List columns
//     quickbooks.intuit.com/learn-support/en-ca/help-article/import-export-files/export-customer-data-excel/L0ZerVWiO_CA_en_CA
//   Open Invoices, credit memos and unapplied payments as negative rows
//     quickbooks.intuit.com/learn-support/en-us/help-article/transaction-reports/paid-bill-invoice-shows-report-window-open/L41L30yys_US_en_US
//   Reconciliation report, items not cleared
//     quickbooks.intuit.com/community/account-management-7/what-does-uncleared-transactions-uncleared-deposits-mean-on-within-the-reconciliation-report-72808
//   General Ledger column order
//     help.developer.intuit.com/s/question/0D50f00004lEUGFCA4/order-of-the-columns-in-the-reports-api
//   A customer and a vendor cannot share a name, hence "Oak & Vine (C)" and "(V)"
//     quickbooks.intuit.com/learn-support/en-us/other-questions/customers-and-vendors-with-same-name/00/920779
// Vendor list, Account List, Trial Balance and Unpaid Bills rest on MOVE-IN.md alone.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const cutover = '2026-11-30', reconciled = '2026-10-31', booksStart = '2026-11-01'
const NAME = 'Marigold & Finch Event Rentals LLC'
const cents = n => Math.round(n * 100)
export const money = c => (c / 100).toFixed(2)
const day = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10)
const us = d => `${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)}`
const comma = c => (c < 0 ? '-' : '') + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })
const cell = v => /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v)
const csv = rows => rows.map(r => r.map(cell).join(',')).join('\n') + '\n'

const ACCOUNTS = [
  ['1000', 'Operating Checking', 'Bank', 'Checking'], ['1010', 'Tax Savings', 'Bank', 'Savings'],
  ['1200', 'Accounts Receivable (A/R)', 'Accounts receivable (A/R)', 'Accounts Receivable (A/R)'],
  ['1300', 'Prepaid Expenses', 'Other Current Assets', 'Prepaid Expenses'],
  ['1500', 'Tents & Furniture', 'Fixed Assets', 'Machinery & Equipment'], ['1510', 'Delivery Trucks', 'Fixed Assets', 'Vehicles'],
  ['1590', 'Accumulated Depreciation', 'Fixed Assets', 'Accumulated Depreciation'],
  ['2000', 'Accounts Payable (A/P)', 'Accounts payable (A/P)', 'Accounts Payable (A/P)'],
  ['2100', 'Business Card', 'Credit Card', 'Credit Card'], ['2200', 'Sales Tax Payable', 'Other Current Liabilities', 'Sales Tax Payable'],
  ['2300', 'Payroll Liabilities', 'Other Current Liabilities', 'Payroll Clearing'], ['2350', 'Customer Deposits', 'Other Current Liabilities', 'Other Current Liabilities'],
  ['2500', 'Truck Loan', 'Long Term Liabilities', 'Notes Payable'],
  ['3000', "Members' Equity", 'Equity', "Partner's Equity"], ['3100', 'Members Draw', 'Equity', "Partner Distributions"], ['3900', 'Retained Earnings', 'Equity', 'Retained Earnings'],
  ['4000', 'Rental Income', 'Income', 'Sales of Product Income'], ['4100', 'Delivery Income', 'Income', 'Service/Fee Income'],
  ['5000', 'Rental Supplies', 'Cost of Goods Sold', 'Supplies & Materials - COGS'], ['5100', 'Linen Cleaning', 'Cost of Goods Sold', 'Other Costs of Services - COS'],
  ['6000', 'Payroll Expenses', 'Expenses', 'Payroll Expenses'], ['6100', 'Warehouse Rent', 'Expenses', 'Rent or Lease of Buildings'],
  ['6200', 'Fuel', 'Expenses', 'Auto'], ['6300', 'Utilities', 'Expenses', 'Utilities'], ['6310', 'Utilities:Telephone & Internet', 'Expenses', 'Utilities'],
  ['6400', 'Bank Charges', 'Expenses', 'Bank Charges'], ['6500', 'Software', 'Expenses', 'Office/General Administrative Expenses'],
  ['6600', 'Insurance', 'Expenses', 'Insurance'], ['6700', 'Repairs', 'Expenses', 'Repair & Maintenance'],
  ['6800', 'Loan Interest', 'Expenses', 'Interest Paid'], ['8000', 'Interest Earned', 'Other Income', 'Interest Earned'],
]
const FIRST = ['Café Lumière', 'Peña & Sons Quinceañeras', 'Østergård Weddings', 'O’Hara Family Reunion', 'St. Brigid’s Parish', 'Harborview Hotel', 'Harbor View Hotel',
  'Zoë Lindqvist', 'Total Tents & Toys', 'Müller Garden Centre', '1st Ward Block Association', 'Quill, Rowan & Ash LLP', 'Thorne "Tiny" Baptiste', 'Oak & Vine (C)']
const A = ['Juniper', 'Cobalt', 'Fern', 'Saffron', 'Willow', 'Ember', 'Linden', 'Heron', 'Copper', 'Violet', 'Maple', 'Indigo'], B = ['Catering', 'Gallery', 'Events', 'Theater', 'School', 'Bakery', 'Studio', 'Tavern', 'Museum', 'Garden Club', 'Chapel', 'Winery']
const VENDORS = ['Pike Linen Service', 'Granite Warehouse Partners', 'Bluebird Fuel', 'Tidewater Mutual', 'Ledger Lane CPA', 'Núñez Tent Repair', 'Oak & Vine (V)', 'Ironbridge Truck Finance', 'Clearwire Telecom', 'Hudson Electric']
const slug = s => s.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()

export function company() {
  let seed = 20261130
  const rand = n => (seed = (seed * 48271) % 2147483647) % n
  const customers = [...FIRST]
  for (const b of B) for (const a of A) if (customers.length < 148) customers.push(`${a} ${b}`)
  const vendors = [...VENDORS]
  for (const a of A) for (const b of ['Supply', 'Trucking', 'Printing', 'Florals']) if (vendors.length < 52) vendors.push(`${a} ${b}`)

  const txns = [], open = { invoices: [], bills: [] }
  const post = (date, type, num, name, memo, lines) => { const t = { date, type, num, name, memo, lines }; txns.push(t); return t }
  post('2026-06-30', 'Journal Entry', 'CPA-FY26', '', 'Balances after the accountant closed fiscal 2026', [
    ['1000', cents(48210.55)], ['1010', cents(12000)], ['1300', cents(3600)], ['1500', cents(86400)], ['1510', cents(61250)], ['1590', -cents(39812.4)],
    ['2100', -cents(1904.18)], ['2500', -cents(38975.16)], ['3000', -cents(60000)], ['3100', cents(18000)], ['3900', -cents(88768.81)]])
  // Sales: weekly invoices, most paid within six weeks, some never.
  let number = 1101, check = 2201
  const months = ['07', '08', '09', '10', '11']
  const pay = (inv, date, amount) => { post(date, 'Payment', inv.num, inv.party, '', [['1000', amount], ['1200', -amount]]); inv.open -= amount }
  for (const [m, month] of months.entries()) for (let i = 0; i < 26; i++) {
    const party = customers[(m * 26 + i * 7 + rand(5)) % customers.length], date = `2026-${month}-${String(1 + (i * 29 % 28)).padStart(2, '0')}`
    const rental = cents(180 + rand(2400) + rand(100) / 100), delivery = i % 3 ? cents(75) : 0, exempt = /Parish|School|Chapel|Museum/.test(party)
    const tax = exempt ? 0 : Math.round((rental + delivery) * 0.08), total = rental + delivery + tax
    const inv = { party, num: String(number++), date, due: day(date, i % 5 ? 30 : 15), terms: i % 5 ? 'Net 30' : 'Net 15', total, open: total, tax }
    post(date, 'Invoice', inv.num, party, 'Event rental', [['1200', total], ['4000', -rental], ...(delivery ? [['4100', -delivery]] : []), ...(tax ? [['2200', -tax]] : [])])
    open.invoices.push(inv)
    const paid = day(date, 9 + rand(34))
    if (i % 9 !== 4 && paid <= '2026-11-29') pay(inv, paid, i % 11 === 6 ? Math.round(total / 2) : total)
  }
  // The mess. An old dispute, a blank number, the same number used twice, no due date.
  const extra = (party, num, date, due, total) => { post(date, 'Invoice', num, party, 'Event rental', [['1200', total], ['4000', -total]]); const inv = { party, num, date, due, terms: due ? 'Net 30' : '', total, open: total, tax: 0 }; open.invoices.push(inv); return inv }
  open.invoices.push({ party: 'O’Hara Family Reunion', num: '0412', date: '2024-05-18', due: '2024-06-17', terms: 'Net 30', total: cents(640), open: cents(640), tax: 0 })
  txns[0].lines.push(['1200', cents(640)], ['3900', -cents(640)])
  extra('Café Lumière', '', '2026-11-12', '2026-12-12', cents(415.5))
  extra('Harbor View Hotel', '1223', '2026-11-20', '2026-12-20', cents(1310))
  extra('Zoë Lindqvist', '1299', '2026-11-24', '', cents(288.75))
  const credit = (party, type, num, date, amount, lines) => { post(date, type, num, party, '', lines); (type === 'Vendor Credit' ? open.bills : open.invoices).push({ party, type, num, date, due: '', terms: '', total: -amount, open: -amount }) }
  credit('Harborview Hotel', 'Credit Memo', '1290', '2026-11-18', cents(120), [['1200', -cents(120)], ['4000', cents(120)]])
  credit('St. Brigid’s Parish', 'Payment', '7741', '2026-11-19', cents(300), [['1000', cents(300)], ['1200', -cents(300)]])

  // Costs: rent, linen, fuel and the rest by bill; payroll and loan from the bank.
  const bill = (party, num, date, due, account, amount, paidOn) => {
    post(date, 'Bill', num, party, '', [[account, amount], ['2000', -amount]])
    const b = { party, num, date, due, total: amount, open: amount }; open.bills.push(b)
    if (paidOn && paidOn <= cutover) { post(paidOn, 'Bill Payment (Check)', String(check++), party, '', [['2000', amount], ['1000', -amount]]); b.open = 0 }
  }
  for (const [m, month] of months.entries()) {
    const d = n => `2026-${month}-${String(n).padStart(2, '0')}`
    bill('Granite Warehouse Partners', `RENT-${month}`, d(1), d(5), '6100', cents(4200), d(4))
    bill('Pike Linen Service', `PL-${880 + m}`, d(12), day(d(12), 30), '5100', cents(640 + rand(300)), day(d(12), 26))
    bill('Hudson Electric', '', d(17), day(d(17), 21), '6300', cents(310 + rand(90)), day(d(17), 19))
    bill('Clearwire Telecom', `CW${month}26`, d(20), day(d(20), 10), '6310', cents(189), month === '11' ? cutover : day(d(20), 8))
    bill(`${A[m]} Supply`, `S-${4410 + m * 13}`, d(22), day(d(22), 30), '5000', cents(420 + rand(700)), day(d(22), 18))
    for (const n of [6, 20]) post(d(n), 'Payroll Check', 'DD', 'Payroll', `Payroll ${d(n)}`, [['6000', cents(9850)], ['1000', -cents(7420)], ['2300', -cents(2430)]])
    post(d(16), 'Tax Payment', 'EFTPS', 'IRS', 'Payroll taxes', [['2300', cents(m ? 4860 : 2430)], ['1000', -cents(m ? 4860 : 2430)]])
    post(d(28), 'Credit Card Expense', '', 'Bluebird Fuel', 'Trucks', [['6200', cents(280 + rand(60))], ['2100', 0]])
    txns.at(-1).lines[1][1] = -txns.at(-1).lines[0][1]
    if (month !== '11') {
      post(d(15), 'Expense', '', 'Ironbridge Truck Finance', 'Truck loan', [['2500', cents(1214.11)], ['6800', cents(268.25)], ['1000', -cents(1482.36)]])
      post(d(29), 'Expense', '', '', 'Monthly service fee', [['6400', cents(18)], ['1000', -cents(18)]])
      post(d(8), 'Expense', '', '', 'RouteDesk subscription', [['6500', cents(79)], ['1000', -cents(79)]])
    }
  }
  post('2026-09-20', 'Sales Tax Payment', '', 'NYS Sales Tax', 'June to August', [['2200', 0], ['1000', 0]])
  const collected = txns.filter(t => t.type === 'Invoice' && t.date < '2026-09-01').flatMap(t => t.lines).filter(l => l[0] === '2200').reduce((s, l) => s - l[1], 0)
  txns.at(-1).lines = [['2200', collected], ['1000', -collected]]
  post('2026-08-14', 'Check', '1987', 'Fern Florals', 'Lost in the post?', [['5000', cents(145)], ['1000', -cents(145)]])
  post('2026-10-28', 'Check', '2290', 'Núñez Tent Repair', 'Tent poles', [['6700', cents(612.4)], ['1000', -cents(612.4)]])
  bill('Núñez Tent Repair', '88', '2026-11-25', '2026-12-10', '6700', cents(975))
  bill('Ledger Lane CPA', '2026-114', '2026-11-30', '2026-12-30', '6500', cents(850))
  credit('Pike Linen Service', 'Vendor Credit', 'PLC-12', '2026-11-21', cents(85), [['2000', cents(85)], ['5100', -cents(85)]])
  txns.sort((a, b) => a.date.localeCompare(b.date))

  // The bank's side. October is reconciled; November's lines still sit under "For review".
  const cash = txns.flatMap(t => t.lines.filter(l => l[0] === '1000').map(l => ({ ...t, amount: l[1] }))).filter(t => t.date > '2026-06-30')
  const late = new Set(['1987', '2290'])
  const outstanding = cash.filter(t => t.date > reconciled || late.has(t.num) && t.type === 'Check')
  const book = date => txns.filter(t => t.date <= date).flatMap(t => t.lines).filter(l => l[0] === '1000').reduce((s, l) => s + l[1], 0)
  const statementBalance = book(reconciled) - outstanding.filter(t => t.date <= reconciled).reduce((s, t) => s + t.amount, 0)
  const notYet = new Set(outstanding.filter(t => t.date >= '2026-11-28' || t.num === '1987'))
  const cleared = outstanding.filter(t => !notYet.has(t)).map(t => ({ date: day(t.date, t.type.includes('Check') ? 2 : 0) > '2026-11-30' ? '2026-11-30' : t.date === '2026-10-28' ? '2026-11-03' : day(t.date, /Check\)/.test(t.type) ? 1 : 0), amount: t.amount,
    text: /Payment$/.test(t.type) && t.amount > 0 ? `MOBILE DEPOSIT ${t.name.toUpperCase()}` : t.type.includes('Payroll') ? 'QUICKBOOKS PAYROLL' : /Check/.test(t.type) ? `CHECK ${t.num}` : t.name.toUpperCase(), of: t }))
  const surprise = open.invoices.find(i => i.date.startsWith('2026-10') && i.open === i.total && i.open > 0)
  const unrecorded = [['2026-11-15', -148236, 'IRONBRIDGE TRUCK FIN ACH', 'loan'], ['2026-11-29', -1800, 'MONTHLY SERVICE FEE', '6400'], ['2026-11-08', -7900, 'ROUTEDESK.EXAMPLE', '6500'],
    ['2026-11-27', surprise.open, `ACH CREDIT ${surprise.party.toUpperCase()}`, 'receipt']].map(([date, amount, text, kind]) => ({ date, amount, text, kind, ...(kind === 'receipt' ? { invoice: surprise } : {}) }))
  for (let i = 0; cleared.length + unrecorded.length < 60; i++) unrecorded.push({ date: `2026-11-${String(2 + i).padStart(2, '0')}`, amount: -cents(31 + i * 3.17), text: `BLUEBIRD FUEL ${4100 + i}`, kind: '6200' })
  const november = [...cleared, ...unrecorded].sort((a, b) => a.date.localeCompare(b.date))
  const closing = statementBalance + november.reduce((s, l) => s + l.amount, 0)
  // The first week in Pantry. What the bank shows, and what happened behind each line.
  const pick = n => open.invoices.filter(i => i.open === i.total && i.open > cents(600) && i.date.startsWith('2026-11') && !i.type && i.num)[n]
  const week = {
    paid: { invoice: pick(1), date: '2026-12-02', amount: pick(1).open, text: `MOBILE DEPOSIT ${pick(1).party.toUpperCase()}` },
    part: { invoice: pick(3), date: '2026-12-03', amount: cents(500), text: `ACH CREDIT ${pick(3).party.toUpperCase()}` },
    billPaid: { party: 'Núñez Tent Repair', num: '88', date: '2026-12-03', amount: cents(975), text: 'CHECK 2301' },
    bill: { party: 'Pike Linen Service', num: 'PL-885', date: '2026-12-04', due: '2027-01-03', amount: cents(512.4) },
    sale: { party: 'Willow Chapel', date: '2026-12-02', due: '2027-01-01', amount: cents(640) },
    payroll: { date: '2026-12-04', gross: cents(9850), net: cents(7420), withheld: cents(2430), text: 'QUICKBOOKS PAYROLL' },
  }
  const settled = [...notYet].filter(t => t.num !== '1987').map(t => ({ date: '2026-12-01', amount: t.amount, text: /Check/.test(t.type) ? `CHECK ${t.num}` : (t.name || t.memo || t.type).toUpperCase(), of: t }))
  const december = [...settled, week.paid, week.part, { ...week.billPaid, amount: -week.billPaid.amount }, { ...week.payroll, amount: -week.payroll.net }].map(({ date, amount, text }) => ({ date, amount, text })).sort((a, b) => a.date.localeCompare(b.date))
  const statement = (lines) => csv([['Date', 'Description', 'Amount'], ...lines.map(l => [us(l.date), l.text, money(l.amount)])])

  // What QuickBooks writes.
  const net = new Map(ACCOUNTS.map(a => [a[0], 0]))
  for (const t of txns) for (const [a, v] of t.lines) net.set(a, net.get(a) + v)
  const full = code => ACCOUNTS.find(a => a[0] === code)[1]
  const stamp = '"Tuesday, December 1, 2026 08:41 AM GMT-05:00"\n'
  const head = (report, when) => csv([[NAME], [report], [when]])
  const asOf = 'As of November 30, 2026'
  const email = (name, i) => i % 13 === 5 ? '' : i % 17 === 3 ? `ap@${slug(name)}.example, events@${slug(name)}.example` : `billing@${slug(name)}.example`
  const grouped = (rows, columns, line) => {
    const out = [columns], parties = [...new Set(rows.map(r => r.party))].sort((a, b) => a.localeCompare(b))
    for (const p of parties) {
      const mine = rows.filter(r => r.party === p).sort((a, b) => a.date.localeCompare(b.date))
      out.push([p], ...mine.map(line), [`Total for ${p}`, ...columns.slice(3).map(() => ''), '$' + comma(mine.reduce((s, r) => s + r.total, 0)), '$' + comma(mine.reduce((s, r) => s + r.open, 0))])
    }
    out.push(['TOTAL', ...columns.slice(3).map(() => ''), '$' + comma(rows.reduce((s, r) => s + r.total, 0)), '$' + comma(rows.reduce((s, r) => s + r.open, 0))])
    return csv(out)
  }
  const invoices = open.invoices.filter(i => i.open), bills = open.bills.filter(b => b.open)
  const trialBalance = ACCOUNTS.filter(a => net.get(a[0])).map(a => ({ code: a[0], account: a[1], debit: Math.max(net.get(a[0]), 0), credit: Math.max(-net.get(a[0]), 0) }))
  const total = k => trialBalance.reduce((s, r) => s + r[k], 0)
  const ledger = []
  for (const [code, name] of ACCOUNTS) {
    const rows = txns.filter(t => t.date > '2026-06-30').flatMap(t => t.lines.filter(l => l[0] === code).map(l => [t, l[1]]))
    if (!rows.length) continue
    let running = txns.filter(t => t.date <= '2026-06-30').flatMap(t => t.lines).filter(l => l[0] === code).reduce((s, l) => s + l[1], 0)
    ledger.push([name], ['', 'Beginning Balance', '', '', '', '', '', '', comma(running)])
    for (const [t, v] of rows) { running += v; ledger.push(['', us(t.date), t.type, t.num, t.name, t.memo, t.lines.length > 2 ? '-Split-' : full(t.lines.find(l => l[0] !== code)?.[0] ?? code), comma(v), comma(running)]) }
    ledger.push([`Total for ${name}`, '', '', '', '', '', '', '$' + comma(rows.reduce((s, r) => s + r[1], 0)), ''])
  }
  const files = {
    accounts: { name: 'Account List.csv', content: head('Account List', '') + csv([['Account #', 'Full name', 'Type', 'Detail type', 'Description', 'Total balance'], ...ACCOUNTS.map(a => [a[0], a[1], a[2], a[3], '', comma(net.get(a[0]))])]) + '\n' + stamp },
    customers: { name: 'Customer Contact List.csv', content: head('Customer Contact List', '') + csv([['Customer full name', 'Phone numbers', 'Email', 'Full name', 'Billing address', 'Shipping address'],
      ...customers.map((n, i) => [n, i % 6 ? `Phone:(718) 555-${String(100 + i).padStart(4, '0')}` : '', email(n, i), '', i % 7 ? `${10 + i} Orchard St, Brooklyn, NY 11201` : '', ''])]) + '\n' + stamp },
    vendors: { name: 'Vendor Contact List.csv', content: head('Vendor Contact List', '') + csv([['Vendor', 'Phone numbers', 'Email', 'Full name', 'Address', 'Account #'],
      ...vendors.map((n, i) => [n, '', email(n, i), '', i % 3 ? `${200 + i} Depot Rd, Queens, NY 11101` : '', i % 4 ? '' : `MF-${7000 + i}`])]) + '\n' + stamp },
    trialBalance: { name: 'Trial Balance.csv', content: head('Trial Balance', asOf) + csv([['', 'Debit', 'Credit'], ...trialBalance.map(r => [`${r.code} ${r.account}`, r.debit ? comma(r.debit) : '', r.credit ? comma(r.credit) : '']), ['TOTAL', '$' + comma(total('debit')), '$' + comma(total('credit'))]]) + '\n' + stamp.replace('"', '"Accrual Basis ') },
    openInvoices: { name: 'Open Invoices.csv', content: head('Open Invoices', asOf) + grouped(invoices, ['', 'Date', 'Transaction type', 'Num', 'Terms', 'Due date', 'Amount', 'Open balance'],
      r => ['', us(r.date), r.type ?? 'Invoice', r.num, r.terms, r.due ? us(r.due) : '', comma(r.total), comma(r.open)]) + '\n' + stamp },
    unpaidBills: { name: 'Unpaid Bills.csv', content: head('Unpaid Bills', asOf) + grouped(bills, ['', 'Date', 'Transaction type', 'Num', 'Due date', 'Past due', 'Amount', 'Open balance'],
      r => ['', us(r.date), r.type ?? 'Bill', r.num, r.due ? us(r.due) : '', '0', comma(r.total), comma(r.open)]) + '\n' + stamp },
    generalLedger: { name: 'General Ledger.csv', content: head('General Ledger', 'July 1 - November 30, 2026') + csv([['', 'Date', 'Transaction Type', 'Num', 'Name', 'Memo/Description', 'Split', 'Amount', 'Balance'], ...ledger]) + '\n' + stamp.replace('"', '"Accrual Basis ') },
  }
  return {
    legalName: NAME, files, accounts: ACCOUNTS, customers, vendors, invoices, bills, trialBalance, surprise,
    // From the reconciliation report: the October balance, and what had not cleared by the move.
    bank: { account: 'Operating Checking', institution: 'Harbor Savings', last4: '4410', statementDate: reconciled, statementBalance: money(statementBalance),
      outstanding: outstanding.map(t => ({ date: t.date, amount: money(t.amount), type: t.type, number: t.num, name: t.name })) },
    savings: { account: 'Tax Savings', institution: 'Harbor Savings', last4: '9035', statementBalance: '12000.00' },
    november: { lines: november, opening: money(statementBalance), closing: money(closing), content: statement(november) },
    december: { lines: december, opening: money(closing), closing: money(closing + december.reduce((s, l) => s + l.amount, 0)), content: statement(december) },
    week,
    // Kept on a card by the office phone. QuickBooks has no field for it and no export carries it.
    stop: ['O’Hara Family Reunion', 'Willow Chapel', 'Café Lumière'],
    // What no report carries: settings, work in hand and how the office runs.
    office: {
      settings: { fiscalYearStarts: 'July', closedThrough: '2026-06-30', closedBy: 'Ledger Lane CPA', timeZone: 'America/New_York', basis: 'accrual', invoiceTerms: 'Net 30', reminders: 'three days after the due date' },
      people: ['two owners', 'bookkeeper, Tuesdays and Fridays', 'dispatcher', 'warehouse lead', 'two drivers', 'seasonal assistant'],
      salesTax: { state: 'NY', filed: 'quarterly', period: '2026-09-01 to 2026-11-30', due: '2026-12-20', owed: money(-net.get('2200')) },
      recurring: [
        { kind: 'invoice', party: 'Juniper School', every: 'month', next: '2026-12-01', amount: '350.00', sends: 'automatically' },
        { kind: 'invoice', party: '1st Ward Block Association', every: 'quarter', next: '2027-01-01', amount: '600.00', sends: 'after review' },
        { kind: 'bill', party: 'Granite Warehouse Partners', every: 'month', next: '2026-12-01', amount: '4200.00' }],
      bankRules: [
        { name: 'Fuel', order: 1, when: 'Bank text contains BLUEBIRD FUEL, money out', then: 'Fuel', autoAdd: true },
        { name: 'Fee', order: 2, when: 'Bank text contains SERVICE FEE, money out', then: 'Bank Charges', autoAdd: true },
        { name: 'Card deposits', order: 3, when: 'Bank text contains SQUARE or STRIPE, money in', then: 'Rental Income', autoAdd: false }],
      habits: ['Takes a photo of each fuel receipt on the phone', 'Sends the open balance list to both owners on Fridays', 'Compares this month with the same month last year', 'Reconciles in the first week, from the paper statement', 'Prints checks on Thursdays'],
    },
  }
}

if (process.argv[2] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const c = company(), dir = process.argv[2]
  await mkdir(dir, { recursive: true })
  for (const f of Object.values(c.files)) await writeFile(join(dir, f.name), f.content)
  await writeFile(join(dir, 'Bank November.csv'), c.november.content)
  await writeFile(join(dir, 'Bank December.csv'), c.december.content)
  await writeFile(join(dir, 'Office.json'), JSON.stringify(c.office, null, 2))
  await writeFile(join(dir, 'Reconciliation report.json'), JSON.stringify({ checking: c.bank, savings: c.savings, stop: c.stop }, null, 2))
  console.log(JSON.stringify({ customers: c.customers.length, vendors: c.vendors.length, openInvoices: c.invoices.length, unpaidBills: c.bills.length, bankLines: c.november.lines.length, outstanding: c.bank.outstanding.length }))
}
