import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { at, books } from './harness.mjs'
import { businessInstallation } from './business-installation.mjs'

async function connectedBookkeeper(t) {
  const { h, company, pair, adopt, mcp } = await businessInstallation(t)
  await pair()
  await adopt()
  const read = async (uri, bearer) => {
    const response = await mcp('resources/read', { uri }, bearer)
    assert.equal(response.status, 200)
    assert.ifError(response.value.error)
    const [content] = response.value.result.contents
    assert.equal(content.uri, uri)
    assert.equal(content.mimeType, 'application/json')
    assert.equal(content._meta['com.runeditrun/untrusted'], true)
    return JSON.parse(content.text)
  }
  const withoutScope = async (omitted, uri) => {
    const narrowed = await accessToken(company, { scope: company.resourceScopes.filter(scope => scope !== omitted).join(' ') })
    const blocked = await mcp('resources/read', { uri }, narrowed)
    assert.equal(blocked.status, 403)
    assert.equal(blocked.value.error.data.code, 'insufficient_scope')
    assert.match(blocked.headers.get('www-authenticate'), new RegExp(`scope="${omitted}"`))
    assert.equal(blocked.value.result, undefined)
    const listed = await mcp('resources/templates/list', {}, narrowed)
    assert.ok(!listed.value.result.resourceTemplates.some(t => t.uriTemplate === uri.replace(/[^/]+$/, '{id}')))
    return narrowed
  }
  return { h, company, mcp, read, withoutScope }
}

const follow = (evidence, relation) => at(evidence.links, link => link.rel === relation).uri

