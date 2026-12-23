// February and March 2027 as they happened: what reached the office on which day, and the true record of it, kept apart
// from Pantry. `known` is the day the company could first know of a thing. Amounts are cents.
import { SUPPLIERS, TAX, cents, comma, csv, customers, day, money, sale, us } from './company.mjs'
import { banks, old } from './old-books.mjs'

const NEW = [{ name: 'Passyunk Paper Co', state: 'PA', email: 'hello@passyunk-paper.example.com', address: '1901 E Passyunk Ave, Philadelphia, PA 19148' }]
for (const c of NEW) if (!customers.some(x => x.name === c.name)) customers.push(c)
export const events = [], bankLines = { checking: [], savings: [], card: [] }, mail = []
const ev = (date, known, kind, lines, more = {}) => { if (lines.reduce((s, l) => s + l[1], 0)) throw new Error('unbalanced ' + kind + date); const e = { date, known, kind, lines, ...more }; events.push(e); return e }
const friday = d => { let x = d; while (new Date(x + 'T12:00:00Z').getUTCDay() !== 5) x = day(x, 1); return x }
/** Checking's file goes out on Friday and shows everything to Thursday; at a month end it goes out on the 1st. */
export const files = [['2027-02-01', '2027-02-04', '2027-02-05'], ['2027-02-05', '2027-02-11', '2027-02-12'], ['2027-02-12', '2027-02-18', '2027-02-19'], ['2027-02-19', '2027-02-25', '2027-02-26'], ['2027-02-26', '2027-02-28', '2027-03-01'],
  ['2027-03-01', '2027-03-04', '2027-03-05'], ['2027-03-05', '2027-03-11', '2027-03-12'], ['2027-03-12', '2027-03-18', '2027-03-19'], ['2027-03-19', '2027-03-25', '2027-03-26'], ['2027-03-26', '2027-03-31', '2027-04-01']]
const shown = d => files.find(f => d >= f[0] && d <= f[1])[2]
const line = (account, date, amount, text) => { bankLines[account].push({ date, amount, text }) }

