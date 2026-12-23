// A signed bookkeeper moves an invented photographer out of a product Pantry
// has no report kit for. Its records are laid out as the spreadsheet lists the
// tool names. Nobody ever reconciled the old books, so the opening is what the
// bank and the card really showed, and the lists say what the owner confirmed.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const csv = rows => rows.map(r => r.join(',')).join('\n') + '\n'
const last = '2027-03-31'
const people = Array.from({ length: 60 }, (_, i) => [`Sitter ${i + 1}`, `sitter-${i + 1}@example.com`])
const files = {
  accounts: csv([['name', 'code', 'type', 'subtype'], ['Checking', '1000', 'asset', 'bank'], ['Cascade Card', '2100', 'liability', 'bank'], ['Accounts Receivable', '1200', 'asset', 'receivable'],
    ['Accounts Payable', '2000', 'liability', 'payable'], ['Owner Investment / Drawings', '3000', 'equity', 'other'], ['Retained Earnings', '3900', 'equity', 'retained'],
    ['Sales', '4000', 'income', 'other'], ['Rent', '6100', 'expense', 'other'], ['Card fees', '6200', 'expense', 'other']]),
  customers: csv([['name', 'email'], ...people, ['Brightside Dental', 'office@example.com']]),
  vendors: csv([['name', 'email'], ['Foldwell Albums', 'albums@example.com']]),
  openInvoices: csv([['number', 'party', 'date', 'due', 'open', 'original', 'account', 'taxDecision'], ['1117', 'Brightside Dental', '2027-01-25', '2027-02-24', '450.00', '900.00', 'Accounts Receivable', 'non-taxable'],
    ['1118', 'Sitter 9', '2027-03-04', '2027-03-11', '-50.00', '350.00', 'Accounts Receivable', 'non-taxable'],
    ['1119', 'Sitter 3', '2027-03-20', '2027-04-03', '480.00', '480.00', 'Accounts Receivable', 'non-taxable']]),
  unpaidBills: csv([['number', 'party', 'date', 'due', 'open', 'original', 'account', 'taxDecision'], ['FA-2291', 'Foldwell Albums', '2027-03-27', '2027-04-10', '310.00', '310.00', 'Accounts Payable', 'non-taxable']]),
  trialBalance: csv([['account', 'debit', 'credit'], ['Checking', '6683.95', ''], ['Cascade Card', '', '623.57'], ['Accounts Receivable', '880.00', ''], ['Accounts Payable', '', '310.00'], ['Owner Investment / Drawings', '', '6630.38'], ['Sales', '', '1260.00'], ['Rent', '1260.00', '']]),
}
const banks = [{ account: 'Checking', institution: 'River Bank', last4: '4821', statementBalance: '6683.95' }, { account: 'Cascade Card', institution: 'Cascade Bank', last4: '7730', statementBalance: '-623.57' }]
const move = { source: 'spreadsheet', cutoverDate: last, files, banks, stop: ['Brightside Dental'] }

