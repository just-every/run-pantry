// The books in QuickBooks Online up to 31 January 2027, and the exports people take from them.
// Report layouts: MOVE-IN.md, tests/api/move-in-company.mjs and the public help pages named in REPORT.md.
import { ACCOUNTS, NAME, NORMAL, RENAMED, cents, comma, csv, customers, day, money, sale, supplierAccount, suppliers, us } from './company.mjs'

export const CUTOVER = '2027-01-31'
const txns = [], invoices = [], bills = []
const post = (date, type, num, name, lines, memo = '') => { const t = { date, type, num, name, memo, lines }; if (lines.reduce((s, l) => s + l[1], 0)) throw new Error('does not balance ' + type + num); txns.push(t); return t }
const invoice = (num, party, date, fixtures, fitting, { terms = 30, paid } = {}) => {
  const s = sale(party, fixtures, fitting), i = { num, date, due: day(date, terms), type: 'Invoice', open: s.total, ...s }
  invoices.push(i); post(date, 'Invoice', num, party, s.lines, 'Shopfitting')
  if (paid) { post(paid, 'Payment', String(5400 + invoices.length), party, [['1000', s.total], ['1200', -s.total]]); i.open = 0 }
  return i
}
const bill = (num, party, date, due, amount, paid) => {
  const a = cents(amount), b = { num, party, date, due, type: 'Bill', total: a, open: a }
  bills.push(b); post(date, 'Bill', num, party, [[supplierAccount(party), a], ['2000', -a]])
  if (paid) { post(paid[0], 'Bill Payment (Check)', paid[1], party, [['2000', a], ['1000', -a]]); b.open = 0 }
  return b
}

// Everything before 2027 as one opening entry; the old open items stand behind its receivables and payables.
invoice('1102', 'Lantern Coffee House', '2026-09-14', 850, 529)
invoice('1138', 'Fishtown Ceramics', '2026-11-20', 500, 335)
invoice('1144', 'St. Monica’s Thrift', '2026-12-02', 0, 540)
invoice('1147', 'Copper Outfitters', '2026-12-04', 1240, 760)
invoice('1149', 'Linden Gallery', '2026-12-09', 0, 1875)
invoice('1151', 'Cooper River Dental', '2026-12-15', 3200, 1888)
invoice('1153', 'Heron Salon', '2026-12-17', 615.5, 240)
invoice('1156', 'Halloran Retail Group:Store 3 Cherry Hill', '2026-12-21', 1600, 709.5)
invoice('1157', 'Halloran Retail Group:Store 9 Marlton', '2026-12-21', 800, 327.25)
invoice('1158', RENAMED.to, '2026-12-21', 2250, 937.75)
invoice('1160', 'Saffron Bakery', '2026-12-22', 420, 180, { paid: '2027-01-12' })
invoice('1161', 'Indigo Optical', '2026-12-28', 2875, 1300, { paid: '2027-01-22' })
bill('KT-2207', 'Keystone Timber', '2026-12-18', '2027-01-17', 1864.2, ['2027-01-15', '3181'])
bill('PVR-60', 'Penn Van Repairs', '2026-12-29', '2027-01-28', 415)
bill('AL-771', 'Atlantic Laminates', '2026-12-30', '2027-02-13', 2210.75)
const before = new Map()
for (const t of txns.filter(t => t.date <= '2026-12-31')) for (const [a, v] of t.lines) if (['1200', '2000'].includes(a)) before.set(a, (before.get(a) ?? 0) + v)
txns.splice(0, txns.length, ...txns.filter(t => t.date > '2026-12-31'))
const opening = [['1000', cents(52206.38)], ['1010', cents(18000)], ['1200', before.get('1200')], ['1300', cents(2600)], ['1350', cents(1800)], ['1500', cents(38450)], ['1510', cents(52900)], ['1590', -cents(33720)],
  ['2000', before.get('2000')], ['2100', -cents(1186.4)], ['2200', -cents(612.3)], ['2210', -cents(348.95)], ['2300', -cents(2180)], ['2500', -cents(27640.18)], ['3000', -cents(45000)]]
