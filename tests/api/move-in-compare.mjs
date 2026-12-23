// Larkspur Bicycle Repair, invented: what would November have looked like had
// it already kept its books in Pantry? Its General Ledger is written in the
// layout QuickBooks Online exports, with the rows that make one awkward. The
// expected figures below were added up by hand from that ledger, not read back
// from Pantry.
//
// November bank lines, 17 of them (the voided one of 0.00 is not a line):
//   filed alone to the old account   Quickstop 60.00, 11.00 and 11.00; both sides of the 300.00 transfer
//   filed alone to another account   Threadwell 240.00, Quickstop snacks 24.00, deposit for invoice 1049 216.00
//   waiting                          rent, customer payment, two bill payments, split check, service fee, fuel refund, sale, sales tax
// Profit in the old books: income 500 + 200 + 216 + 300, less rent 1500, fuel 67, meals 24, parts 650, office 50, fee 18 = -1093.00
// In Pantry: 240.00 of the owner's own hosting becomes a cost, and 216.00 is no longer income twice = -1549.00
// Before anyone files the nine waiting lines: 700 invoiced, less bills 550, fuel 106, software 240 = -196.00
import assert from 'node:assert/strict'
import { door } from './move-in-guards.mjs'

const ledger = `Larkspur Bicycle Repair LLC
General Ledger
"October 1 - November 30, 2026"

,Date,Transaction Type,Num,Name,Memo/Description,Split,Amount,Balance
Checking
,Beginning Balance,,,,,,,"10,000.00"
,10/02/2026,Expense,,Hollow Street Properties,HOLLOW ST PROP ACH,Rent,"-1,500.00","8,500.00"
,10/20/2026,Deposit,,,Counter sales,Repair Income,900.00,"9,400.00"
,11/02/2026,Expense,,Hollow Street Properties,HOLLOW ST PROP ACH,Rent,"-1,500.00","7,900.00"
,11/03/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114,Vehicle:Fuel,-60.00,"7,840.00"
,11/05/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114 SNACKS,Meals,-24.00,"7,816.00"
,11/06/2026,Expense,,Threadwell Hosting,THREADWELL.EXAMPLE,Dana Reyes Draw,-240.00,"7,576.00"
,11/10/2026,Payment,1031,Marlowe Cycling Club,,Accounts Receivable (A/R),500.00,"8,076.00"
,11/13/2026,Transfer,,,ONLINE TRANSFER TO SAVINGS 8830,Savings,-300.00,"7,776.00"
,11/16/2026,Check,1189,Harbor Supply Co,"Tubes, and paper",-Split-,-150.00,"7,626.00"
,11/17/2026,Deposit,,,DEPOSIT INV 1049,Repair Income,216.00,"7,842.00"
,11/18/2026,Expense,,,MONTHLY SERVICE FEE,Bank Charges,-18.00,"7,824.00"
,11/19/2026,Expense,,Hollow Street Properties,Voided - entered twice,Rent,0.00,"7,824.00"
,11/20/2026,Bill Payment (Check),1188,Gearhouse Parts,,Accounts Payable (A/P),-420.00,"7,404.00"
,11/20/2026,Deposit,,Quickstop Fuel,QUICKSTOP FUEL REFUND,Vehicle:Fuel,15.00,"7,419.00"
,11/23/2026,Sales Receipt,S-77,Bram O'Dell,"Tune-up, thanks Bram!",-Split-,324.00,"7,743.00"
,11/24/2026,Bill Payment (Check),1190,Quickstop Fuel,QUICKSTOP FUEL STATEMENT,Accounts Payable (A/P),-300.00,"7,443.00"
,11/25/2026,Sales Tax Payment,,State Revenue,STATE TAX PMT,Sales Tax Payable,-95.00,"7,348.00"
,11/27/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114,Vehicle:Fuel,-11.00,"7,337.00"
,11/27/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114,Vehicle:Fuel,-11.00,"7,326.00"
Total for Checking,,,,,,,"-$2,674.00",
Savings
,Beginning Balance,,,,,,,"2,000.00"
,11/13/2026,Transfer,,,ONLINE TRANSFER TO SAVINGS 8830,Checking,300.00,"2,300.00"
Total for Savings,,,,,,,$300.00,
Accounts Receivable (A/R)
,Beginning Balance,,,,,,,500.00
,11/01/2026,Invoice,1049,Tallow Street School,,-Split-,216.00,716.00
,11/09/2026,Invoice,1051,Café Ondine,,-Split-,540.00,"1,256.00"
,11/10/2026,Payment,1031,Marlowe Cycling Club,,Checking,-500.00,756.00
Total for Accounts Receivable (A/R),,,,,,,$256.00,
Accounts Payable (A/P)
,Beginning Balance,,,,,,,300.00
,11/12/2026,Bill,G-771,Gearhouse Parts,,Parts,420.00,720.00
,11/20/2026,Bill Payment (Check),1188,Gearhouse Parts,,Checking,-420.00,300.00
,11/24/2026,Bill Payment (Check),1190,Quickstop Fuel,QUICKSTOP FUEL STATEMENT,Checking,-300.00,0.00
,11/26/2026,Bill,G-790,Gearhouse Parts,,Parts,130.00,130.00
Total for Accounts Payable (A/P),,,,,,,-$170.00,
Sales Tax Payable
,Beginning Balance,,,,,,,95.00
,11/01/2026,Invoice,1049,Tallow Street School,,-Split-,16.00,111.00
,11/09/2026,Invoice,1051,Café Ondine,,-Split-,40.00,151.00
,11/23/2026,Sales Receipt,S-77,Bram O'Dell,Sales tax,-Split-,24.00,175.00
,11/25/2026,Sales Tax Payment,,State Revenue,STATE TAX PMT,Checking,-95.00,80.00
Total for Sales Tax Payable,,,,,,,-$15.00,
Dana Reyes Draw
,11/06/2026,Expense,,Threadwell Hosting,THREADWELL.EXAMPLE,Checking,-240.00,-240.00
Total for Dana Reyes Draw,,,,,,,-$240.00,
Repair Income
,10/20/2026,Deposit,,,Counter sales,Checking,900.00,900.00
,11/01/2026,Invoice,1049,Tallow Street School,,-Split-,200.00,"1,100.00"
,11/09/2026,Invoice,1051,Café Ondine,,-Split-,500.00,"1,600.00"
,11/17/2026,Deposit,,,DEPOSIT INV 1049,Checking,216.00,"1,816.00"
,11/23/2026,Sales Receipt,S-77,Bram O'Dell,"Tune-up, thanks Bram!",-Split-,300.00,"2,116.00"
Total for Repair Income,,,,,,,"$2,116.00",
Parts
,11/12/2026,Bill,G-771,Gearhouse Parts,,Accounts Payable (A/P),420.00,420.00
,11/16/2026,Check,1189,Harbor Supply Co,Tubes,-Split-,100.00,520.00
,11/26/2026,Bill,G-790,Gearhouse Parts,,Accounts Payable (A/P),130.00,650.00
Total for Parts,,,,,,,$650.00,
Rent
,10/02/2026,Expense,,Hollow Street Properties,HOLLOW ST PROP ACH,Checking,"1,500.00","1,500.00"
,11/02/2026,Expense,,Hollow Street Properties,HOLLOW ST PROP ACH,Checking,"1,500.00","3,000.00"
,11/19/2026,Expense,,Hollow Street Properties,Voided - entered twice,Checking,0.00,"3,000.00"
Total for Rent,,,,,,,"$3,000.00",
Bank Charges
,11/18/2026,Expense,,,MONTHLY SERVICE FEE,Checking,18.00,18.00
Total for Bank Charges,,,,,,,$18.00,
Vehicle
Fuel
,11/03/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114,Checking,60.00,60.00
,11/20/2026,Deposit,,Quickstop Fuel,QUICKSTOP FUEL REFUND,Checking,-15.00,45.00
,11/27/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114,Checking,11.00,56.00
,11/27/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114,Checking,11.00,67.00
Total for Fuel,,,,,,,$67.00,
Total for Vehicle with sub-accounts,,,,,,,$67.00,
Meals
,11/05/2026,Expense,,Quickstop Fuel,QUICKSTOP FUEL 114 SNACKS,Checking,24.00,24.00
Total for Meals,,,,,,,$24.00,
Office Supplies
,11/16/2026,Check,1189,Harbor Supply Co,Paper,-Split-,50.00,50.00
Total for Office Supplies,,,,,,,$50.00,

"Tuesday, December 1, 2026 08:41 AM GMT-05:00 - Accrual Basis"
`
const head = (report, asOf = '') => `Larkspur Bicycle Repair LLC\n${report}\n${asOf}\n\n`, end = '"As of November 30, 2026"'
export const larkspur = {
  source: 'quickbooks-online', stop: [],
  banks: [{ account: 'Checking', institution: 'Harbor Savings', last4: '2207', statementBalance: '7326.00' }, { account: 'Savings', institution: 'Harbor Savings', last4: '8830', statementBalance: '2300.00' }],
  files: {
    accounts: head('Account List') + `Full name,Type,Detail type,Description
Checking,Bank,Checking,
Savings,Bank,Savings,
Accounts Receivable (A/R),Accounts receivable (A/R),Accounts Receivable (A/R),
Accounts Payable (A/P),Accounts payable (A/P),Accounts Payable (A/P),
Sales Tax Payable,Other Current Liabilities,Sales Tax Payable,
Dana Reyes Draw,Equity,Owner's Equity,
Retained Earnings,Equity,Retained Earnings,
Repair Income,Income,Service/Fee Income,
Parts,Cost of Goods Sold,Supplies & Materials - COGS,
Rent,Expenses,Rent or Lease of Buildings,
Bank Charges,Expenses,Bank Charges,
Vehicle,Expenses,Auto,
Vehicle:Fuel,Expenses,Auto,
Meals,Expenses,Entertainment Meals,
Office Supplies,Expenses,Office/General Administrative Expenses,
Software,Expenses,Office/General Administrative Expenses,
`,
    customers: head('Customer Contact List') + `Customer full name,Phone numbers,Email\nMarlowe Cycling Club,,club@example.test\nTallow Street School,,office@example.test\nCafé Ondine,,ondine@example.test\nBram O'Dell,,bram@example.test\n`,
    vendors: head('Vendor Contact List') + `Vendor,Phone numbers,Email\nHollow Street Properties,,\nQuickstop Fuel,,\nThreadwell Hosting,,\nGearhouse Parts,,\nHarbor Supply Co,,\nState Revenue,,\n`,
    trialBalance: head('Trial Balance', end) + `,Debit,Credit
Checking,"7,326.00",
Savings,"2,300.00",
Accounts Receivable (A/R),756.00,
Accounts Payable (A/P),,130.00
Sales Tax Payable,,80.00
Dana Reyes Draw,240.00,
Retained Earnings,,"12,105.00"
Repair Income,,"2,116.00"
Parts,650.00,
Rent,"3,000.00",
Bank Charges,18.00,
Vehicle:Fuel,67.00,
Meals,24.00,
Office Supplies,50.00,
TOTAL,"$14,431.00","$14,431.00"
`,
    openInvoices: head('Open Invoices', end) + `,Date,Transaction type,Num,Terms,Due date,Amount,Open balance
Café Ondine
,11/09/2026,Invoice,1051,Net 30,12/09/2026,540.00,540.00
Total for Café Ondine,,,,,,$540.00,$540.00
Tallow Street School
,11/01/2026,Invoice,1049,Net 30,12/01/2026,216.00,216.00
Total for Tallow Street School,,,,,,$216.00,$216.00
TOTAL,,,,,,$756.00,$756.00
`,
    unpaidBills: head('Unpaid Bills', end) + `,Date,Transaction type,Num,Due date,Past due,Amount,Open balance
Gearhouse Parts
,11/26/2026,Bill,G-790,12/26/2026,0,130.00,130.00
Total for Gearhouse Parts,,,,,$130.00,$130.00
TOTAL,,,,,$130.00,$130.00
`,
    generalLedger: ledger,
  },
}

