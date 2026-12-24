import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'

const code = r => (r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error'])?.code
const from = '2026-11-01', to = '2026-11-30', period = '2026-11'
const company = { legalName: 'Juniper Lane LLC', entityType: 'single-member-llc', state: 'NY', currency: 'USD', fiscalYearStart: 1, taxMethod: 'undeclared', booksStart: '2026-10-31' }

// A new installation reaches a locked month through the signed door alone.
export async function firstMonth(t) {
  const { h, pair, adopt, mcp, company: business } = await businessInstallation(t, { entry: t.entry })
  await pair()
  await adopt(autonomousPolicy())
  let key = 0
  const call = (name, args, token) => mcp('tools/call', { name: 'pantry.' + name, arguments: args }, token)
  const run = async (name, args) => {
    const r = await call(name, args)
    assert.equal(code(r), undefined, name)
    return r.value.result.structuredContent
  }
  const write = (name, args) => run(name, { ...args, idempotency_key: 'first-' + ++key })
  const refuse = async (name, args, expected, next, token) => {
    const r = await call(name, { ...args, idempotency_key: 'first-' + ++key }, token)
    assert.equal(code(r), expected, name)
    if (next) assert.match(r.value.result._meta['com.runeditrun/error'].next, next)
  }

  await refuse('chart.start', {}, 'books_conflict', /company\.record/)
  await write('company.record', company)
  await write('company.record', company)
  await refuse('company.record', { ...company, legalName: 'Another LLC' }, 'books_conflict', /owner/)
  await write('chart.start', {})
  assert.equal((await write('chart.start', {})).existing, true)
  const acct = Object.fromEntries((await run('books.inspect', {})).accounts.map(a => [a.code, a.id]))
  const bank = (await write('bank_account.record', { name: 'Checking', institution: 'Test Bank', accountId: acct['1000'],
    numberLast4: '4321', openingDate: '2026-10-31', openingBalance: '12000' })).id
  const opening = credit => ({ date: '2026-10-31', memo: 'Opening balances', lines: [
    { accountId: acct['1000'], debit: '12000' }, { accountId: acct['1500'], debit: '3000' }, { accountId: acct['3000'], credit }] })
  await refuse('journal.record', opening('15000.10'), 'invalid_record', /debits must equal/)
  await write('journal.record', opening('15000'))

  const customer = (await write('contact.record', { kind: 'customer', name: 'Alder Studio' })).id
  assert.deepEqual(await write('contact.record', { kind: 'customer', name: 'Alder Studio' }), { id: customer, existing: true })
  // An invoice names where its customer is. A missing address is filled in once, and a saved one is never overwritten.
  const address = '14 Alder Yard\nBristol BS1 0AA'
  assert.deepEqual(await write('contact.record', { kind: 'customer', name: 'Alder Studio', address }), { id: customer, existing: true, addressSaved: true })
  const { next: tellOwner, ...kept } = await write('contact.record', { kind: 'customer', name: 'Alder Studio', address: 'Elsewhere', email: 'new@example.test' })
  assert.deepEqual(kept, { id: customer, existing: true, addressSaved: false, notSaved: ['email', 'address'] })
  assert.match(tellOwner, /ask the owner to change them/)
  assert.equal((await h.db.prepare('SELECT billing_address FROM pt_contacts WHERE id = ?').bind(customer).first()).billing_address, address)
  const vendor = (await write('contact.record', { kind: 'vendor', name: 'Main Street' })).id
  assert.deepEqual(await write('contact.record', { kind: 'vendor', name: 'MAIN STREET' }), { id: vendor, existing: true })
  const lines = rate => [{ description: 'Design', rate, accountId: acct['4000'], taxCode: 'exempt' }]
  await refuse('invoice.issue', { customerId: customer, issueDate: '2026-11-02', lines: [{ ...lines('1')[0], taxCode: 'NY' }] }, 'invalid_record', /tax code/)
  const sale = await write('invoice.issue', { customerId: customer, issueDate: '2026-11-02', lines: lines('4000') })
  assert.equal(sale.total, 400000)
  // A processor's fee is told when the smaller bank line is matched, not with the receipt.
  await refuse('receipt.record', { invoiceId: sale.id, bankAccountId: bank, date: '2026-11-10', amount: '3883.70', fee: { amount: '116.30', accountId: acct['6100'] }, reference: 'Card payout' }, 'books_conflict', /full sum.*pantry\.match\.record.*fee under create/)
  await write('receipt.record', { invoiceId: sale.id, bankAccountId: bank, date: '2026-11-10', amount: '4000', reference: 'Card payout' })
  await refuse('credit.issue', { invoiceId: sale.id, date: '2026-11-15', lines: lines('4000.01'), reason: 'Too much' }, 'books_conflict', /more than its invoice/)
  await refuse('credit.issue', { invoiceId: sale.id, date: '2026-11-15', lines: lines('500').map(l => ({ ...l, accountId: acct['6100'] })), reason: 'Closed for good' }, 'person_writes_off', /Prepare a write-off/)
  const credit = await write('credit.issue', { invoiceId: sale.id, date: '2026-11-15', lines: lines('500'), reason: 'Dropped page' })
  // The credit's own paper asks for nothing and names the invoice.
  const paper = JSON.parse(await h.db.prepare('SELECT document FROM pt_invoice_documents WHERE invoice_id = ?').bind(credit.id).first('document'))
  assert.deepEqual(paper.totals.at(-1), ['Amount credited', '$500.00'])
  assert.deepEqual(paper.facts.filter(([label]) => ['For invoice', 'Due', 'Terms', 'Remit to'].includes(label)), [['For invoice', sale.number]])
  await write('refund.record', { creditId: credit.id, bankAccountId: bank, date: '2026-11-16', amount: '500', reason: 'Dropped page' })
  // Money in and money given back stand beside each other, each on its own day.
  const came = async (receivedFrom, asOf) => (({ receivedTotal, givenBackTotal, received, givenBack }) => [receivedTotal, givenBackTotal, received.length, givenBack.map(r => [r.kind, r.date, r.customer])])((await run('receivables.aging', { asOf, receivedFrom })).moneyReceived)
  assert.deepEqual(await came('2026-11-10', '2026-11-16'), [400000, 50000, 1, [['refund', '2026-11-16', 'Alder Studio']]])
  assert.deepEqual(await came('2026-11-11', '2026-11-15'), [0, 0, 0, []])
  await refuse('receivables.aging', { asOf: '2026-11-10', receivedFrom: '2026-11-11' }, 'invalid_record')
  const bill = (reference, amount) => ({ supplier: vendor, reference, billDate: '2026-11-01', lines: [{ description: 'Rent', amount, accountId: acct['6100'] }] })
  const pay = (billId, amount) => ({ billId, bankAccountId: bank, date: '2026-11-03', amount, reference: 'ACH' })
  const wrong = await write('bill.record', bill('RENT-11', '8100')), mistaken = await write('bill.payment.record', pay(wrong.id, '1800'))
  const undo = (kind, id) => ({ kind, id, date: '2026-11-03', reason: 'Digits swapped' })
  await refuse('payable.reverse', undo('bill', wrong.id), 'books_conflict', /payments first/)
  const reversal = await write('payable.reverse', undo('payment', mistaken.id))
  await refuse('payable.reverse', undo('payment', mistaken.id), 'already_recorded', new RegExp('pantry://journal/' + reversal.id))
  await write('payable.reverse', undo('bill', wrong.id))
  await refuse('bill.record', bill('RENT-11', '1800'), 'bill_exists', /reversed.*suffix/)
  const rent = await write('bill.record', bill('RENT-11-2', '1800'))
  await refuse('bill.payment.record', pay(rent.id, '1800.01'), 'books_conflict', /more than the item has open/)
  const paid = await write('bill.payment.record', pay(rent.id, '1800'))
  await refuse('bill.payment.record', { ...pay(rent.id, '1800'), reference: 'ach' }, 'already_recorded', new RegExp('pantry://payment/' + paid.id))
  await refuse('bill.record', { ...bill('rent-11-2', '1800'), supplier: 'main street' }, 'bill_exists', new RegExp(rent.id))
  const small = await write('bill.record', bill('SUPPLY-1', '20'))
  // The owner's bill rule still reserves larger bills for the owner.
  await h.command('capture-approval-rule.save', { minimum: '5000' })
  const large = await write('bill.record', { ...bill('LARGE-1', '5000'), billDate: '2026-12-01' })
  assert.deepEqual([large.status, large.evidence], ['awaiting-owner', 'missing'])
  await refuse('bill.payment.record', { ...pay(large.id, '5000'), date: '2026-12-02' }, 'books_conflict')

  const { id } = await write('statement.import', { bankAccountId: bank, fileName: 'nov.csv', confirmLast4: '4321', start: from, end: to,
    opening: '12000', closing: '13612.20', content: 'Date,Description,Amount\n2026-11-04,RENT,-1800.00\n2026-11-13,PAYOUT,3927.20\n2026-11-17,REFUND,-500.00\n2026-11-30,CHARGE,-15.00\n' })
  const statement = await run('statement.inspect', { id })
  const line = Object.fromEntries(statement.lines.map(l => [l.amount_cents, l.id])), posting = Object.fromEntries(statement.postings.map(p => [p.amount, p.id]))
  await refuse('match.record', { bankLineIds: [line[392720]], journalLineIds: [posting[400000]] }, 'invalid_record', /must total/)
  const fee = amount => [{ type: 'fee', accountId: acct['6400'], amount }]
  await write('match.record', { bankLineIds: [line[392720]], journalLineIds: [posting[400000]], create: fee('72.80') })
  for (const amount of [-180000, -50000]) await write('match.record', { bankLineIds: [line[amount]], journalLineIds: [posting[amount]] })
  await refuse('reconciliation.complete', { statementId: id }, 'books_conflict', /statement\.inspect/)
  await write('match.record', { bankLineIds: [line[-1500]], journalLineIds: [], create: fee('15') })
  await write('reconciliation.complete', { statementId: id })

  await write('close.prepare', { period })
  await refuse('period.lock', { period }, 'close_not_ready', /close\.inspect/)
  const { bills } = await run('investigation.inspect', { period, asOf: to })
  assert.deepEqual(bills.map(b => [b.id, b.open_cents, b.documented]).sort(), [[rent.id, 0, false], [small.id, 2000, false]].sort())
  assert.equal((await write('bill.document', { billId: rent.id, fileName: 'rent.txt', mediaType: 'text/plain', base64: btoa('Rent bill 1800.00') })).evidence, 'attached')
  await write('bill.no_document', { billId: small.id, reason: 'Paper receipt was lost' })
  for (const task of (await run('close.inspect', { period })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  await write('period.lock', { period })
  assert.deepEqual((await h.view('close/' + period)).approvals.map(a => [a.action, a.decision, a.actor_email.startsWith('agent:')]), [['lock', 'approved', true]])
  await refuse('invoice.issue', { customerId: customer, issueDate: '2026-11-21', lines: lines('1') }, 'period_locked')
  for (const [basis, figure] of [['accrual', 159220], ['cash', 161220]]) {
    const report = await run('report.inspect', { report: 'profit-and-loss', line: 'net-income', from, to, basis })
    assert.deepEqual([report.figure, report.ties], [figure, true], basis)
    const native = await h.view('reports/detail?' + new URLSearchParams({ report: 'profit-and-loss', line: 'net-income', from, to, basis }))
    assert.equal(native.figure, figure)
  }
  // Every accounting entry names the agent. None borrows a person's approval.
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_journal_entries WHERE prepared_kind<>'agent'").first('n'), 0)
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_approvals").first('n'), 0)
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_invoices WHERE sent_at IS NOT NULL OR approved_by IS NOT NULL").first('n'), 0)
  assert.deepEqual(h.mail, [])

  // A held contact stays out of the books. Erasure clears the door's copies too.
  await adopt(heldPolicy())
  const savings = (await write('account.record', { code: '1010', name: 'Savings', type: 'asset', subtype: 'bank' })).id
  const late = { name: 'Late', institution: 'Test Bank', accountId: savings, numberLast4: '9999', openingBalance: '1' }
  await refuse('bank_account.record', { ...late, accountId: acct['1000'], openingDate: to }, 'books_conflict', /already exists/)
  // Nothing the books would refuse reaches a person, and the locked month stays as it is.
  const document = { fileName: 'late.txt', mediaType: 'text/plain', base64: btoa('Late bill') }
  await refuse('payable.reverse', { ...undo('bill', rent.id), date: '2026-12-01' }, 'books_conflict', /payments first/)
  await refuse('account.record', { code: '1000', name: 'Copy', type: 'asset' }, 'books_conflict', /already exists/)
  await refuse('credit.issue', { invoiceId: sale.id, date: '2026-12-01', lines: lines('3500.01'), reason: 'Again' }, 'books_conflict', /more than its invoice/)
  await refuse('receipt.record', { invoiceId: sale.id, bankAccountId: bank, date: '2026-12-01', amount: '0.01', reference: 'Extra' }, 'books_conflict')
  for (const [tool, args] of [['payable.reverse', undo('payment', paid.id)], ['bill.payment.record', pay(small.id, '20')],
    ['bill.record', bill('LATE-1', '5')], ['bill.document', { billId: small.id, ...document }], ['bill.no_document', { billId: small.id, reason: 'Late' }],
    ['credit.issue', { invoiceId: sale.id, date: to, lines: lines('1'), reason: 'Late' }],
    ['bank_account.record', { ...late, openingDate: '2026-10-15' }]])
    await refuse(tool, args, 'period_locked', tool === 'bill.record' ? /day it arrived, in an open month/ : undefined)
  assert.equal(await h.db.prepare('SELECT count(*) n FROM agent_door_approvals').first('n'), 0)
  const name = 'Quillon Private', email = 'quillon@example.test'
  const home = 'Quillon House, the white gate past the bridge\nLong Quillon Road\nQuillontown, County Quillon'
  const person = await write('contact.record', { kind: 'customer', name, email, address: home })
  // The owner reads the address on one line, cut where it is too long, and names the person in a No.
  const invoice = { customerId: person.id, issueDate: '2026-12-02', memo: 'Send it to ' + home, lines: lines('10') }
  const held = await call('invoice.issue', { ...invoice, idempotency_key: 'held' })
  assert.equal(code(held), 'approval_required')
  const session = { cookie: h.owner }, page = r => '/agents/api/approvals/' + (r.value.error?.data ?? r.value.result._meta['com.runeditrun/error']).approval.id
  const decide = async (r, action, more) => {
    const { revision, summary_sha256 } = (await h.send(page(r), undefined, session)).value.approval
    return (await h.send(page(r) + '/' + action, { revision, summary_sha256, ...more }, session)).value.approval
  }
  const refusedOne = await call('invoice.issue', { ...invoice, memo: 'A second one', idempotency_key: 'refused' })
  assert.equal((await decide(refusedOne, 'reject', { reason: `${name} pays cash` })).state, 'rejected')
  const copies = async () => JSON.stringify((await h.db.prepare('SELECT saved FROM agent_door_approvals UNION ALL SELECT saved FROM agent_door_reviews').all()).results)
  const supplier = await write('contact.record', { kind: 'vendor', name: 'Quillon Supply' })
  const sent = btoa('Quillon Supply, hosting 8.00')
  assert.equal(code(await call('bill.record', { ...bill('Q-1', '8'), supplier: 'quillon supply', billDate: '2026-12-02',
    source: { ...document, base64: sent }, idempotency_key: 'held-bill' })), 'approval_required')
  assert.match(await copies(), /Quillon Private pays cash/)
  assert.ok((await copies()).includes(sent))
  const typedName = { kind: 'customer', name: 'quillon private' }
  assert.equal((await write('contact.record', typedName)).id, person.id)
  // The document goes first, so the next erasure also passes over the cleared copy.
  for (const { id } of [supplier, person]) {
    const subject = { kind: 'contact', id }, { fingerprint } = await h.command('erasure.preview', subject)
    await h.command('erasure.execute', { ...subject, fingerprint, confirm: 'ERASE', requester: 'Contact', channel: 'other', reason: 'Asked to be removed' })
  }
  assert.doesNotMatch(await copies(), /quillon/i)
  assert.ok(!(await copies()).includes(sent))
  await decide(held, 'approve')
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_invoices WHERE issue_date='2026-12-02'").first('n'), 0)

  // Another grant, a blocked class and Stop each still refuse.
  await adopt(autonomousPolicy())
  const next = { customerId: customer, issueDate: '2026-12-03', lines: lines('10') }
  assert.equal((await call('invoice.issue', { ...next, idempotency_key: 'scope' }, await accessToken(business, { scope: 'receipts:record' }))).status, 403)
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: 'commitment', do: 'blocked' }, ...autonomousPolicy().rules] })
  await refuse('invoice.issue', next, 'policy_blocked')
  await adopt(autonomousPolicy())
  await pair(true)
  assert.equal((await call('invoice.issue', { ...next, idempotency_key: 'stopped' })).status, 401)
}
