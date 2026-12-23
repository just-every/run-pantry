import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const period = '2026-11', asOf = '2026-11-30'
const toolScopes = surface.tools.map(tool => tool.scope), readGrants = Object.values(surface.resourceGrants)
const names = answer => (answer.missingGrants ?? []).map(grant => grant.scope).sort()

// The grantor knows only agent-surface.json. That alone must take the agent
// from a statement to a locked month and to every balance in one call.
export async function publishedGrants(t) {
  const { h, company, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry })
  await pair()
  await adopt(autonomousPolicy())
  const token = scopes => accessToken(company, { scope: [...new Set(scopes)].join(' ') })
  const published = await token([...toolScopes, ...readGrants.map(grant => grant.scope)]), toolsOnly = await token(toolScopes)
  let key = 0
  const call = (name, args, bearer) => mcp('tools/call', { name: 'pantry.' + name, arguments: args }, bearer)
  const run = async (name, args, bearer = published) => {
    const r = await call(name, args, bearer)
    assert.equal(error(r)?.code, undefined, name)
    return r.value.result.structuredContent
  }
  const write = (name, args, bearer) => run(name, { ...args, idempotency_key: 'published-' + ++key }, bearer)
  const refused = async (name, args, bearer) => error(await call(name, { ...args, idempotency_key: 'published-' + ++key }, bearer))

  // Each link is published with the grant that opens it, and no other.
  assert.deepEqual(Object.keys(surface.resourceGrants), surface.resources)
  await Promise.all(surface.resources.map(async uri => {
    const { scope, for: purpose } = surface.resourceGrants[uri]
    const { resourceTemplates } = (await mcp('resources/templates/list', {}, await token([scope]))).value.result
    assert.deepEqual(resourceTemplates.map(template => template.uriTemplate), [uri])
    assert.ok(purpose && resourceTemplates[0].description.endsWith(`Needs ${scope}.`))
  }))
  const { instructions } = (await mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Agent', version: '1' } }, toolsOnly)).value.result
  for (const uri of surface.resources) assert.ok(instructions.includes(`${uri} needs ${surface.resourceGrants[uri].scope}`))

  await write('company.record', { legalName: 'Juniper Lane LLC', entityType: 'single-member-llc', state: 'NY', currency: 'USD', fiscalYearStart: 1, taxMethod: 'undeclared', booksStart: '2026-10-31' })
  await write('chart.start', {})
  const acct = Object.fromEntries((await run('books.inspect', {})).accounts.map(a => [a.code, a.id]))
  const bank = (await write('bank_account.record', { name: 'Checking', institution: 'Test Bank', accountId: acct['1000'], numberLast4: '4321', openingDate: '2026-10-31', openingBalance: '12000' })).id
  const post = (date, memo, debit, credit, amount, bearer) => write('journal.record', { date, memo, lines: [{ accountId: acct[debit], debit: amount }, { accountId: acct[credit], credit: amount }] }, bearer)
  const opening = await post('2026-10-31', 'Opening balances', '1000', '3000', '12000')
  assert.equal(opening.missingGrants, undefined)
  // A tools-only grant still works, and each answer says what it cannot show.
  const rent = await post('2026-11-04', 'November rent', '6100', '1000', '1800.25', toolsOnly)
  assert.deepEqual(names(rent), ['journals:read'])
  const statement = { bankAccountId: bank, fileName: 'nov.csv', confirmLast4: '4321', start: '2026-11-01', end: asOf, opening: '12000', closing: '10184.75',
    content: 'Date,Description,Amount\n2026-11-04,RENT,-1800.25\n2026-11-30,CHARGE,-15.00\n' }
  const { id, ...imported } = await write('statement.import', statement, toolsOnly)
  assert.deepEqual(names(imported), ['bank-lines:read', 'journals:read'])
  const blind = await run('statement.inspect', { id }, toolsOnly)
  assert.deepEqual([blind.lines, blind.postings, names(blind)], [[], [], ['bank-lines:read', 'journals:read', 'reconciliations:read']])
  for (const [name, args] of [['match.record', { bankLineIds: ['unknown'], journalLineIds: ['unknown'] }], ['reconciliation.complete', { statementId: id }]]) {
    const refusal = await refused(name, args, toolsOnly)
    assert.deepEqual(names(refusal), ['bank-lines:read', 'journals:read'], name)
    assert.match(refusal.next, /Ask the owner for .*bank-lines:read.*journals:read/)
    assert.equal((await refused(name, args, published)).missingGrants, undefined)
  }
  const repeated = await refused('journal.record', { date: '2026-11-04', memo: 'November rent', lines: [{ accountId: acct['6100'], debit: '1800.25' }, { accountId: acct['1000'], credit: '1800.25' }] }, toolsOnly)
  assert.deepEqual([repeated.code, names(repeated)], ['already_recorded', ['journals:read']])
  const waiting = await run('close.inspect', { period }, toolsOnly)
  assert.deepEqual(names(waiting), ['bank-lines:read', 'journals:read'])
  // The same words with nothing to hide: the note is about the grant, never the records.
  const quiet = { period: '2026-10', asOf: '2026-10-31' }
  assert.deepEqual((await run('investigation.inspect', quiet, toolsOnly)).missingGrants, (await run('investigation.inspect', { period, asOf }, toolsOnly)).missingGrants)

  const seen = await run('statement.inspect', { id })
  assert.equal(seen.missingGrants, undefined)
  const line = Object.fromEntries(seen.lines.map(l => [l.amount_cents, l.id])), posting = Object.fromEntries(seen.postings.map(p => [p.amount, p.id]))
  await write('match.record', { bankLineIds: [line[-180025]], journalLineIds: [posting[-180025]] })
  await write('match.record', { bankLineIds: [line[-1500]], journalLineIds: [], create: [{ type: 'fee', accountId: acct['6400'], amount: '15' }] })
  await write('reconciliation.complete', { statementId: id })
  await write('close.prepare', { period })
  for (const task of (await run('close.inspect', { period })).tasks) await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked the balances' })
  assert.deepEqual((await run('close.inspect', { period })).stops, [])
  await write('period.lock', { period })

  // Every balance in one call, to the cent, on both bases and each day.
  const customer = (await write('contact.record', { kind: 'customer', name: 'Alder Studio' })).id
  await write('invoice.issue', { customerId: customer, issueDate: '2026-12-02', lines: [{ description: 'Design', rate: '400.10', accountId: acct['4000'], taxCode: 'exempt' }] })
  const agrees = async (day, basis) => {
    const native = await h.view(`reports/trial-balance?basis=${basis}&to=${day}`), all = await run('balances.inspect', { asOf: day, basis })
    assert.deepEqual(all.accounts.filter(a => a.balance).map(a => [a.id, a.balance]), native.rows.map(r => [r.id, r.net]))
    assert.deepEqual([all.debit, all.credit, all.balanced, all.accountCount], [native.debit, native.credit, true, Object.keys(acct).length])
    return all
  }
  for (const day of ['2026-10-30', asOf, '2026-12-31']) for (const basis of ['accrual', 'cash']) await agrees(day, basis)
  const balances = await run('balances.inspect', { asOf })
  assert.deepEqual([balances.basis, balances.next, balances.missingGrants, balances.accounts.length], ['accrual', undefined, undefined, Object.keys(acct).length])
  const checking = balances.accounts.find(a => a.id === acct['1000'])
  assert.deepEqual([checking.balance, checking.bank], [1018475, { id: bank, statement: { id, start: '2026-11-01', end: asOf, closing: 1018475, difference: 0 }, reconciledThrough: asOf }])
  assert.deepEqual((await run('balances.inspect', { asOf: '2026-11-29' })).accounts[0].bank, { id: bank, statement: null, reconciledThrough: null })

  // reports:inspect alone still gives figures by account code and nothing about the chart or the bank.
  const figures = await run('balances.inspect', { asOf }, await token(['reports:inspect']))
  assert.deepEqual(figures.accounts, [{ code: '1000', type: 'asset', balance: 1018475 }, { code: '3000', type: 'equity', balance: -1200000 },
    { code: '6100', type: 'expense', balance: 180025 }, { code: '6400', type: 'expense', balance: 1500 }])
  assert.deepEqual(names(figures), ['books:inspect', 'reconciliations:read', 'statements:read'])
  const unread = await call('balances.inspect', { asOf }, await token(['books:inspect', 'statements:read']))
  assert.deepEqual([unread.status, error(unread).code], [403, 'insufficient_scope'])

  // A large chart is paged, and every page carries the totals of the whole chart.
  await h.db.batch(Array.from({ length: 250 }, (_, i) => h.db.prepare("INSERT INTO pt_accounts (id,code,name,type,subtype,revision) VALUES (?,?,?,'expense','other','1')")
    .bind('large-' + i, String(7000 + i), 'Cost ' + i)))
  const first = await run('balances.inspect', { asOf }), second = await run('balances.inspect', { asOf, after: first.next })
  assert.deepEqual([first.accounts.length, second.next, second.debit], [200, undefined, first.debit])
  const paged = [...first.accounts, ...second.accounts]
  assert.deepEqual([paged.length, new Set(paged.map(a => a.id)).size], [first.accountCount, first.accountCount])
  assert.equal(paged.reduce((sum, a) => sum + Math.max(a.balance, 0), 0), first.debit)
  assert.equal(error(await call('balances.inspect', { asOf, after: 'gone' }, published)).code, 'page_unavailable')
}