// ---- invoices: the thirty jobs Ray lists each week
export const invoices = old.invoices.filter(i => i.type === 'Invoice' && i.open).map(i => ({ key: i.num || 'WISS', party: i.party, date: i.date, due: i.due, total: i.total, tax: i.tax, state: i.state, open: i.total, moved: true, settled: [] }))
const credits = { marlow: 125000, harbor: 31988 }
const J = [
  ['J1', '2027-02-01', 'Ardmore Arcade', 0, 450, 'Shopfront maintenance, February'], ['J2', '2027-02-04', 'Copper Barbers', 1450, 620, 'Back bar and mirrors'], ['J3', '2027-02-04', 'Halloran Retail Group:Store 21 Ardmore', 980, 410, 'Gondola end bays'], ['J4', '2027-02-05', 'Indigo Florist', 0, 380, 'Cold room door refit', 15],
  ['J5', '2027-02-09', 'Penrose Pharmacy', 1200, 300, 'Six shelf bays at 200.00'], ['J6', '2027-02-10', 'Willow Deli', 640, 225, 'Counter front'], ['J7', '2027-02-11', 'Fishtown Ceramics', 300, 150, 'Display plinths'], ['J8', '2027-02-12', 'Delmar Glass Co', 0, 512, 'Showroom partition, labor'],
  ['J9', '2027-02-16', 'Heron Records', 2200, 900, 'Record browsers'], ['J10', '2027-02-17', 'Quill & Fern Books', 150, 95, 'Window ledge'], ['J11', '2027-02-18', 'Cobalt Optical', 730, 0, 'Frame displays, supply only'], ['J12', '2027-02-19', 'Ridge Avenue Partners:Unit 7', 0, 1250, 'Strip-out'],
  ['J13', '2027-02-23', 'Harbor & Vine', 410, 160, 'Wine rack'], ['J14', '2027-02-24', 'Ember Bakery', 895, 405, 'Bread wall'], ['J15', '2027-02-25', 'Cooper River Dental', 0, 640, 'Reception desk refit, labor'], ['J16', '2027-02-26', 'Passyunk Paper Co', 560, 190, 'Card racks'],
  ['J17', '2027-03-01', 'Ardmore Arcade', 0, 450, 'Shopfront maintenance, March'], ['J18', '2027-03-03', 'Maple Florist', 1120, 480, 'Flower stands'], ['J19', '2027-03-04', 'Halloran Retail Group:King of Prussia Flagship', 2650, 1175, 'Cash wrap'],
  ['J20', '2027-03-09', 'Linden Salon', 330, 140, 'Retail shelf'], ['J21', '2027-03-10', 'Oak Lane Properties', 0, 870, 'Common hall doors'], ['J22', '2027-03-11', 'Saffron Toys', 1580, 600, 'Play table and shelving'], ['J23', '2027-03-12', 'Violet Gallery', 0, 295, 'Picture rail'],
  ['J24', '2027-03-16', 'Juniper Yoga', 240, 110, 'Mat rack'], ['J25', '2027-03-17', 'Copper Records', 875, 330, 'Listening bar'], ['J26', '2027-03-18', 'Marlow Street Bakery', 505, 0, 'Cake stand, supply only'], ['J27', '2027-03-19', 'Peña’s Tacos, Inc.', 690, 260, 'Order counter'],
  ['J28', '2027-03-23', 'Slate Salon', 1040, 415, 'Color bar'], ['J29', '2027-03-24', 'Wissahickon Cycles', 175, 85, 'Helmet wall'], ['J30', '2027-03-25', 'Penrose Pharmacy', 0, 520, 'Counter move, labor'],
]
for (const [key, date, party, fixtures, fitting, what, terms = 30] of J) {
  const s = sale(party, fixtures, fitting), known = friday(date)
  invoices.push({ key, party, date, due: day(date, terms), terms, total: s.total, tax: s.tax, state: s.state, fixtures: s.fixtures, fitting: s.fitting, open: s.total, what, known, settled: [] })
  ev(date, known, 'invoice', s.lines, { key, party })
}
const inv = key => { const i = invoices.find(x => x.key === key); if (!i) throw new Error(key); return i }
/** Money from a customer; `paid` is when they paid, `date` when the bank shows it. */
function received(date, text, parts, { paid = date, fee = 0 } = {}) {
  const total = parts.reduce((s, p) => s + (p[1] ?? inv(p[0]).open), 0)
  ev(date, shown(date), 'receipt', [['1000', total - fee], ...(fee ? [['6450', fee]] : []), ['1200', -total]], { text })
  for (const [key, amount = inv(key).open] of parts) { const i = inv(key); i.open -= amount; i.settled.push({ paid, date, known: shown(date), amount, how: 'money' }); if (i.open < 0) throw new Error('too much ' + key) }
  line('checking', date, total - fee, text)
}
const credit = (date, key, amount, known) => { const i = inv(key); i.open -= amount; i.settled.push({ paid: date, date, known, amount, how: 'credit' }) }

