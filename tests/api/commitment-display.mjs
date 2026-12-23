import assert from 'node:assert/strict'
import { heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { checkDoorSchema } from './agent-schema.mjs'
import { businessInstallation } from './business-installation.mjs'

async function owner(h, path, body) {
  const response = await h.send(path, body, { cookie: h.owner })
  assert.equal(response.status, 200, path)
  return typeof response.value === 'string' ? response.value.replaceAll('\u00a0', ' ') : response.value
}

function row(page, kind, id) {
  const item = page.split(`data-${kind}-id="${id}"`)[1]
  assert.ok(item, kind)
  // A request lists its facts, so its own </li> is not the first one.
  return item.split(/data-(?:approval|review)-id=|<\/section>/)[0]
}

function checkAmount(html, { measure, currency }) {
  const units = measure === 1 ? 'unit' : 'units'
  const amount = `${currency} ${(measure / 100).toFixed(2)} (${measure.toLocaleString('en')} minor ${units})`
  assert.ok(html.includes(`Commitments: Policy amount ${amount}, inside the company`))
  // The page has no unit for a summary's amount, so a current summary says its sum in words.
  assert.equal(html.includes(`: ${currency} ${sumText(measure)}`), measure > 0)
  assert.ok(!html.includes('unit unknown'))
}
const sumText = measure => (measure / 100).toLocaleString('en', { minimumFractionDigits: 2 })

export async function checkApprovalDisplay(h, id, facts) {
  const path = '/agents/api/approvals/' + id
  const { approval } = await owner(h, path)
  assert.equal(approval.state, 'pending')
  assert.deepEqual(approval.classes.find(c => c.class === 'commitment').facts, facts)
  assert.equal(approval.summary.items.some(item => item.endsWith(`: ${facts.currency} ${sumText(facts.measure)}`)), facts.measure > 0)
  checkAmount(row(await owner(h, '/agents'), 'approval', id), facts)
  const detail = await owner(h, '/agents/approvals/' + id)
  checkAmount(detail.split('<button')[0], facts)
  for (const action of ['approve', 'reject']) {
    const form = detail.split(`action="${path}/${action}"`)[1].split('</form>')[0]
    assert.ok(form.includes(`name="revision" value="${approval.revision}"`))
    assert.ok(form.includes(`name="summary_sha256" value="${approval.summary_sha256}"`))
  }
  assert.deepEqual((await owner(h, path)).approval, approval)
}

// Retain the original review and add separate synthetic histories to its queue.
async function historicalReviews(h, reviewId) {
  const saved = JSON.parse(await h.db.prepare('SELECT saved FROM agent_door_reviews WHERE id=?').bind(reviewId).first('saved'))
  const cases = [
    ['legacy', saved.tool, 'commitment', 'CAD', 'Commitments: Policy amount CAD 12.34 (1,234 minor units)'],
    ['yen', saved.tool, 'commitment', 'JPY'],
    ['dinar', saved.tool, 'commitment', 'KWD'],
    ['missing', saved.tool, 'commitment', undefined],
    ['unknown', 'pantry.imported', 'commitment', 'USD'],
    ['ordinary', 'pantry.close.prepare', 'commitment', 'CAD'],
    ['other-class', saved.tool, 'money', 'CAD'],
  ]
  for (const [id, tool, risk, currency] of cases) {
    const classes = [{ class: risk, facts: { currency, measure: 1234, counterparty: 'internal' } }]
    const summary = { amount: { value: 1234, currency } }
    await h.db.prepare("INSERT INTO agent_door_reviews(id,state,saved) VALUES (?,'open',?)")
      .bind(id, JSON.stringify({ ...saved, tool, classes, summary })).run()
  }
  const dashboard = await owner(h, '/agents')
  for (const [id, , risk, currency, known] of cases) {
    const html = row(dashboard, 'review', id)
    const raw = `Recorded value 1234 (${currency ?? 'currency unknown'}, unit unknown)`
    const label = risk === 'money' ? 'Financial actions' : 'Commitments'
    assert.ok(html.includes(known ?? `${label}: ${raw}`), id)
    assert.ok(html.includes('Amount: ' + raw), id)
  }
}

async function evidence(h) {
  const tables = ['agent_door_approvals', 'agent_door_reviews', 'agent_door_calls', 'agent_door_usage', 'agent_door_audit', 'pt_audit']
  const results = await h.db.batch(tables.map(table => h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')))
  return results.map(r => r.results)
}

async function grossReconciliation(h, acct, call, adopt) {
  const bank = await h.command('bank-account.save', { name: 'Test checking', institution: 'Test bank', numberLast4: '1234',
    accountId: acct['1000'], openingDate: '2026-04-30', openingBalance: '0' })
  const { statement } = await h.command('statement.import', { bankAccountId: bank.id, fileName: 'gross.csv', confirmLast4: '1234',
    start: '2026-05-01', end: '2026-05-31', opening: '0', closing: '7.66',
    content: 'Date,Description,Amount\n2026-05-10,Interest,10.00\n2026-05-11,Charge,-2.34\n' })
  const { lines } = await h.view('reconciliation/' + statement.id)
  await adopt({ ...heldPolicy(), rules: [{ id: 'review', class: '*', do: 'review' }] })
  const match = await call('match.record', { bankLineIds: lines.map(l => l.id), journalLineIds: [],
    create: [{ type: 'income', accountId: acct['4000'], amount: '10' }, { type: 'fee', accountId: acct['6400'], amount: '2.34' }] })
  const statementId = statement.id
  const complete = await call('reconciliation.complete', { statementId })
  const undo = await call('reconciliation.undo', { statementId, reconciliationIds: [complete.result.structuredContent.id], reason: 'Check proof' })
  const unlink = await call('match.undo', { id: match.result.structuredContent.id, reason: 'Correct coding' })
  const dashboard = await owner(h, '/agents')
  for (const { result } of [match, complete, undo, unlink]) {
    assert.equal(result.isError, false)
    const id = result._meta['com.runeditrun/review'].id
    checkAmount(row(dashboard, 'review', id), { currency: 'USD', measure: 1234 })
  }
}

export async function commitmentDisplay(t, currency) {
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry })
  await checkDoorSchema(h.db)
  await pair()
  await adopt({ ...heldPolicy(), rules: [{ id: 'review', class: '*', do: 'review' }] })
  await h.command('entity.save', { legalName: 'Synthetic books', entityType: 'other', state: '', currency,
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await h.command('chart.start', {})
  const { accounts } = await h.view('state')
  const acct = Object.fromEntries(accounts.map(a => [a.code, a.id]))
  const call = async (name, args) => (await mcp('tools/call', { name: 'pantry.' + name, arguments: { ...args, idempotency_key: name } })).value
  const period = '2026-03'
  const { result } = await call('journal.record', { date: period + '-12', memo: 'Correct expense coding',
    lines: [{ accountId: acct['6400'], debit: '12.34' }, { accountId: acct['6200'], credit: '12.34' }] })
  const reviewId = result._meta['com.runeditrun/review'].id
  const facts = { measure: 1234, currency, counterparty: 'internal' }
  const { reviews } = await owner(h, '/agents/api/reviews')
  const review = reviews.find(r => r.id === reviewId)
  assert.deepEqual(review.classes.find(c => c.class === 'commitment').facts, facts)
  assert.ok(review.summary.items.includes(`Total of each side: ${currency} 12.34`))
  assert.deepEqual(JSON.parse(await h.db.prepare('SELECT classes FROM agent_door_usage WHERE decision_id=?')
    .bind(review.decision_id).first('classes')), review.classes)

  const { tasks } = await h.command('close.tasks', { period })
  for (const { id, revision } of tasks) await h.command('close.task', { id, revision, done: true, note: 'Reviewed expense coding' })
  await adopt(heldPolicy())
  const lock = () => call('period.lock', { period })
  const pending = (await lock()).result._meta['com.runeditrun/error']
  assert.equal(pending.code, 'approval_required')
  const { id } = pending.approval
  const path = '/agents/api/approvals/' + id
  const { approval } = await owner(h, path)
  const before = await evidence(h)
  await h.restart()
  checkAmount(row(await owner(h, '/agents'), 'review', reviewId), facts)
  assert.deepEqual((await owner(h, '/agents/api/reviews')).reviews, reviews)
  await checkApprovalDisplay(h, id, facts)
  assert.deepEqual(await evidence(h), before)

  assert.equal((await h.view('close/' + period)).ready, true)
  const { revision, summary_sha256 } = approval
  assert.equal((await owner(h, path + '/approve', { revision, summary_sha256 })).approval.state, 'executed')
  assert.equal((await h.view('close/' + period)).status, 'locked')
  const replay = (await lock()).result.structuredContent
  assert.equal(replay.id, period)
  assert.deepEqual((await lock()).result.structuredContent, replay)
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_audit WHERE action='period.lock'").first('n'), 1)
  assert.equal((await owner(h, '/agents/api/reviews/' + reviewId + '/reviewed', {})).review.state, 'reviewed')
  if (currency === 'CAD') await historicalReviews(h, reviewId)
  if (currency === 'USD') await grossReconciliation(h, acct, call, adopt)
  assert.deepEqual(h.mail, [])
}