export async function followInvoiceEvidence(t) {
  const { h, company, mcp, read, withoutScope } = await connectedBookkeeper(t)
  const compareRecord = (record, native) => {
    assert.equal(record.id, native.id)
    assert.deepEqual(record, Object.fromEntries(Object.keys(record).map(key => [key, native[key]])))
  }

  const listRequest = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
  const unauthenticated = await h.send('/mcp', listRequest, { headers: {
    accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
  } })
  assert.equal(unauthenticated.status, 401)
  assert.equal(unauthenticated.headers.get('www-authenticate'),
    `Bearer resource_metadata="${h.origin}/.well-known/oauth-protected-resource/mcp"`)
  const listed = await mcp('tools/list', {})
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.value.result.tools.map(tool => tool.name).sort(), surface.tools.map(tool => tool.name).sort())

  const metadata = await h.send('/.well-known/oauth-protected-resource/mcp')
  assert.equal(metadata.status, 200)
  for (const scope of company.resourceScopes) assert.ok(metadata.value.scopes_supported.includes(scope))
  const discovery = await mcp('resources/templates/list', {})
  assert.equal(discovery.status, 200)
  assert.deepEqual(discovery.value.result.resourceTemplates.map(template => template.uriTemplate).sort(), [...surface.resources].sort())

  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', {
    name: 'Operating', institution: 'Synthetic Bank', accountId: acct['1000'],
    numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0',
  })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const draft = await h.command('invoice.save-draft', {
    customerId: customer.id, issueDate: '2026-09-04',
    lines: [{ description: 'Design work', quantity: '1', rate: '1250.00', accountId: acct['4000'], taxCode: 'exempt' }],
  })
  await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
  const issued = await h.command('invoice.issue', { id: draft.id })
  const invoiceUri = `pantry://invoice/${issued.id}`
  assert.deepEqual((await read(invoiceUri)).links, [])

  const payment = await h.command('payment.record', {
    direction: 'received', contactId: customer.id, date: '2026-09-12', amount: '1250.00', bankAccountId: bank.id,
    allocations: [{ targetId: issued.id, amount: '1250.00' }],
  })
  const invoiceEvidence = await read(invoiceUri)
  assert.equal(invoiceEvidence.record.open_cents, 0)
  assert.equal(invoiceEvidence.links.length, 1)
  const sale = await h.view('sales')
  const nativeInvoice = at(sale.invoices, invoice => invoice.id === issued.id)
  compareRecord(invoiceEvidence.record, nativeInvoice)
  assert.deepEqual(await read(`pantry://invoice/${encodeURIComponent(nativeInvoice.number)}`), invoiceEvidence)
  const paymentUri = follow(invoiceEvidence, 'payment')
  const paymentEvidence = await read(paymentUri)
  assert.equal(paymentEvidence.record.id, payment.id)
  assert.equal(paymentEvidence.record.amount_cents, 125000)
  compareRecord(paymentEvidence.record, at(sale.payments, item => item.id === payment.id))
  assert.deepEqual(paymentEvidence.links, [])

  const { statement } = await h.command('statement.import', {
    bankAccountId: bank.id, fileName: 'synthetic-september.csv',
    content: 'Date,Description,Amount\n2026-09-12,ACH 895722,1250.00\n',
    opening: '0', closing: '1250.00', start: '2026-09-01', end: '2026-09-30', confirmLast4: '4821',
  })
  const statementPath = `reconciliation/${statement.id}`
  const readyToMatch = await h.view(statementPath)
  const [line] = readyToMatch.lines
  assert.deepEqual((await read(paymentUri)).links, [], 'an equal statement amount is not a match')
  const posting = at(readyToMatch.postings, item => item.amount === 125000)
  const selection = { bankLineIds: [line.id], journalLineIds: [posting.id] }
  const match = await h.command('match.approve', selection)

  const matchedUri = follow(await read(paymentUri), 'bank-line')
  const matchedEvidence = await read(matchedUri)
  assert.equal(matchedEvidence.record.id, line.id)
  assert.equal(matchedEvidence.record.amount_cents, 125000)
  const nativeLine = () => h.view('bank/lines').then(view => at(view.lines, item => item.id === line.id))
  compareRecord(matchedEvidence.record, await nativeLine())
  assert.deepEqual(matchedEvidence.links, [])
  await h.command('match.undo', { id: match.id, reason: 'Review the imported bank line' })
  assert.deepEqual((await read(paymentUri)).links, [])
  await h.command('match.approve', selection)

  await h.command('reconciliation.complete', { statementId: statement.id })
  const reconciliationUri = follow(await read(matchedUri), 'reconciliation')
  const reconciliationEvidence = await read(reconciliationUri)
  const { completed } = await h.view(statementPath)
  assert.equal((await nativeLine()).reconciliation_id, completed.id)
  assert.equal(reconciliationEvidence.record.closing_cents, 125000)
  compareRecord(reconciliationEvidence.record, completed)

  const periodUri = follow(reconciliationEvidence, 'period')
  assert.equal((await read(periodUri)).record.status, 'open')
  const closePath = 'close/2026-09'
  const { tasks } = await h.command('close.tasks', { period: '2026-09' })
  for (const task of tasks) await h.command('close.task', { id: task.id, revision: task.revision, done: true })
  await h.command('period.lock', { period: '2026-09' })
  const lock = await read(periodUri)
  assert.equal(lock.record.status, 'locked')
  assert.ok(lock.record.locked_at)
  compareRecord(lock.record, (await h.view(closePath)).period)

  for (const [scope, uri, parent] of [
    ['invoices:read', invoiceUri], ['payments:read', paymentUri, invoiceUri],
    ['bank-lines:read', matchedUri, paymentUri], ['reconciliations:read', reconciliationUri, matchedUri],
    ['periods:read', periodUri, reconciliationUri],
  ]) {
    const narrowed = await withoutScope(scope, uri)
    if (parent) assert.deepEqual((await read(parent, narrowed)).links, [])
  }
  const foreignCompany = await accessToken(company, { business: 'other-company' })
  assert.equal((await mcp('resources/read', { uri: invoiceUri }, foreignCompany)).status, 401)
}