line('checking', '2027-02-01', 48000, 'DEPOSIT 5400')
credit('2027-02-01', '1169', credits.marlow, '2027-02-01'); inv('1169').settled[0].paid = '2027-01-14'
credit('2027-02-01', '1181', credits.harbor, '2027-02-01')
received('2027-02-03', 'ACH CREDIT LINDEN GALLERY', [['1149']])
received('2027-02-04', 'ACH CREDIT HERON SALON', [['1153']])
// Paid on the 4th through the "Pay now" link of the old invoice mail: QuickBooks takes it, keeps 2.9% + 0.25 and pays out the rest.
received('2027-02-08', 'INTUIT PYMT SOLN DEPOSIT 1187', [['1187']], { paid: '2027-02-04', fee: 5558 })
received('2027-02-09', 'ACH CREDIT MAPLE TOYS', [['1167']])
received('2027-02-10', 'ACH CREDIT COBALT RECORDS', [['1165']])
received('2027-02-12', 'ACH CREDIT COOPER RIVER DENTAL', [['1151', 200000]])
received('2027-02-15', 'ACH CREDIT ARDMORE ARCADE', [['J1']])
received('2027-02-16', 'ACH CREDIT INDIGO RECORDS', [['1194']])
received('2027-02-17', 'ACH CREDIT HALLORAN RETAIL GRP 1156 1157 1158', [['1156'], ['1157'], ['1158']])
received('2027-02-18', 'ACH CREDIT COPPER OUTFITTERS', [['1147']])
received('2027-02-19', 'ACH CREDIT SLATE HARDWARE', [['1178']])
received('2027-02-22', 'ACH CREDIT LINDEN OUTFITTERS', [['1182']])
received('2027-02-24', 'ACH CREDIT PENROSE PHARMACY', [['1192']])
received('2027-02-25', 'ACH CREDIT HARBOR & VINE', [['1181']])
received('2027-02-26', 'ACH CREDIT FERN HARDWARE', [['1177']])
received('2027-02-26', 'ACH CREDIT PENROSE PHARMACY', [['J5']])
received('2027-03-01', 'DEPOSIT 4471', [['1163']], { paid: '2027-02-27' })
received('2027-03-02', 'ACH CREDIT DELMAR GLASS CO', [['1188']])
received('2027-03-03', 'ACH CREDIT FISHTOWN CERAMICS', [['1138']])
received('2027-03-03', 'ACH CREDIT COPPER BARBERS', [['J2']])
received('2027-03-04', 'ACH CREDIT COPPER SALON', [['1179']])
received('2027-03-08', 'ACH CREDIT INDIGO FLORIST', [['J4']])
received('2027-03-08', 'ACH CREDIT HALLORAN STORE 21', [['J3', 100000]])
received('2027-03-09', 'ACH CREDIT RIDGE AVENUE PARTNERS 1190 1193', [['1190'], ['1193']])
received('2027-03-10', 'ACH CREDIT COOPER RIVER DENTAL', [['1151']])
received('2027-03-10', 'ACH CREDIT DELMAR GLASS CO', [['J8']])
received('2027-03-11', 'ACH CREDIT SAFFRON SALON', [['1185']])
received('2027-03-11', 'ACH CREDIT WILLOW DELI', [['J6']])
received('2027-03-12', 'ACH CREDIT FISHTOWN CERAMICS', [['J7']])
received('2027-03-12', 'ACH CREDIT WISSAHICKON CYCLES', [['WISS']])
received('2027-03-15', 'ACH CREDIT VIOLET DELI', [['1172']])
received('2027-03-16', 'ACH CREDIT PENAS TACOS INC', [['1189']])
received('2027-03-16', 'ACH CREDIT ARDMORE ARCADE', [['J17']])
received('2027-03-17', 'ACH CREDIT HERON RECORDS', [['J9']])
received('2027-03-19', 'ACH CREDIT QUILL & FERN BOOKS', [['J10']])
received('2027-03-22', 'ACH CREDIT COBALT OPTICAL', [['J11']])
received('2027-03-24', 'ACH CREDIT HARBOR & VINE', [['J13']])
received('2027-03-29', 'ACH CREDIT MAPLE FLORIST', [['J18', 80000]])
// One bay came back: 200.00 and its 6% tax. Dana wrote the check on the 4th.
ev('2027-03-03', '2027-03-05', 'credit', [['4100', 20000], [TAX.PA, 1200], ['1200', -21200]], { party: 'Penrose Pharmacy' })
ev('2027-03-04', '2027-03-05', 'refund', [['1200', 21200], ['1000', -21200]], { party: 'Penrose Pharmacy' }); line('checking', '2027-03-09', -21200, 'CHECK 3203')
// The coffee house closed. Dana's word: all of it to Bad Debts.
ev('2027-03-05', '2027-03-05', 'bad debt', [['6900', inv('1102').open], ['1200', -inv('1102').open]], { party: 'Lantern Coffee House' }); credit('2027-03-05', '1102', inv('1102').open, '2027-03-05')

