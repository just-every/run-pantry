// Brackett & Lowe Shopfitters LLC, invented. Who and what there is: the chart, the customers, the suppliers.
export const NAME = 'Brackett & Lowe Shopfitters LLC'
export const cents = n => Math.round(n * 100)
export const money = c => (c < 0 ? '-' : '') + (Math.abs(c) / 100).toFixed(2)
export const comma = c => (c < 0 ? '-' : '') + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })
export const day = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10)
export const us = d => `${d.slice(5, 7)}/${d.slice(8)}/${d.slice(0, 4)}`
const cell = v => /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v)
export const csv = rows => rows.map(r => r.map(cell).join(',')).join('\n') + '\n'
export const RATE = { PA: 0.06, NJ: 0.06625 }
export const TAX = { PA: '2200', NJ: '2210' }

export const ACCOUNTS = [
  ['1000', 'Operating Checking', 'Bank', 'Checking'], ['1010', 'Reserve Savings', 'Bank', 'Savings'],
  ['1200', 'Accounts Receivable (A/R)', 'Accounts receivable (A/R)', 'Accounts Receivable (A/R)'],
  ['1300', 'Prepaid Insurance', 'Other Current Assets', 'Prepaid Expenses'],
  ['1350', 'Deposit on Camden Yard (deleted)', 'Other Assets', 'Security Deposits', 'inactive'],
  ['1500', 'Machinery & Tools', 'Fixed Assets', 'Machinery & Equipment'], ['1510', 'Vans', 'Fixed Assets', 'Vehicles'],
  ['1590', 'Accumulated Depreciation', 'Fixed Assets', 'Accumulated Depreciation'],
  ['2000', 'Accounts Payable (A/P)', 'Accounts payable (A/P)', 'Accounts Payable (A/P)'],
  ['2100', 'Company Card', 'Credit Card', 'Credit Card'],
  ['2200', 'Pennsylvania Department of Revenue Payable', 'Other Current Liabilities', 'Sales Tax Payable'],
  ['2210', 'New Jersey Division of Taxation Payable', 'Other Current Liabilities', 'Sales Tax Payable'],
  ['2300', 'Payroll Liabilities', 'Other Current Liabilities', 'Payroll Clearing'],
  ['2500', 'Van Loan', 'Long Term Liabilities', 'Notes Payable'],
  ['3000', "Members' Equity", 'Equity', "Partner's Equity"], ['3100', "Members' Draw", 'Equity', 'Partner Distributions'], ['3900', 'Retained Earnings', 'Equity', 'Retained Earnings'],
  ['4000', 'Fitting & Installation', 'Income', 'Service/Fee Income'], ['4100', 'Fixtures & Joinery Sales', 'Income', 'Sales of Product Income'],
  ['5000', 'Timber & Board', 'Cost of Goods Sold', 'Supplies & Materials - COGS'], ['5100', 'Subcontractors', 'Cost of Goods Sold', 'Cost of labor - COS'],
  ['5200', 'Hardware & Fixings', 'Cost of Goods Sold', 'Supplies & Materials - COGS'],
  ['6000', 'Payroll Expenses', 'Expenses', 'Payroll Expenses'], ['6100', 'Workshop Rent', 'Expenses', 'Rent or Lease of Buildings'],
  ['6200', 'Van Fuel', 'Expenses', 'Auto'], ['6300', 'Utilities', 'Expenses', 'Utilities'], ['6310', 'Utilities:Telephone & Internet', 'Expenses', 'Utilities'],
  ['6400', 'Bank Charges', 'Expenses', 'Bank Charges'], ['6450', 'QuickBooks Payments Fees', 'Expenses', 'Bank Charges'], ['6500', 'Software', 'Expenses', 'Office/General Administrative Expenses'],
  ['6600', 'Insurance', 'Expenses', 'Insurance'], ['6700', 'Repairs & Waste', 'Expenses', 'Repair & Maintenance'],
  ['6800', 'Loan Interest', 'Expenses', 'Interest Paid'], ['6900', 'Bad Debts', 'Expenses', 'Bad Debts'], ['8000', 'Interest Earned', 'Other Income', 'Interest Earned'],
]
export const NORMAL = Object.fromEntries(ACCOUNTS.map(a => [a[0], a[1]]))