export async function moveInOtherBooks(t) {
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry })
  await pair()
  await adopt(autonomousPolicy())
  let writes = 0
  const read = async (name, args = {}) => {
    const r = await mcp('tools/call', { name: 'pantry.' + name, arguments: args })
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const write = (name, args) => read(name, { ...args, idempotency_key: 'other-' + ++writes })
  const until = async (name, state, id) => { let r, calls = 0; do { r = await write(name, { id }); calls++ } while (r.next.startsWith('Call ')); assert.equal(r.state, state); return calls }
  await write('company.record', { legalName: 'Larkspur Lane Photography', entityType: 'sole-proprietorship', state: 'OR', currency: 'USD', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2027-04-01' })

  // What cannot be read is said, never dropped.
  const problem = async change => { const r = await read('move_in.preview', { ...move, ...change }); assert.equal(r.ready, false); return r.problem }
  assert.match(await problem({ cutoverDate: undefined }), /cutoverDate/)
  assert.match(await problem({ files: { ...files, generalLedger: 'x\n' } }), /do not take generalLedger/)
  assert.match(await problem({ stop: ['Nobody'] }), /not in the customer list/)
  const short = await read('move_in.preview', { ...move, files: { ...files, openInvoices: files.openInvoices.split('\n').slice(0, 2).join('\n') + '\n' } })
  assert.deepEqual([short.ready, short.checks.filter(c => !c.ok).map(c => c.key)], [false, ['ar']])

  const preview = await read('move_in.preview', move)
  assert.deepEqual([preview.ready, preview.refusedCount, preview.cutoverDate, preview.counts.customers.accepted, preview.counts.remindersOff.accepted], [true, 0, last, 61, 1], JSON.stringify(preview.checks))
  const left = preview.notImported.map(n => n.what + ' ' + n.why).join('\n')
  assert.match(left, /1099 totals .*Add the ones the old product shows from 1 January to 2027-03-31/)
  assert.match(left, /Recurring invoices .*turn them off there/)

  // Take it out again, then bring it in for good, in a handful of calls.
  const first = await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })
  await until('move_in.continue', 'completed', first.id)
  await until('move_in.undo', 'undone', first.id)
  assert.equal((await read('move_in.inspect')).status, 'none')
  const staged = await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })
  assert.ok(await until('move_in.continue', 'completed', staged.id) <= 3)
  const arrived = await read('move_in.inspect')
  assert.deepEqual([arrived.status, arrived.receivables.net, arrived.receivables.agrees, arrived.payables.net, arrived.payables.agrees, arrived.remindersOff], ['waiting-for-sign-off', 88000, true, 31000, true, ['Brightside Dental']])
  assert.deepEqual(arrived.banks.map(b => [b.last4, b.statementBalance, b.books, b.firstStatementStarts]).sort(), [['4821', 668395, 668395, '2027-04-01'], ['7730', -62357, -62357, '2027-04-01']])
  assert.match(arrived.leftOut.map(l => l.what).join('\n'), /Recurring invoices/)

  // Only a person opens the books.
  const [cut] = (await h.view('move-in')).cutovers
  await h.command('move-in.accept', { id: cut.id, revision: cut.revision })
  const { accounts } = await read('balances.inspect', { asOf: last })
  assert.equal(accounts.find(a => a.code === '1000').balance, 668395)

  // What the old books held is not a purchase. Nobody is asked for a receipt for it.
  assert.deepEqual((await h.view('close/2027-03')).receipts.missing, [])

  // The card is a card everywhere else: its own statement file goes in, and it is a debt, not cash.
  const card = arrived.banks.find(b => b.last4 === '7730')
  const ofx = '<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>USD<CCACCTFROM><ACCTID>00007730</CCACCTFROM><BANKTRANLIST><DTSTART>20270401<DTEND>20270430<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20270403<TRNAMT>-54.99<FITID>c1<NAME>PIXELDESK</STMTTRN></BANKTRANLIST><LEDGERBAL><BALAMT>-678.56<DTASOF>20270430</LEDGERBAL></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>'
  assert.equal((await h.command('statement.import', { bankAccountId: card.id, fileName: 'card.ofx', content: ofx })).added, 1)
  assert.equal(accounts.find(a => a.code === '2100').type, 'liability')

  // An old invoice is paid by card through the old product, which keeps its fee. One bank line, the whole invoice settled.
  const checking = arrived.banks.find(b => b.last4 === '4821'), old = await h.db.prepare("SELECT id FROM pt_invoices WHERE number = '1119'").first()
  const { id: statementId } = await write('statement.import', { bankAccountId: checking.id, fileName: 'april.csv', confirmLast4: '4821', start: '2027-04-01', end: '2027-04-07', opening: '6683.95', closing: '7149.79', content: 'Date,Description,Amount\n04/05/2027,WAVE PAYMENTS,465.84\n' })
  await write('receipt.record', { invoiceId: old.id, bankAccountId: checking.id, date: '2027-04-05', amount: '480.00', reference: 'Paid by card in the old product' })
  const seen = await read('statement.inspect', { id: statementId })
  const fee = accounts.find(a => a.code === '6200')
  await write('match.record', { bankLineIds: [seen.lines[0].id], journalLineIds: [seen.postings.find(p => p.amount === 48000).id], create: [{ type: 'fee', accountId: fee.id, amount: '14.16' }] })
  const april = (await read('balances.inspect', { asOf: '2027-04-07' })).accounts
  assert.deepEqual(['1000', '1200', '6200'].map(code => april.find(a => a.code === code)?.balance), [714979, 40000, 1416])

  // Next week's download starts on the first of the month again. Both weeks are reconciled, and the first stays proved.
  await write('reconciliation.complete', { statementId })
  const week2 = await write('statement.import', { bankAccountId: checking.id, fileName: 'april-2.csv', confirmLast4: '4821', start: '2027-04-01', end: '2027-04-14', opening: '6683.95', closing: '6216.22', content: 'Date,Description,Amount\n04/05/2027,WAVE PAYMENTS,465.84\n04/09/2027,FOLDWELL ALBUMS,-310.00\n04/12/2027,CASCADE CARD AUTOPAY,-623.57\n' })
  assert.equal(week2.added, 2)
  // Paying the card is no cost. The purchases on it were.
  const { notCosts } = await read('costs.inspect', { from: '2027-04-08', to: '2027-04-14' })
  assert.match(notCosts.find(l => l.amount === 62357).why, /Money moved to Cascade Card/)
  await write('journal.record', { date: '2027-04-12', memo: 'Cascade Card autopay', lines: [{ accountId: accounts.find(a => a.code === '2100').id, debit: '623.57' }, { accountId: accounts.find(a => a.code === '1000').id, credit: '623.57' }] })
  const bill = await h.db.prepare("SELECT id FROM pt_bills WHERE reference = 'FA-2291'").first()
  await write('bill.payment.record', { billId: bill.id, bankAccountId: checking.id, date: '2027-04-09', amount: '310.00', reference: 'FA-2291' })
  await write('match.record', { statementId: week2.id })
  const week2Lines = await read('statement.inspect', { id: week2.id })
  await write('match.record', { bankLineIds: [week2Lines.lines.find(l => l.amount_cents === -62357).id], journalLineIds: [week2Lines.postings.find(p => p.amount === -62357).id] })
  await write('reconciliation.complete', { statementId: week2.id })
  const proofs = (await h.db.prepare('SELECT r.closing_cents AS closing, COUNT(m.id) AS matches FROM pt_reconciliations r JOIN pt_matches m ON m.reconciliation_id = r.id GROUP BY r.id ORDER BY r.end_date').all()).results
  assert.deepEqual(proofs.map(p => [p.closing, p.matches]), [[714979, 1], [621622, 2]])

  // A cash profit cannot count money for what was moved in open, so it says how much that was.
  const inApril = basis => read('report.inspect', { report: 'profit-and-loss', line: 'net-income', from: '2027-04-01', to: '2027-04-30', basis })
  const { figure, movedInPayments } = await inApril('cash')
  assert.deepEqual([figure, movedInPayments.received, movedInPayments.paid], [-1416, 48000, 31000])
  assert.equal((await inApril('accrual')).movedInPayments, undefined)
  // The accountant reads the file, not the screen: the download and the package end with the same two amounts.
  for (const [path, unquoted] of [['/api/pantry/reports/profit-and-loss/export?from=2027-04-01&to=2027-04-30&basis=cash&format=csv', false], ['/api/pantry/package/2027-04/accountant-package.zip?basis=cash', true]]) {
    const { status, value } = await h.send(path, undefined, { cookie: h.owner })
    assert.equal(status, 200)
    const text = unquoted ? value : value.replaceAll('"', '')
    assert.match(text, /received on invoices from before the move,+480\.00/); assert.match(text, /paid on bills from before the move,+310\.00/)
  }

  // Money a customer paid too much is theirs, and goes against their next invoice.
  const [credit] = arrived.credits
  assert.deepEqual([credit.party, credit.number, credit.remaining], ['Sitter 9', '1118', 5000])
  const sitter = await write('contact.record', { kind: 'customer', name: 'Sitter 9' })
  const prints = await write('invoice.issue', { customerId: sitter.id, issueDate: '2027-04-19', dueDate: '2027-04-26', lines: [{ description: 'Prints', rate: '120.00', accountId: accounts.find(a => a.code === '4000').id, taxCode: 'exempt' }] })
  await write('credit.apply', { kind: 'customer', creditId: credit.creditId, targetId: prints.id, date: '2027-04-19', amount: '50.00' })
  assert.deepEqual(h.mail, [])
  await write('invoice.send', { invoiceId: prints.id })
  // The customer is asked for the same amount in the subject and in the message.
  assert.match(h.mail[0].subject, /\$70\.00 due Apr 26, 2027/)
  assert.match(h.mail[0].text, /for \$120\.00, due Apr 26, 2027\. \$70\.00 of it is left to pay\./)

  // And the way out again: the owner, and nobody else, takes the whole customer and supplier list along.
  const list = (await h.view('sales/contacts.csv')).trimEnd().split('\r\n')
  assert.deepEqual([list.length, list.filter(l => /^"?customer/.test(l)).length], [1 + 61 + 1, 61])
  assert.match(list.find(l => l.includes('Foldwell Albums')), /vendor.*albums@example\.com/)
  await h.view('sales/contacts.csv', await h.member('books@example.test', 'accountant'), 403)
}