opening.push(['3900', -opening.reduce((s, l) => s + l[1], 0)])
post('2026-12-31', 'Journal Entry', 'CPA-26', '', opening, 'Balances after the accountant closed 2026')

// January.
invoice('1163', 'Juniper Yoga', '2027-01-06', 700, 533)
invoice('1164', 'Willow Barbers', '2027-01-06', 380, 145, { paid: '2027-01-26' })
invoice('1165', 'Cobalt Records', '2027-01-07', 0, 960)
invoice('1167', 'Maple Toys', '2027-01-08', 1985.4, 620)
invoice('1169', 'Marlow Street Bakery', '2027-01-08', 900, 296)
invoice('1171', 'Ember Florist', '2027-01-12', 268, 90)
invoice('1172', 'Violet Deli', '2027-01-13', 0, 1430)
invoice('1174', 'Copper Gallery', '2027-01-14', 512.25, 410)
invoice('1179', 'Copper Salon', '2027-01-18', 450, 200)
invoice('1183', 'Willow Toys', '2027-01-21', 0, 645)
invoice('1177', 'Fern Hardware', '2027-01-15', 1180, 0)
invoice('1178', 'Slate Hardware', '2027-01-18', 640, 385)
invoice('1181', 'Harbor & Vine', '2027-01-20', 480, 468.2)
invoice('1182', 'Linden Outfitters', '2027-01-20', 2310, 1150)
invoice('1184', 'Heron Toys', '2027-01-21', 0, 275)
invoice('', 'Wissahickon Cycles', '2027-01-22', 200, 113)
invoice('1185', 'Saffron Salon', '2027-01-22', 745, 260)
invoice('1187', 'Quill & Fern Books', '2027-01-25', 1300, 530)
invoice('1188', 'Delmar Glass Co', '2027-01-26', 1200, 860.5)
invoice('1189', 'Peña’s Tacos, Inc.', '2027-01-26', 925, 340)
invoice('1190', 'Ridge Avenue Partners:Unit 4', '2027-01-27', 0, 760)
invoice('1191', 'Oak Lane Properties:Unit 4', '2027-01-27', 250, 550)
invoice('1192', 'Penrose Pharmacy', '2027-01-28', 1000, 424)
invoice('1193', 'Ridge Avenue Partners', '2027-01-28', 0, 395)
invoice('1194', 'Indigo Records', '2027-01-29', 330, 210, { terms: 15 })
const held = (type, num, party, date, amount, lines) => { post(date, type, num, party, lines); invoices.push({ num, type, party, date, due: '', total: -amount, open: -amount }) }
// Paid at the counter in January and never put against invoice 1169.
held('Payment', '5521', 'Marlow Street Bakery', '2027-01-14', sale('Marlow Street Bakery', 900, 296).total, [['1000', cents(1250)], ['1200', -cents(1250)]])
held('Credit Memo', '1175', 'Harbor & Vine', '2027-01-15', cents(319.88), [['1200', -cents(319.88)], ['4100', cents(300)], ['2210', cents(19.88)]])