// ---- bills and what was paid
export const bills = old.bills.filter(b => b.open).map(b => ({ key: b.num || 'PVR?', party: b.party, date: b.date, due: b.due, total: b.total, open: b.total, moved: true, known: '2027-02-01' }))
const accountOf = Object.fromEntries([...SUPPLIERS, ['Fishers Veneer', '5000']])
const B = [['2027-02-01', 'RENT-02', 'Kensington Yard Holdings', '2027-02-01', '2027-02-05', 3900, 'Workshop rent, February'], ['2027-02-09', 'KT-2270', 'Keystone Timber', '2027-02-08', '2027-03-10', 1190.4, 'Birch ply, 18 mm'], ['2027-02-12', 'OE-533', 'Ortega Electric', '2027-02-11', '2027-03-13', 1480, 'First fix, Copper Barbers'],
  ['2027-02-15', 'LT-0227', 'Liberty Telecom', '2027-02-13', '2027-03-04', 214.6, 'Phones and internet'], ['2027-02-16', 'SP-4488', 'Schuylkill Power', '2027-02-14', '2027-03-07', 421.08, 'Electricity, workshop'], ['2027-02-16', 'BH-3340', 'Brandywine Hardware', '2027-02-15', '2027-03-17', 163.55, 'Hinges and runners'],
  ['2027-02-18', 'DG-715', 'Delmar Glass Co.', '2027-02-17', '2027-03-19', 1080, 'Toughened shelves'], ['2027-02-22', 'AL-812', 'Atlantic Laminates', '2027-02-19', '2027-03-21', 1734.25, 'Laminate sheets'], ['2027-02-25', 'PVR-71', 'Penn Van Repairs', '2027-02-24', '2027-03-26', 289, 'Brakes, van 2'],
  ['2027-03-01', 'RENT-03', 'Kensington Yard Holdings', '2027-03-01', '2027-03-05', 3900, 'Workshop rent, March'], ['2027-03-05', 'KT-2301', 'Keystone Timber', '2027-03-04', '2027-04-03', 2045.1, 'Oak boards'], ['2027-03-09', 'TP-38', 'Tull Plastering', '2027-03-08', '2027-04-07', 1325, 'Skim, Saffron Toys'],
  ['2027-03-15', 'LT-0327', 'Liberty Telecom', '2027-03-13', '2027-04-04', 214.6, 'Phones and internet'], ['2027-03-16', 'SP-4561', 'Schuylkill Power', '2027-03-14', '2027-04-05', 388.91, 'Electricity, workshop'], ['2027-03-17', 'BH-3371', 'Brandywine Hardware', '2027-03-16', '2027-04-15', 207.34, 'Screws and brackets'],
  ['2027-03-19', 'FV-1', 'Fishers Veneer', '2027-03-18', '2027-04-17', 640, 'Walnut veneer'], ['2027-03-23', 'OE-547', 'Ortega Electric', '2027-03-22', '2027-04-21', 910, 'Lighting, Copper Records'],
  ['2027-03-18', 'DVW-131', 'Delaware Valley Waste', '2027-02-24', '2027-03-26', 388.4, 'Skip, 24 February']]
