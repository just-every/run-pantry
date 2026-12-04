import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { at, books, harness } from './harness.mjs'

async function connectedBookkeeper(t) {
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { privateKey, kid: 'test', issuer: 'https://business.example.test', installationId: 'pantry-installation' }
  const h = await harness({ bindings: {
    RER_OWNER_CLAIM_ISSUER: signer.issuer,
    RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [signer.kid]: await webcrypto.subtle.exportKey('jwk', publicKey) }),
  } })
  t.after(h.close)
  const company = {
    signer, surface, origin: h.origin, business: 'test-business',
    person: { sub: 'business-owner', email: 'owner@example.test' },
    agentId: 'bookkeeper-mcp', consent: randomUUID(), seq: 0, revision: 0,
    resourceScopes: ['invoices:read', 'payments:read', 'bank-lines:read', 'reconciliations:read', 'periods:read'],
  }
  const iat = seconds()
  const settings = await signJws(privateKey, signer.kid, 'rer-business-settings+jwt', {
    v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, business: company.business,
    email: company.person.email, owner_id: company.person.sub, jti: randomUUID(), iat, exp: iat + 300,
    rev: 1, values: { display_name: 'Juniper Lane Design' }, logo: null, team: null,
  })
  assert.equal((await h.send('/api/rer/business-settings', { settings })).status, 200)
  const { policy } = await policyEnvelope(company, autonomousPolicy())
  assert.equal((await h.send('/api/rer/agent-policy', { policy })).status, 200)
  const credential = await accessToken(company)
  const mcp = (method, params, bearer = credential) => h.send('/mcp', { jsonrpc: '2.0', id: 1, method, params }, { headers: {
    authorization: `Bearer ${bearer}`, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25',
  } })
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
  return { h, company, mcp, read }
}

const follow = (evidence, relation) => at(evidence.links, link => link.rel === relation).uri

export async function followInvoiceEvidence(t) {
  const { h, company, mcp, read } = await connectedBookkeeper(t)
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

  const uris = [invoiceUri, paymentUri, matchedUri, reconciliationUri, periodUri]
  for (const [index, omitted] of company.resourceScopes.entries()) {
    const narrowed = await accessToken(company, { scope: company.resourceScopes.filter(scope => scope !== omitted).join(' ') })
    const blocked = await mcp('resources/read', { uri: uris[index] }, narrowed)
    assert.equal(blocked.status, 403)
    assert.equal(blocked.value.error.data.code, 'insufficient_scope')
    assert.match(blocked.headers.get('www-authenticate'), new RegExp(`scope="${omitted}"`))
    assert.equal(blocked.value.result, undefined)
    if (index > 0) assert.deepEqual((await read(uris[index - 1], narrowed)).links, [])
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