bill('RENT-01', 'Kensington Yard Holdings', '2027-01-01', '2027-01-05', 3900, ['2027-01-05', '3178'])
bill('KS-880', 'Keystone Scaffold', '2027-01-08', '2027-01-18', 742.6, ['2027-01-19', '3187'])
bill('KT-2231', 'Keystone Timber', '2027-01-11', '2027-02-10', 2318.45)
bill('OE-519', 'Ortega Electric', '2027-01-12', '2027-02-11', 1650)
bill('BH-3301', 'Brandywine Hardware', '2027-01-12', '2027-02-11', 286.17)
bill('LT-0127', 'Liberty Telecom', '2027-01-13', '2027-02-04', 214.6)
bill('SP-4410', 'Schuylkill Power', '2027-01-14', '2027-02-05', 397.32)
bill('DVW-118', 'Delaware Valley Waste', '2027-01-15', '2027-02-14', 366)
bill('DG-702', 'Delmar Glass Co.', '2027-01-18', '2027-02-17', 1140)
bill('TP-33', 'Tull Plastering', '2027-01-19', '2027-02-18', 980)
bill('AL-790', 'Atlantic Laminates', '2027-01-20', '2027-02-19', 655.9)
bill('AJ-14', 'Ajax Joinery', '2027-01-20', '2027-02-19', 1240)
bill('BP-207', 'Bristol Paints', '2027-01-21', '2027-02-20', 188.35)
bill('CS-91', 'Crown Steel', '2027-01-21', '2027-02-20', 512)
bill('KT-2249', 'Keystone Timber', '2027-01-22', '2027-02-21', 1467.08)
bill('CM-Q1', 'Commonwealth Mutual', '2027-01-22', '2027-02-21', 1125)
bill('DF-66', 'Dorset Flooring', '2027-01-25', '2027-02-24', 875.5)
bill('OE-524', 'Ortega Electric', '2027-01-26', '2027-02-25', 720)
bill('', 'Penn Van Repairs', '2027-01-27', '2027-02-26', 138.75)
bill('LL-1101', 'Loom & Ledger CPA', '2027-01-29', '2027-02-28', 950)
bill('BH-3318', 'Brandywine Hardware', '2027-01-29', '2027-02-28', 94.02)

for (const d of ['2027-01-08', '2027-01-22']) post(d, 'Payroll Check', 'DD', 'Payroll', [['6000', cents(8640)], ['1000', -cents(6512)], ['2300', -cents(2128)]], 'Payroll ' + d)
post('2027-01-15', 'Tax Payment', 'EFTPS', 'IRS', [['2300', cents(2180)], ['1000', -cents(2180)]], 'Payroll taxes')
post('2027-01-20', 'Sales Tax Payment', '', 'Pennsylvania Department of Revenue', [['2200', cents(612.3)], ['1000', -cents(612.3)]])
post('2027-01-20', 'Sales Tax Payment', '', 'New Jersey Division of Taxation', [['2210', cents(348.95)], ['1000', -cents(348.95)]])
post('2027-01-11', 'Expense', '', 'Tri-State Bank Auto', [['2500', cents(498.36)], ['6800', cents(143.82)], ['1000', -cents(642.18)]], 'Van loan')
post('2027-01-15', 'Check', '3184', 'Dana Brackett', [['3100', cents(3000)], ['1000', -cents(3000)]], 'Draw')
post('2027-01-10', 'Credit Card Payment', '', 'Company Card', [['2100', cents(1186.4)], ['1000', -cents(1186.4)]])
post('2027-01-31', 'Deposit', '', '', [['1010', cents(9.18)], ['8000', -cents(9.18)]], 'Interest')
const charge = (date, name, account, amount) => post(date, 'Credit Card Expense', '', name, [[account, cents(amount)], ['2100', -cents(amount)]])
charge('2027-01-06', 'Rt 1 Fuel', '6200', 71.2); charge('2027-01-13', 'Rt 1 Fuel', '6200', 66.45); charge('2027-01-15', 'PlanDesk', '6500', 89); charge('2027-01-20', 'Brandywine Hardware', '5200', 143.77)
const late = [charge('2027-01-25', 'Rt 1 Fuel', '6200', 69.9), charge('2027-01-28', 'Fastener Barn', '5200', 118.32), charge('2027-01-30', 'Rt 1 Fuel', '6200', 58.14)]
// Banked on Saturday the 30th; the bank shows it on the 1st.
const transit = invoice('1186', 'Violet Toys', '2027-01-22', 0, 480, { paid: '2027-01-30' })
txns.sort((a, b) => a.date.localeCompare(b.date))