const billText = ([, num, party, date, due, amount, what]) => `${party}\nINVOICE ${num}\nTo: Brackett & Lowe Shopfitters LLC, Philadelphia\nInvoice date: ${us(date)}\nDue: ${us(due)}\n\n${what}   ${comma(cents(amount))}\n\nTotal due: $${comma(cents(amount))}\nSales tax: none charged\n`
for (const b of B) {
  const [known, key, party, date, due, amount, what] = b, a = cents(amount)
  bills.push({ key, party, date, due, total: a, open: a, known, what })
  // The skip of 24 February turned up when February was closed: it belongs in the first open month.
  ev(key === 'DVW-131' ? known : date, known, 'bill', [[accountOf[party], a], ['2000', -a]], { key, party })
  mail.push({ date: known, from: `${party} <billing@${party.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '')}.example.com>`, subject: `Invoice ${key}`, body: `Please find our invoice ${key} attached. ${key === 'DVW-131' ? 'Apologies, this one should have gone out to you in February.\n' : ''}Thank you for your business.\n`, attach: [[`${key}.txt`, billText(b)]] })
}
export const checks = [] // what Ray writes down
const bil = key => { const b = bills.find(x => x.key === key); if (!b) throw new Error(key); return b }
function paid(date, how, key, written) {
  const b = bil(key), a = b.open, when = written ?? date; b.open = 0; b.paid = when
  const check = /^\d+$/.test(how)
  ev(when, check ? friday(when) : shown(date), 'bill payment', [['2000', a], ['1000', -a]], { key, party: b.party, how }); b.knownPaid = events.at(-1).known
  if (check) checks.push({ no: how, date: when, party: b.party, what: key === 'PVR?' ? 'the unnumbered bill' : key, amount: a })
  line('checking', date, -a, check ? `CHECK ${how}` : how)
}
paid('2027-02-03', '3189', 'PVR-60', '2027-02-01'); paid('2027-02-04', 'ACH LIBERTY TELECOM', 'LT-0127'); paid('2027-02-05', 'ACH SCHUYLKILL POWER', 'SP-4410'); paid('2027-02-05', '3188', 'RENT-02', '2027-02-03')
paid('2027-02-10', '3190', 'KT-2231', '2027-02-08'); paid('2027-02-11', '3191', 'OE-519', '2027-02-08'); paid('2027-02-11', 'ACH BRANDYWINE HARDWARE', 'BH-3301')
paid('2027-02-16', '3192', 'AL-771', '2027-02-11'); paid('2027-02-16', '3193', 'DVW-118', '2027-02-11'); paid('2027-02-18', '3194', 'DG-702', '2027-02-16'); paid('2027-02-19', '3195', 'TP-33', '2027-02-17')
paid('2027-02-22', '3196', 'AL-790', '2027-02-18'); paid('2027-02-22', '3197', 'AJ-14', '2027-02-18'); paid('2027-02-23', '3198', 'KT-2249', '2027-02-19'); paid('2027-02-23', 'ACH COMMONWEALTH MUTUAL', 'CM-Q1'); paid('2027-02-24', 'ACH BRISTOL PAINTS', 'BP-207')
paid('2027-02-25', '3199', 'DF-66', '2027-02-22'); paid('2027-02-26', '3201', 'CS-91', '2027-02-23'); paid('2027-03-01', '3200', 'OE-524', '2027-02-25') // still out at the end of February
paid('2027-03-01', 'ACH LOOM & LEDGER CPA', 'LL-1101'); paid('2027-03-01', 'ACH BRANDYWINE HARDWARE', 'BH-3318'); paid('2027-03-03', '3202', 'PVR?', '2027-03-01'); paid('2027-03-04', 'ACH LIBERTY TELECOM', 'LT-0227'); paid('2027-03-05', 'ACH SCHUYLKILL POWER', 'SP-4488'); paid('2027-03-05', '3204', 'RENT-03', '2027-03-03')
paid('2027-03-10', '3205', 'KT-2270', '2027-03-08'); paid('2027-03-12', '3206', 'OE-533', '2027-03-10'); paid('2027-03-16', 'ACH BRANDYWINE HARDWARE', 'BH-3340'); paid('2027-03-18', '3207', 'DG-715', '2027-03-16'); paid('2027-03-19', '3208', 'AL-812', '2027-03-17')
paid('2027-03-25', '3209', 'PVR-71', '2027-03-23'); paid('2027-03-26', '3210', 'DVW-131', '2027-03-23')
line('checking', '2027-03-02', -74260, 'CHECK 3187')
checks.push({ no: '3203', date: '2027-03-04', party: 'Penrose Pharmacy', what: 'refund, one shelf bay back', amount: 21200 })