export async function followAppliedAdvanceEvidence(t) {
  const { h, read } = await connectedBookkeeper(t)
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', {
    name: 'Operating', institution: 'Synthetic Bank', accountId: acct['1000'],
    numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0',
  })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const liability = await h.command('account.save', { code: '2300', name: 'Customer deposits', type: 'liability', subtype: 'other' })
  const advance = await h.command('customer-deposit.record', {
    customerId: customer.id, date: '2026-09-12', amount: '550', bankAccountId: bank.id,
    liabilityAccountId: liability.id, method: 'check', reference: 'advance-001',
  })
  const draft = await h.command('invoice.save-draft', {
    customerId: customer.id, issueDate: '2026-09-17',
    lines: [{ description: 'Design work', quantity: '1', rate: '1250.00', accountId: acct['4000'], taxCode: 'exempt' }],
  })
  await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
  await h.command('invoice.issue', { id: draft.id })
  const applied = await h.command('customer-deposit.apply', {
    depositId: advance.id, invoiceId: draft.id, amount: '550', date: '2026-09-17', requestId: 'advance-applied',
  })
  const payment = await h.command('payment.record', {
    direction: 'received', contactId: customer.id, date: '2026-10-02', amount: '700', bankAccountId: bank.id,
    allocations: [{ targetId: draft.id, amount: '700' }],
  })
  const invoice = await read(`pantry://invoice/${draft.id}`)
  assert.equal(invoice.record.open_cents, 0)
  const [advanceUri, paymentUri] = invoice.links.map(link => link.uri)
  const advanceEvidence = await read(advanceUri)
  assert.equal(advanceEvidence.record.id, applied.applications[0].payment_id)
  assert.equal((await read(paymentUri)).record.id, payment.id)
  assert.deepEqual(advanceEvidence.links, [])

  const importStatement = async (start, end, opening, closing, row) => (await h.command('statement.import', {
    bankAccountId: bank.id, fileName: `synthetic-${end}.csv`,
    content: `Date,Description,Amount\n${row}\n`,
    opening, closing, start, end, confirmLast4: '4821',
  })).statement
  const september = await importStatement('2026-09-01', '2026-09-30', '0', '550', '2026-09-12,Advance,550.00')
  const october = await importStatement('2026-10-01', '2026-10-31', '550', '1250', '2026-10-02,Balance,700.00')
  const septemberView = await h.view(`reconciliation/${september.id}`)
  const octoberView = await h.view(`reconciliation/${october.id}`)
  const [septemberLine] = septemberView.lines
  const [octoberLine] = octoberView.lines
  await h.command('match.approve', {
    bankLineIds: [septemberLine.id, octoberLine.id],
    journalLineIds: [septemberView.postings[0].id, at(octoberView.postings, p => p.amount === 70000).id],
  })
  const octoberLineUri = `pantry://bank-line/${octoberLine.id}`
  const septemberReconciliation = (await h.command('reconciliation.complete', { statementId: september.id })).completed
  assert.deepEqual((await read(octoberLineUri)).links, [], 'September’s proof does not include the October line')
  const octoberReconciliation = (await h.command('reconciliation.complete', { statementId: october.id })).completed
  const bankUris = (await read(advanceUri)).links.map(link => link.uri)
  const septemberLineUri = `pantry://bank-line/${septemberLine.id}`
  assert.deepEqual(bankUris, [septemberLineUri, octoberLineUri])
  assert.equal((await read(follow(await read(septemberLineUri), 'reconciliation'))).record.id, septemberReconciliation.id)
  assert.equal((await read(follow(await read(octoberLineUri), 'reconciliation'))).record.id, octoberReconciliation.id)
}