const balances = new Map(ACCOUNTS.map(a => [a[0], 0]))
for (const t of txns) for (const [a, v] of t.lines) balances.set(a, balances.get(a) + v)
export const openInvoices = invoices.filter(i => i.open), unpaidBills = bills.filter(b => b.open), old = { balances, invoices, bills, txns }
export const banks = {
  checking: { account: 'Operating Checking', last4: '4417', statementDate: CUTOVER, statementBalance: balances.get('1000') + cents(742.6) - transit.total,
    outstanding: [{ date: '2027-01-19', type: 'Bill Payment (Check)', num: '3187', name: 'Keystone Scaffold', amount: -cents(742.6) }, { date: '2027-01-30', type: 'Payment', num: String(5400), name: 'Violet Toys', amount: transit.total }] },
  savings: { account: 'Reserve Savings', last4: '9023', statementDate: CUTOVER, statementBalance: balances.get('1010'), outstanding: [] },
  card: { account: 'Company Card', last4: '6630', statementDate: '2027-01-22', statementBalance: balances.get('2100') + late.reduce((s, t) => s - t.lines[1][1], 0), outstanding: late.map(t => ({ date: t.date, type: t.type, num: '', name: t.name, amount: t.lines[1][1] })) },
}

// ---- what QuickBooks writes
const long = d => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const head = (report, when) => csv([[NAME], [report], [when]]), stamp = d => `"${new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })}, ${long(d)} 09:12 AM GMT-05:00"\n`
const former = name => name === RENAMED.to ? RENAMED.from : name