// ---- the rest of the bank and the card
for (const d of ['2027-02-05', '2027-02-19', '2027-03-05', '2027-03-19']) {
  ev(d, d, 'payroll', [['6000', 864000], ['1000', -651200], ['2300', -212800]]); line('checking', d, -651200, 'PAYDAY PAYROLL SVC')
  mail.push({ date: d, from: 'Payday Payroll <reports@payday-payroll.example.com>', subject: `Payroll ${us(d)}`, body: `Pay date ${us(d)}\nGross wages and employer taxes  8,640.00\nPaid to staff from checking     6,512.00\nTaxes withheld and owed         2,128.00 (we debit January's, February's and so on on the 15th or 16th of the month after)\n` })
}
const plain = (date, amount, text, lines) => { ev(date, shown(date), 'bank', lines, { text }); line('checking', date, amount, text) }
plain('2027-02-16', -425600, 'EFTPS TAX PAYMENT', [['2300', 425600], ['1000', -425600]]); plain('2027-03-15', -425600, 'EFTPS TAX PAYMENT', [['2300', 425600], ['1000', -425600]])
const jan = { PA: -old.balances.get('2200'), NJ: -old.balances.get('2210') }, taxOf = (month, state) => invoices.filter(i => !i.moved && i.date.startsWith(month) && i.state === state).reduce((s, i) => s + i.tax, 0)
export const tax = { '2027-01': jan, '2027-02': { PA: taxOf('2027-02', 'PA'), NJ: taxOf('2027-02', 'NJ') }, '2027-03': { PA: taxOf('2027-03', 'PA') - 1200, NJ: taxOf('2027-03', 'NJ') } }
for (const [date, owed] of [['2027-02-19', jan], ['2027-03-19', tax['2027-02']]]) { plain(date, -owed.PA, 'PA DEPT OF REVENUE SALES TAX', [['2200', owed.PA], ['1000', -owed.PA]]); plain(date, -owed.NJ, 'NJ DIV OF TAXATION SALES TAX', [['2210', owed.NJ], ['1000', -owed.NJ]]) }
plain('2027-02-11', -64218, 'TRI-STATE AUTO LOAN', [['2500', 50098], ['6800', 14120], ['1000', -64218]]); plain('2027-03-11', -64218, 'TRI-STATE AUTO LOAN', [['2500', 50358], ['6800', 13860], ['1000', -64218]])
plain('2027-02-16', -300000, 'TRANSFER D BRACKETT', [['3100', 300000], ['1000', -300000]]); plain('2027-03-16', -300000, 'TRANSFER D BRACKETT', [['3100', 300000], ['1000', -300000]])
plain('2027-02-26', -1500, 'MONTHLY SERVICE FEE', [['6400', 1500], ['1000', -1500]]); plain('2027-03-31', -1500, 'MONTHLY SERVICE FEE', [['6400', 1500], ['1000', -1500]])
plain('2027-02-26', -200000, 'TRANSFER TO SAVINGS 9023', [['1010', 200000], ['1000', -200000]]); line('savings', '2027-02-26', 200000, 'TRANSFER FROM CHECKING 4417')
for (const [d, a, known] of [['2027-02-28', 830, '2027-03-01'], ['2027-03-31', 1055, '2027-04-01']]) { ev(d, known, 'bank', [['1010', a], ['8000', -a]], { text: 'INTEREST' }); line('savings', d, a, 'INTEREST') }
for (const o of banks.card.outstanding) line('card', o.date, o.amount, o.name.toUpperCase())
const FUEL = '6200', FIX = '5200', SOFT = '6500'
const cardKnown = d => d <= '2027-02-22' ? '2027-02-24' : d <= '2027-02-28' ? '2027-03-01' : d <= '2027-03-22' ? '2027-03-24' : '2027-04-01'
for (const [d, text, account, amount] of [['2027-02-03', 'RT 1 FUEL', FUEL, 64.1], ['2027-02-09', 'FASTENER BARN', FIX, 87.45], ['2027-02-15', 'PLANDESK', SOFT, 89], ['2027-02-17', 'RT 1 FUEL', FUEL, 70.02], ['2027-02-24', 'RT 1 FUEL', FUEL, 61.3], ['2027-02-27', 'FASTENER BARN', FIX, 42.18],
  ['2027-03-03', 'RT 1 FUEL', FUEL, 66.66], ['2027-03-10', 'ZIPPY TOOL RENTAL', FIX, 135], ['2027-03-15', 'PLANDESK', SOFT, 89], ['2027-03-17', 'RT 1 FUEL', FUEL, 72.4], ['2027-03-24', 'RT 1 FUEL', FUEL, 59.9], ['2027-03-29', 'FASTENER BARN', FIX, 51.05]]) {
  const a = cents(amount); ev(d, cardKnown(d), 'card', [[account, a], ['2100', -a]], { text }); line('card', d, -a, text)
}
const cardOn = d => banks.card.statementBalance + bankLines.card.filter(l => l.date <= d).reduce((s, l) => s + l.amount, 0)
const settle = (date, was) => { ev(date, shown(date), 'card payment', [['2100', -was], ['1000', was]]); line('checking', date, was, 'TRI-STATE CARD PAYMENT 6630'); line('card', date, -was, 'PAYMENT THANK YOU') }
settle('2027-02-10', banks.card.statementBalance); settle('2027-03-10', cardOn('2027-02-22'))
for (const list of Object.values(bankLines)) list.sort((a, b) => a.date.localeCompare(b.date))