const table = [
  ['Profit', '-$1,093.00', '-$1,549.00 once a person files the waiting lines, -$196.00 until then', null],
  ['Bank balances', '$9,626.00', '$9,626.00', 'same'],
  ['What customers owe', '$756.00', '$540.00', 'new'],
  ['What is owed to suppliers', '$130.00', '$130.00', 'same'],
  ['Tax for the period', '$80.00 charged on sales, $80.00 owed at the end', '$80.00 owed at the end', null],
  ['Bank lines filed without a person', null, '8 of 17', null],
  ['Bank lines that wait for a person', null, '9 of 17', null],
]
export const secrets = /Hollow|Quickstop|Threadwell|Marlowe|Tallow|Ondine|Bram|Gearhouse|Harbor|Dana|Reyes|thanks|SNACKS|\.EXAMPLE|\b10(31|49|51)\b/i
const rows = answer => answer.measures.map(m => [m.label, m.old, m.new, m.better])
const case_ = (answer, day, amount) => { const e = answer.examples.find(x => x.at === day && x.title.includes(amount)); assert.ok(e, `${day} ${amount} in ${JSON.stringify(answer.examples)}`); return e }

/** Every row the installation keeps, so a read that wrote anything at all would show. */
export async function everything(db) {
  const tables = (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results.map(r => r.name)
  const kept = {}
  for (const name of tables) kept[name] = JSON.stringify((await db.prepare(`SELECT * FROM "${name}"`).all()).results)
  return kept
}
export const altered = (a, b) => Object.keys(b).filter(name => a[name] !== b[name])

export async function moveInCompare(t) {
  const { h, read, write, refused, untilDone } = await door(t)

  // Nothing here yet is an answer: unknown, with what would make it known.
  const none = await read('move_in.compare')
  assert.deepEqual([none.cases, none.measures, none.examples], [0, [], []])
  assert.match(none.headline, /^Nothing can be compared yet, because Pantry holds none of the old books\.$/)
  assert.match(none.not_compared[0], /unknown until the old records are here.*General Ledger/)

  const preview = await read('move_in.preview', larkspur)
  assert.equal(preview.ready, true, JSON.stringify([preview.problem, preview.checks, preview.refused]))
  await untilDone('move_in.continue', 'completed', (await write('move_in.stage', { ...larkspur, fingerprint: preview.fingerprint })).id)
  // No rule is on yet: only the paired transfer and the deposit naming its invoice are filed.
  const bare = await read('move_in.compare')
  assert.equal(bare.headline, 'In November 2026 Pantry would have filed 3 of 17 bank lines without a person (2 to the account the old books have, 1 to a different one) and left 14 for a person to file, because no bank rule is on yet; with those filed as the old books have them, profit would have read -$1,309.00 instead of -$1,093.00.')

  const account = async name => (await h.db.prepare('SELECT id FROM pt_accounts WHERE name = ?').bind(name).first()).id
  const rule = async (name, descriptionContains, to, mode) => h.command('bank-rule.save', { name, descriptionContains, direction: 'out', accountId: await account(to), mode })
  for (const r of [['Fuel', 'QUICKSTOP FUEL', 'Vehicle:Fuel', 'automatic'], ['Hosting', 'THREADWELL', 'Software', 'automatic'], ['Fee', 'SERVICE FEE', 'Bank Charges', 'suggest']]) await rule(...r)

  const before = await everything(h.db)
  const answer = await read('move_in.compare', { from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual([answer.schema, answer.basis, answer.period, answer.cases], ['rer-switch-preview/1', 'replay', { from: '2026-11-01', to: '2026-11-30' }, 17])
  assert.deepEqual(rows(answer), table)
  assert.equal(answer.headline, 'In November 2026 Pantry would have filed 8 of 17 bank lines without a person (5 to the account the old books have, 3 to a different one) and left 9 for a person to file; with those filed as the old books have them, profit would have read -$1,549.00 instead of -$1,093.00.')
  assert.ok(answer.measures.length <= 8 && answer.examples.length <= 12 && answer.not_compared.length <= 6)

  // The worst come first, each with its cause and without a name, an address or anyone's words.
  assert.deepEqual(answer.examples.slice(0, 4).map(e => [e.at, e.old, e.new, e.better]), [
    ['2026-11-06', 'equity account 3000', 'Filed to Software', 'old'],
    ['2026-11-17', 'Repair Income', 'Filed to Accounts Receivable (A/R)', 'new'],
    ['2026-11-05', 'Meals', 'Filed to Fuel', 'old'],
    ['2026-11-24', 'Accounts Payable (A/P)', 'Waits for a person', null]])
  assert.match(answer.examples[3].note, /If the payment is not recorded in Pantry before the bank line arrives, an automatic rule files it to Fuel instead/)
  assert.deepEqual([case_(answer, '2026-11-16', '$150.00').old, case_(answer, '2026-11-13', 'Money out of $300.00').better], ['Parts $100.00, Office Supplies $50.00', 'same'])
  assert.doesNotMatch(JSON.stringify(answer), secrets)
  assert.match(answer.not_compared.join(' '), /closed month stays as it was/)
  assert.match(answer.not_compared.join(' '), /1 bank entry of zero, usually voided, is left out/)

  // The owner's page has every line, in the old books' words, and says the same.
  const page = await h.view('move-in/compare?from=2026-11-01&to=2026-11-30')
  assert.deepEqual([page.rows.length, rows(page.answer)], [17, table])
  assert.ok(page.rows.some(r => /Threadwell Hosting/.test(r.what)))

  // October alone, before the money of November; a month of nothing; days the files do not hold.
  const october = await read('move_in.compare', { from: '2026-10-01', to: '2026-10-31' })
  assert.deepEqual(rows(october).slice(0, 5), [['Profit', '-$600.00', '-$600.00 once a person files the waiting lines, $0.00 until then', null], ['Bank balances', '$11,400.00', '$11,400.00', null], ['What customers owe', '$500.00', '$500.00', null], ['What is owed to suppliers', '$300.00', '$300.00', null], ['Tax for the period', '$0.00 charged on sales, $95.00 owed at the end', '$95.00 owed at the end', null]])
  const empty = await read('move_in.compare', { from: '2026-10-05', to: '2026-10-11' })
  assert.deepEqual([empty.cases, empty.examples, rows(empty)[0], rows(empty)[5]], [0, [], ['Profit', '$0.00', '$0.00', null], ['Bank lines filed without a person', null, '0 of 0', null]])
  assert.match(empty.headline, /^From Oct 5, 2026 to Oct 11, 2026 the old books hold no bank lines/)
  for (const [from, to, why] of [['2026-09-01', '2026-09-30', /starts on Oct 2, 2026/], ['2026-12-01', '2026-12-31', /end on Nov 30, 2026/]]) {
    const outside = await read('move_in.compare', { from, to })
    assert.deepEqual([outside.cases, outside.measures], [0, []])
    assert.match(outside.headline, why)
  }
  assert.equal((await refused('move_in.compare', { from: '2026-11-30', to: '2026-11-01' })).code, 'invalid_record')
  // Reading writes nothing but the door's own log of who read.
  assert.deepEqual(altered(before, await everything(h.db)).filter(name => !name.startsWith('agent_door_')), [])
}