/** Grouped by party; sub-customers stand under their parent with only their own name, as QuickBooks nests them. */
function grouped(rows, columns, line) {
  const out = [columns], blanks = columns.slice(3).map(() => ''), sum = (mine, k) => '$' + comma(mine.reduce((s, r) => s + r[k], 0))
  const total = (name, mine) => out.push([`Total for ${name}`, ...blanks, sum(mine, 'total'), sum(mine, 'open')])
  const put = mine => out.push(...mine.sort((a, b) => a.date.localeCompare(b.date)).map(line))
  for (const p of [...new Set(rows.map(r => r.party.split(':')[0]))].sort((a, b) => a.localeCompare(b))) {
    const all = rows.filter(r => r.party.split(':')[0] === p), subs = [...new Set(all.filter(r => r.party !== p).map(r => r.party))].sort()
    out.push([p]); put(all.filter(r => r.party === p))
    for (const s of subs) { const mine = all.filter(r => r.party === s), name = s.split(':')[1]; out.push([name]); put(mine); total(name, mine) }
    total(subs.length ? `${p} with sub-customers` : p, all)
  }
  out.push(['TOTAL', ...blanks, sum(rows, 'total'), sum(rows, 'open')]); return csv(out)
}
/** The exports as somebody takes them: on which day, as of which day, before or after the sub-customer got its new name. */
export function exports({ taken = '2027-02-01', asOf = CUTOVER, renamed = true, inactive = false } = {}) {
  const n = renamed ? x => x : former, stampA = stamp(taken).replace('"', '"Accrual Basis ')
  const at = list => list.map(r => ({ ...r, party: n(r.party) }))
  const tb = ACCOUNTS.filter(a => balances.get(a[0])), side = (v, sign) => sign * v > 0 ? comma(Math.abs(v)) : '', sum = sign => '$' + comma(tb.reduce((s, a) => s + Math.max(sign * balances.get(a[0]), 0), 0))
  const extra = asOf > CUTOVER ? [{ num: '1195', party: 'Copper Salon', type: 'Invoice', date: asOf, due: day(asOf, 30), total: cents(610), open: cents(610) }] : []
  const ledger = []
  for (const [code, name] of ACCOUNTS) {
    const rows = txns.filter(t => t.date > '2026-12-31').flatMap(t => t.lines.filter(l => l[0] === code).map(l => [t, l[1]])); if (!rows.length) continue
    let running = opening.find(l => l[0] === code)?.[1] ?? 0
    ledger.push([name], ['', 'Beginning Balance', '', '', '', '', '', '', comma(running)])
    for (const [t, v] of rows) { running += v; ledger.push(['', us(t.date), t.type, t.num, n(t.name), t.memo, t.lines.length > 2 ? '-Split-' : NORMAL[t.lines.find(l => l[0] !== code)[0]], comma(v), comma(running)]) }
    ledger.push([`Total for ${name}`, '', '', '', '', '', '', '$' + comma(rows.reduce((s, r) => s + r[1], 0)), ''])
  }
  return {
    'Account List.csv': head('Account List', '') + csv([['Account #', 'Full name', 'Type', 'Detail type', 'Description', 'Total balance'], ...ACCOUNTS.filter(a => inactive || a[4] !== 'inactive').map(a => [a[0], a[1], a[2], a[3], '', comma(balances.get(a[0]))])]) + '\n' + stamp(taken),
    'Customer Contact List.csv': head('Customer Contact List', '') + csv([['Customer full name', 'Phone numbers', 'Email', 'Full name', 'Billing address', 'Shipping address'], ...customers.map(c => [n(c.name), 'Phone:' + c.phone, c.email, '', c.address, ''])]) + '\n' + stamp(taken),
    'Vendor Contact List.csv': head('Vendor Contact List', '') + csv([['Vendor', 'Phone numbers', 'Email', 'Full name', 'Address', 'Account #'], ...suppliers.map(s => [s.name, '', s.email, '', s.address, ''])]) + '\n' + stamp(taken),
    'Trial Balance.csv': head('Trial Balance', 'As of January 31, 2027') + csv([['', 'Debit', 'Credit'], ...tb.map(a => [`${a[0]} ${a[1]}`, side(balances.get(a[0]), 1), side(balances.get(a[0]), -1)]), ['TOTAL', sum(1), sum(-1)]]) + '\n' + stampA,
    'Open Invoices.csv': head('Open Invoices', 'As of ' + long(asOf)) + grouped(at([...openInvoices, ...extra]), ['', 'Date', 'Transaction type', 'Num', 'Terms', 'Due date', 'Amount', 'Open balance'], r => ['', us(r.date), r.type, r.num, r.due ? (r.num === '1194' ? 'Net 15' : 'Net 30') : '', r.due ? us(r.due) : '', comma(r.total), comma(r.open)]) + '\n' + stamp(taken),
    'Unpaid Bills.csv': head('Unpaid Bills', 'As of January 31, 2027') + grouped(at(unpaidBills), ['', 'Date', 'Transaction type', 'Num', 'Due date', 'Past due', 'Amount', 'Open balance'], r => ['', us(r.date), r.type, r.num, us(r.due), '0', comma(r.total), comma(r.open)]) + '\n' + stamp(taken),
    'General Ledger.csv': head('General Ledger', 'January 1 - January 31, 2027') + csv([['', 'Date', 'Transaction Type', 'Num', 'Name', 'Memo/Description', 'Split', 'Amount', 'Balance'], ...ledger]) + '\n' + stampA,
  }
}
export function reconciliation() {
  const part = (title, b) => `${title} (…${b.last4}), Tri-State Bank\nPeriod ending ${us(b.statementDate)}\nStatement ending balance   ${comma(b.statementBalance)}\nRegister balance as of ${us(CUTOVER)}   ${comma(b.statementBalance + b.outstanding.reduce((s, o) => s + o.amount, 0))}\n` +
    (b.outstanding.length ? `Uncleared transactions as of ${us(CUTOVER)}\n` + b.outstanding.map(o => `  ${us(o.date)}  ${o.type}  ${o.num}  ${o.name}  ${comma(o.amount)}`).join('\n') + '\n' : 'No uncleared transactions\n')
  return `${NAME}\nReconciliation reports, printed 02/01/2027\n\n` + [part('Operating Checking', banks.checking), part('Reserve Savings', banks.savings), part('Company Card (what we owe is shown as a negative)', banks.card)].join('\n')
}
if (Math.abs([...balances.values()].reduce((s, v) => s + v, 0))) throw new Error('trial balance')
const ar = openInvoices.reduce((s, i) => s + i.open, 0), ap = unpaidBills.reduce((s, b) => s + b.open, 0)
if (ar !== balances.get('1200') || -ap !== balances.get('2000')) throw new Error(`open items ${ar} ${balances.get('1200')} ${ap} ${balances.get('2000')}`)
export const counts = { customers: customers.length, suppliers: suppliers.length, openInvoices: openInvoices.filter(i => i.open > 0).length, unpaidBills: unpaidBills.length, receivable: money(ar), payable: money(ap) }
