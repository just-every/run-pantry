import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { noticed } from './agent-outcomes.mjs'
import { businessInstallation } from './business-installation.mjs'
import { books } from './harness.mjs'

const name = 'pantry.cash_flow.inspect'
const scope = 'cash-flow:read'
const interval = { from: '2026-10-01', to: '2026-10-31' }
const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']

async function connect(t) {
  const installation = await businessInstallation(t, { entry: t.entry })
  const { company, pair, adopt, mcp } = installation
  await pair()
  await adopt()
  const grant = await accessToken(company, { scope })
  const call = (args = interval, bearer = grant) => mcp('tools/call', { name, arguments: args }, bearer)
  return { ...installation, grant, call }
}

export async function cashFlowJourney(t) {
  const { h, call } = await connect(t)
  assert.equal(error(await call()).code, 'books_conflict')
  await h.command('entity.save', { legalName: 'Example Ltd', entityType: 'other', currency: 'CAD',
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  const read = async (from, to = from) => {
    const native = await h.view('reports/cash-flow?' + new URLSearchParams({ from, to }))
    const { currentThrough, currentSource } = await h.view('dashboard?to=' + to)
    const r = await call({ from, to })
    assert.equal(r.status, 200)
    assert.equal(error(r)?.code, undefined)
    const result = r.value.result.structuredContent
    assert.deepEqual(r.value.result.content, [{ type: 'text', text: JSON.stringify(result) }])
    const { openingDate, totalOperating, totalInvesting, totalFinancing, opening, closing, netChange, balanceSheetChange, ties } = native
    assert.deepEqual(result, {
      from, to, openingDate, method: 'indirect', basis: 'accrual', currency: 'CAD', unit: 'minor',
      totalOperating, totalInvesting, totalFinancing, opening, closing, netChange, balanceSheetChange, ties,
      booksStart: '2026-01-01', predatesBooks: from < '2026-01-01', hasCashAccounts: native.cashAccounts.length > 0,
      currentThrough, currentSource, currentScope: 'dashboard', bankSettlement: 'unverified',
    })
    assert.equal(ties, true)
    assert.equal(opening + netChange, closing)
    return result
  }
  assert.equal((await read(interval.from)).hasCashAccounts, false)
  await h.command('chart.start', {})
  const empty = await read('2025-12-31')
  assert.deepEqual([empty.predatesBooks, empty.opening, empty.netChange, empty.closing, empty.currentThrough], [true, 0, 0, 0, null])
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  const post = async (date, debit, credit, amount) => {
    const draft = await h.command('journal.save-draft', { date, memo: 'Private posting',
      lines: [{ accountId: debit, debit: amount }, { accountId: credit, credit: amount }] })
    return h.command('journal.post', { id: draft.id, revision: draft.revision })
  }
  const cash = acct['1000']
  await post('2026-09-30', cash, acct['3000'], '100.01')
  const reserve = await h.command('account.save', { code: '1010', name: 'Reserve', type: 'asset', subtype: 'bank' })
  const clearing = await h.command('account.save', { code: '1020', name: 'Pending deposits', type: 'asset', subtype: 'bank' })
  const bank = await h.command('bank-account.save', { name: 'Private clearing', accountId: clearing.id,
    institution: 'Test Bank', numberLast4: '1234', openingDate: '2026-09-30', openingBalance: '0' })
  // The owner excludes pending receipts from cash. Settlement moves them into checking.
  await h.command('cash-flow.classify', { accountId: clearing.id, class: 'operating' })
  const customer = await h.command('contact.save', { name: 'Private buyer', kind: 'customer' })
  const draft = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: interval.from,
    lines: [{ description: 'Private work', quantity: '1', rate: '52.34', accountId: acct['4000'], taxCode: 'exempt' }] })
  await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
  const invoice = await h.command('invoice.issue', { id: draft.id })
  await h.command('notification.preferences', { paymentReceived: false, billApproval: false })
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-10-02',
    amount: '52.34', bankAccountId: bank.id, allocations: [{ targetId: invoice.id, amount: '52.34' }] })
  await post('2026-10-03', cash, clearing.id, '52.34')
  for (const [day, earned, paid, settled] of [['01', 5234, 0, 0], ['02', 0, 5234, 0], ['03', 0, 0, 5234]]) {
    const date = '2026-10-' + day
    const income = async basis => (await h.view(`reports/profit-and-loss?from=${date}&to=${date}&basis=${basis}`)).netIncome
    assert.deepEqual([await income('accrual'), await income('cash'), (await read(date)).totalOperating], [earned, paid, settled])
  }
  // No explicit class or dimension on these postings. The native account defaults still apply.
  const uncoded = await h.command('account.save', { code: '6999', name: 'Unclassified expense', type: 'expense' })
  const expense = await post('2026-10-04', uncoded.id, cash, '8.09')
  await h.command('journal.reverse', { id: expense.id, date: '2026-10-05', memo: 'Duplicate expense' })
  assert.equal((await read('2026-10-04')).totalOperating, -809)
  assert.equal((await read('2026-10-05')).totalOperating, 809)
  await post('2026-10-06', reserve.id, cash, '21.11')
  // A draft is not posted activity, even when it would change cash.
  await h.command('journal.save-draft', { date: '2026-10-07', memo: 'Pending review',
    lines: [{ accountId: uncoded.id, debit: '9.01' }, { accountId: cash, credit: '9.01' }] })
  for (const day of ['2026-10-06', '2026-10-07']) {
    const r = await read(day)
    assert.deepEqual([r.opening, r.totalOperating, r.totalInvesting, r.totalFinancing, r.netChange, r.closing], [15235, 0, 0, 0, 0, 15235])
  }
  const loan = await h.command('account.save', { code: '2500', name: 'Loan', type: 'liability' })
  await post('2026-10-08', acct['1500'], cash, '30.45')
  await post(interval.to, cash, loan.id, '40.56')
  const result = await read(interval.from, interval.to)
  assert.deepEqual([result.opening, result.totalOperating, result.totalInvesting, result.totalFinancing, result.closing],
    [10001, 5234, -3045, 4056, 16246])
  assert.deepEqual([result.hasCashAccounts, result.currentThrough, result.currentSource], [true, null, null])
  const period = '2026-09'
  const close = await h.command('close.tasks', { period })
  for (const task of close.tasks) await h.command('close.task', { id: task.id, revision: task.revision })
  await h.command('period.lock', { period })
  const locked = await read('2026-09-01', '2026-09-30')
  assert.deepEqual([locked.totalFinancing, locked.currentThrough, locked.currentSource], [10001, '2026-09-30', 'locked'])
  const partial = await read('2025-12-31', interval.to)
  assert.deepEqual([partial.predatesBooks, partial.opening, partial.closing, partial.currentThrough], [true, 0, 16246, '2026-09-30'])
  await h.restart()
  assert.deepEqual(await read('2026-09-01', '2026-09-30'), locked)
  assert.deepEqual(await read(interval.from, interval.to), { ...result, currentThrough: '2026-09-30', currentSource: 'locked' })
  assert.deepEqual(h.mail, [])
}