export async function followNetDeposit(t) {
  const { h, company, mcp, read, withoutScope } = await connectedBookkeeper(t)
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', {
    name: 'Operating', institution: 'Synthetic Bank', accountId: acct['1000'],
    numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0',
  })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Private customer', email: 'private@example.test' })
  const issue = async (issueDate, rate, creditFor) => {
    const draft = await h.command('invoice.save-draft', {
      customerId: customer.id, issueDate, ...(creditFor ? { kind: 'credit', creditFor } : {}),
      lines: [{ description: 'Private work', quantity: '1', rate, accountId: acct['4000'], taxCode: 'exempt' }],
    })
    await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
    return h.command('invoice.issue', { id: draft.id })
  }
  const invoice = await issue('2026-09-25', '1000')
  const invoiceUri = `pantry://invoice/${encodeURIComponent(invoice.number)}`
  const receive = (date, amount) => h.command('payment.record', {
    direction: 'received', contactId: customer.id, bankAccountId: bank.id, date, amount,
    allocations: [{ targetId: invoice.id, amount }], reference: 'Private reference',
  })
  const first = await receive('2026-09-28', '400')
  const second = await receive('2026-10-01', '600')
  const credit = await issue('2026-10-02', '100', invoice.id)
  const draft = await h.command('customer-refund.prepare', {
    sourceKind: 'credit', sourceId: credit.id, date: '2026-11-01', amount: '100',
    bankAccountId: bank.id, method: 'recorded', reason: 'Private reason',
  })
  await h.command('customer-refund.approve', { id: draft.id, revision: draft.revision })
  assert.deepEqual((await read(invoiceUri)).links.map(l => l.rel), ['payment', 'payment'])
  const unavailable = async uri => assert.equal((await mcp('resources/read', { uri })).value.error.data.code, 'resource_unavailable')
  await unavailable(`pantry://refund/${draft.id}`)
  const refund = await h.command('customer-refund.post', { id: draft.id })
  const refundUri = follow(await read(invoiceUri), 'refund')
  assert.deepEqual((await read(refundUri)).links, [])
  const file = {
    bankAccountId: bank.id, fileName: 'november.csv', confirmLast4: '4821',
    content: 'Date,Description,Amount\n2026-11-02,Private processor reference,870.00\n',
    opening: '0', closing: '870', start: '2026-11-01', end: '2026-11-30',
  }
  const { statement } = await h.command('statement.import', file)
  const { lines: [line], postings } = await h.view(`reconciliation/${statement.id}`)
  assert.deepEqual(postings.map(p => p.amount), [40000, 60000, -10000])
  await h.command('match.approve', {
    bankLineIds: [line.id], journalLineIds: postings.map(p => p.id),
    create: [{ type: 'fee', accountId: acct['6400'], amount: '30', memo: 'Private processing fee' }],
  })
  const { completed } = await h.command('reconciliation.complete', { statementId: statement.id })
  // The bookkeeper starts with only the invoice number and follows returned URIs.
  const grant = await accessToken(company, { scope: company.resourceScopes.join(' ') })
  const lookup = uri => read(uri, grant)
  const trace = async () => {
    const source = await lookup(invoiceUri)
    const parts = await Promise.all(source.links.map(l => lookup(l.uri)))
    const deposit = await lookup(follow(parts[0], 'bank-line'))
    const fee = await lookup(follow(deposit, 'fee'))
    const proof = await lookup(follow(deposit, 'reconciliation'))
    const month = await lookup(follow(proof, 'period'))
    return { source, parts, deposit, fee, proof, month }
  }
  const evidence = await trace()
  const { source, parts, deposit, fee, proof, month } = evidence
  assert.doesNotMatch(JSON.stringify(evidence), /private|customer_id|contact_id|provider_id|payment_intent/i)
  assert.deepEqual([source.record.id, source.record.open_cents], [invoice.id, 0])
  assert.deepEqual(source.links, [
    { rel: 'payment', uri: `pantry://payment/${first.id}`, applied_cents: 40000 },
    { rel: 'payment', uri: `pantry://payment/${second.id}`, applied_cents: 60000 },
    { rel: 'refund', uri: `pantry://refund/${refund.id}`, credit_id: credit.id, credit_number: credit.number },
  ])
  assert.deepEqual(parts.map(p => [p.record.id, p.record.amount_cents, p.record.journal_id]),
    [first, second, refund].map(p => [p.id, p.amount_cents, p.journal_id]))
  const bankUri = `pantry://bank-line/${line.id}`
  for (const part of [...parts, fee]) assert.deepEqual(part.links, [{ rel: 'bank-line', uri: bankUri }])
  assert.deepEqual(deposit.links.map(l => l.rel).sort(), ['fee', 'reconciliation'])
  assert.deepEqual([fee.record.amount_cents, fee.record.account_id, deposit.record.amount_cents], [3000, acct['6400'], 87000])
  assert.deepEqual([proof.record.id, proof.record.closing_cents, month.record.id], [completed.id, 87000, '2026-11'])

  const feeUri = follow(deposit, 'fee')
  await unavailable(`pantry://fee/${refund.journal_id}`)
  const noRefund = await withoutScope('refunds:read', refundUri)
  assert.deepEqual((await read(invoiceUri, noRefund)).links, source.links.slice(0, 2))
  const noFee = await withoutScope('fees:read', feeUri)
  assert.deepEqual((await read(bankUri, noFee)).links, deposit.links.filter(l => l.rel === 'reconciliation'))
  const noBank = await withoutScope('bank-lines:read', bankUri)
  for (const uri of [refundUri, feeUri]) assert.deepEqual((await read(uri, noBank)).links, [])

  const bookkeeper = await h.member('bookkeeper@example.test', 'bookkeeper')
  const detail = basis => h.view(`reports/detail?report=profit-and-loss&line=net-income&basis=${basis}&from=2026-09-01&to=2026-11-30`, bookkeeper)
  const cash = await detail('cash'), accrual = await detail('accrual')
  for (const d of [cash, accrual]) assert.deepEqual([d.figure, d.total, d.ties], [87000, 87000, true])
  assert.deepEqual(cash.rows.map(r => [r.date, r.amount, r.settlement ? r.settlement.by.id : r.record.id]), [
    ['2026-09-28', 40000, first.id], ['2026-10-01', 60000, second.id],
    ['2026-11-01', -10000, refund.journal_id], ['2026-11-02', -3000, fee.record.id],
  ])
  for (const row of cash.rows) assert.deepEqual(row.bank.map(b => [b.id, b.amount, b.reconciled]), [[line.id, 87000, true]])
  const returned = at(cash.rows, r => r.settlement?.kind === 'credit-refunded')
  assert.deepEqual([returned.record.id, returned.entry.id, returned.settlement.by.kind], [credit.id, credit.journal_id, 'entry'])
  const journal = await h.view(`reports/record/entry/${returned.settlement.by.id}`, bookkeeper)
  assert.deepEqual(journal.bank.map(b => b.id), [line.id])
  assert.deepEqual(accrual.rows.map(r => [r.date, r.amount, r.record.id]), [
    ['2026-09-25', 100000, invoice.id], ['2026-10-02', -10000, credit.id], ['2026-11-02', -3000, fee.record.id],
  ])

  const repeat = await h.command('statement.import', file)
  assert.deepEqual([repeat.duplicate, repeat.added, repeat.statement.id], [true, 0, statement.id])
  await h.restart()
  assert.deepEqual(await trace(), evidence)
  assert.deepEqual(await detail('cash'), cash)
  assert.deepEqual(await detail('accrual'), accrual)

  await h.command('reconciliation.undo', { statementId: statement.id, reconciliationIds: [completed.id], reason: 'Review deductions' })
  await h.command('match.undo', { id: deposit.record.match_id, reason: 'Review deductions' })
  for (const uri of [refundUri, bankUri]) assert.deepEqual((await lookup(uri)).links, [])
  await unavailable(feeUri)
  assert.deepEqual(at((await detail('cash')).rows, r => r.settlement?.kind === 'credit-refunded').bank, [])
}