// ---- what a person can download from the bank for any days
export function bankFile(account, from, to) {
  const first = banks[account].statementBalance, all = bankLines[account], sum = list => list.reduce((s, l) => s + l.amount, 0)
  const opening = first + sum(all.filter(l => l.date < from)), lines = all.filter(l => l.date >= from && l.date <= to)
  return { opening, closing: opening + sum(lines), content: csv([['Date', 'Description', 'Amount'], ...lines.map(l => [us(l.date), l.text, money(l.amount)])]) }
}

// ---- the true figures on any day
export function balancesAt(date, known = '2099-01-01') {
  const b = new Map(old.balances)
  for (const e of events) if (e.date <= date && e.known <= known) for (const [a, v] of e.lines) b.set(a, (b.get(a) ?? 0) + v)
  return b
}
export function openAt(date, known = '2099-01-01') {
  return { invoices: invoices.filter(i => i.date <= date && (i.known ?? '') <= known).map(i => ({ ...i, open: i.total - i.settled.filter(s => s.date <= date && s.known <= known).reduce((s, x) => s + x.amount, 0) })).filter(i => i.open),
    bills: bills.filter(b => b.date <= date && b.known <= known && !(b.paid && b.paid <= date && b.knownPaid <= known)) }
}
for (const d of ['2027-02-28', '2027-03-31']) {
  const b = balancesAt(d), o = openAt(d), ar = o.invoices.reduce((s, i) => s + i.open, 0), ap = o.bills.reduce((s, x) => s + x.total, 0)
  // Money for the bills of the first open month sits a few days apart from their own date only for the skip.
  if (ar !== b.get('1200') || -ap !== b.get('2000') && !(d === '2027-02-28' && -ap + 38840 === b.get('2000'))) throw new Error(`${d}: open items ${ar} ${b.get('1200')} ${ap} ${b.get('2000')}`)
}
for (const [account, code] of [['checking', '1000'], ['savings', '1010'], ['card', '2100']]) {
  const bank = bankFile(account, '2027-01-01', '2027-03-31').closing, books = balancesAt('2027-03-31').get(code)
  if (bank !== books) throw new Error(`${account}: bank ${bank} books ${books}`)
}
let run = banks.checking.statementBalance; export const lowest = Math.min(...bankLines.checking.map(l => run += l.amount))