export async function cashFlowAuthority(t) {
  const { h, company, grant, pair, adopt, call, mcp } = await connect(t)
  await books(h)
  const audit = () => h.db.prepare('SELECT count(*) n FROM pt_audit').first('n')
  const before = await audit()
  const reports = await accessToken(company, { scope: 'reports:inspect' })
  const discover = async bearer => (await mcp('tools/list', {}, bearer)).value.result.tools.map(tool => tool.name)
  assert.deepEqual(await discover(grant), [name])
  assert.deepEqual(await discover(reports), ['pantry.balances.inspect', 'pantry.report.inspect'])
  assert.deepEqual((await mcp('resources/templates/list', {}, grant)).value.result.resourceTemplates, [])
  const denied = await call(interval, reports)
  assert.equal(denied.status, 403)
  assert.equal(error(denied).code, 'insufficient_scope')
  assert.equal(denied.value.result, undefined)
  assert.equal((await mcp('tools/call', { name: 'pantry.report.inspect', arguments: {
    ...interval, report: 'profit-and-loss', line: 'net-income', basis: 'cash',
  } }, grant)).status, 403)
  assert.equal(error(await call({ from: interval.from })).code, 'invalid_arguments')
  assert.equal(error(await call({ ...interval, from: '2026-02-30' })).code, 'invalid_arguments')
  assert.equal(error(await call({ from: interval.to, to: interval.from })).code, 'invalid_record')
  const allowed = await call()
  assert.equal(allowed.value.result.structuredContent.currency, 'USD')
  assert.deepEqual((await mcp('tools/call', { name, arguments: interval })).value.result.structuredContent,
    allowed.value.result.structuredContent, 'even a full grant cannot expand the projection')
  assert.deepEqual(noticed(await call({ ...interval, includeRows: true, basis: 'cash' }), 'includeRows', 'basis').value.result.structuredContent,
    allowed.value.result.structuredContent)
  const foreign = await connect(t)
  const { acct } = await books(foreign.h)
  const entry = await foreign.h.command('journal.save-draft', { date: interval.from, memo: 'Second installation',
    lines: [{ accountId: acct['1000'], debit: '3.21' }, { accountId: acct['3000'], credit: '3.21' }] })
  await foreign.h.command('journal.post', { id: entry.id, revision: entry.revision })
  assert.equal((await foreign.call()).value.result.structuredContent.closing, 321)
  assert.equal((await call()).value.result.structuredContent.closing, 0)
  assert.equal((await foreign.call()).value.result.structuredContent.currency, 'USD')
  assert.equal((await foreign.call(interval, grant)).status, 401)
  assert.equal((await call(interval, foreign.grant)).status, 401)
  assert.equal((await call(interval, await accessToken(company, { scope, sub: 'another-owner' }))).status, 401)
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'block', class: 'standard', do: 'blocked' }] })
  assert.equal(error(await call()).code, 'policy_blocked')
  await adopt(autonomousPolicy(), { paused: true })
  assert.equal(error(await call()).code, 'agents_paused')
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  assert.equal((await call()).status, 401)
  assert.equal((await mcp('tools/list', {}, grant)).status, 401)
  const renewed = await accessToken(company, { scope, consent: 'new-consent' })
  assert.deepEqual((await call(interval, renewed)).value.result.structuredContent, allowed.value.result.structuredContent)
  await pair(true)
  assert.equal((await mcp('tools/list', {}, renewed)).status, 401)
  assert.equal((await call(interval, renewed)).status, 401)
  assert.equal(await audit(), before)
  assert.equal((await foreign.call()).value.result.structuredContent.currency, 'USD')
}