// Renamed by Ray on the morning of 2 February, after the first exports.
export const RENAMED = { from: 'Halloran Retail Group:Store 14', to: 'Halloran Retail Group:King of Prussia Flagship' }
const named = [
  ['Halloran Retail Group', 'PA'], ['Halloran Retail Group:Store 3 Cherry Hill', 'NJ'], ['Halloran Retail Group:Store 9 Marlton', 'NJ'], [RENAMED.to, 'PA'], ['Halloran Retail Group:Store 21 Ardmore', 'PA'],
  ['Ridge Avenue Partners', 'PA'], ['Ridge Avenue Partners:Unit 4', 'PA'], ['Ridge Avenue Partners:Unit 7', 'PA'], ['Oak Lane Properties', 'PA'], ['Oak Lane Properties:Unit 4', 'PA'],
  ['Delmar Glass Co', 'NJ'], ['Marlow Street Bakery', 'PA'], ['Harbor & Vine', 'NJ'], ['Quill & Fern Books', 'PA'], ['Fishtown Ceramics', 'PA'], ['St. Monica’s Thrift', 'PA'], ['Lantern Coffee House', 'PA'],
  ['Juniper Yoga', 'PA'], ['Penrose Pharmacy', 'PA'], ['Cooper River Dental', 'NJ'], ['Ardmore Arcade', 'PA'], ['Wissahickon Cycles', 'PA'], ['Peña’s Tacos, Inc.', 'NJ'],
]
const A = ['Copper', 'Linden', 'Heron', 'Saffron', 'Indigo', 'Willow', 'Cobalt', 'Maple', 'Ember', 'Violet', 'Fern', 'Slate'], B = ['Outfitters', 'Gallery', 'Salon', 'Bakery', 'Optical', 'Toys', 'Records', 'Barbers', 'Florist', 'Deli', 'Hardware', 'Shoes']
export const customers = named.map(([name, state]) => ({ name, state }))
for (const b of B) for (const a of A) if (customers.length < 160) customers.push({ name: `${a} ${b}`, state: customers.length % 3 ? 'PA' : 'NJ' })
const slug = s => s.normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()
const TOWN = { PA: ['Philadelphia, PA 19125', 'Ardmore, PA 19003', 'King of Prussia, PA 19406'], NJ: ['Cherry Hill, NJ 08002', 'Marlton, NJ 08053', 'Collingswood, NJ 08108'] }
customers.forEach((c, i) => { c.email = `accounts@${slug(c.name.replace(':', ' '))}.example.com`; c.phone = `(215) 555-${String(100 + i).padStart(4, '0')}`; c.address = `${20 + i} Market St, ${TOWN[c.state][i % 3]}` })
// In no file. Only the owner knows, and says it when asked.
export const NO_REMINDERS = ['Fishtown Ceramics', 'St. Monica’s Thrift', 'Halloran Retail Group:Store 9 Marlton']

export const SUPPLIERS = [ // name, account it is booked to
  ['Keystone Timber', '5000'], ['Delmar Glass Co.', '5200'], ['Kensington Yard Holdings', '6100'], ['Ortega Electric', '5100'], ['Tull Plastering', '5100'], ['Brandywine Hardware', '5200'],
  ['Schuylkill Power', '6300'], ['Liberty Telecom', '6310'], ['Commonwealth Mutual', '6600'], ['Delaware Valley Waste', '6700'], ['Penn Van Repairs', '6700'], ['Atlantic Laminates', '5000'], ['Keystone Scaffold', '5100'], ['Loom & Ledger CPA', '6500'],
]
const C = ['Ajax', 'Bristol', 'Crown', 'Dorset', 'Eagle', 'Falcon', 'Garnet', 'Hudson', 'Iron Hill', 'Juno', 'Keel', 'Lark'], D = ['Joinery', 'Paints', 'Steel', 'Flooring']
export const suppliers = SUPPLIERS.map(([name, account]) => ({ name, account }))
for (const d of D) for (const c of C) if (suppliers.length < 60) suppliers.push({ name: `${c} ${d}`, account: d === 'Steel' ? '5200' : '5000' })
suppliers.forEach((s, i) => { s.email = `billing@${slug(s.name)}.example.com`; s.address = `${300 + i} Delaware Ave, Philadelphia, PA 19125` })
suppliers[1].email = 'billing@delmar-glass-supply.example.com'
export const supplierAccount = name => suppliers.find(s => s.name === name).account
export const stateOf = name => customers.find(c => c.name === name).state

/** An invoice by its parts: fixtures carry the state's tax, fitting does not. */
export function sale(party, fixtures, fitting) {
  const state = stateOf(party), f = cents(fixtures), l = cents(fitting), tax = Math.round(f * RATE[state])
  return { party, state, fixtures: f, fitting: l, tax, total: f + l + tax, lines: [['1200', f + l + tax], ...(f ? [['4100', -f]] : []), ...(l ? [['4000', -l]] : []), ...(tax ? [[TAX[state], -tax]] : [])] }
}
