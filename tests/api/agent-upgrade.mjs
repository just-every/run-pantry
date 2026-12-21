// Build the signed parent and this release separately with their own frozen pins.
// git worktree add --detach ../previous v0.3.18
// (cd ../previous && pnpm install --frozen-lockfile && pnpm run build:app)
// pnpm install --frozen-lockfile && pnpm run build:app
// node node_modules/@runeditrun/rer/cli/agent-door.mjs .
// node tests/api/agent-upgrade.mjs ../previous/dist/server/index.js
// node tests/restore/business-authority.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { packetWithdrawal } from './agent-withdrawal.mjs'
import { agingWire, approvalEvents, withheld } from './agent-wire.mjs'
import { heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { checkDoorSchema } from './agent-schema.mjs'
import { books } from './harness.mjs'
import { approvalPolicy, decide, error, result } from './close-routine.mjs'
import { approval, owner, relay, revocable } from './agent-evidence.mjs'

const entry = 'dist/server/index.js'
const previous = process.argv[2]
assert.ok(previous, 'Supply the built pre-migration Worker entry')
const rows = async (h, table) => (await h.db.prepare('SELECT rowid AS position,* FROM ' + table + ' ORDER BY rowid').all()).results
const columns = async h => (await h.db.prepare('PRAGMA table_info(agent_door_reviews)').all()).results.map(c => c.name)
const retained = ['agent_door_audit', 'agent_door_usage', 'agent_door_events', 'agent_door_access_revocations',
  'agent_door_replay_aliases', 'pt_audit', 'pt_journal_entries', 'pt_journal_lines']
const snapshot = async h => Object.fromEntries(await Promise.all(retained.map(async table => [table, await rows(h, table)])))

test('Drain the prior writer, migrate retained decisions, then undo code without undoing the books', async t => {
  const installation = await businessInstallation(t, { entry: previous, throughMigration: '0132_agent_access_revocations.sql' })
  const { h, pair, adopt, mcp } = installation
  const oldColumns = ['id', 'state', 'saved', 'marked_by', 'marked_at']
  assert.deepEqual(await columns(h), oldColumns)
  await pair()
  await adopt(heldPolicy())
  const { acct } = await books(h)
  const post = (key, bearer) => mcp('tools/call', { name: 'pantry.journal.record', arguments: {
    date: '2026-06-12', memo: 'Synthetic adjustment', idempotency_key: key, lines: [
      { accountId: acct['6400'], debit: '12.34' }, { accountId: acct['6200'], credit: '12.34' },
    ],
  } }, bearer)
  const retired = await revocable(installation)
  await retired.retire()
  assert.equal((await post('dead', retired.grant)).status, 401)
  const reviewed = await mcp('tools/call', { name: 'pantry.setup.status', arguments: {} })
  const reviewId = reviewed.value.result._meta['com.runeditrun/review'].id
  const mark = 'reviews/' + reviewId + '/reviewed'
  assert.equal((await owner(h, mark, {})).review.state, 'reviewed')
  const reviews = await rows(h, 'agent_door_reviews')
  assert.equal(reviews.length, 1)
  // A read retry would do new native work, even after the previous approval
  // succeeded. Neither the old permission nor a new token can supply its binding.
  await adopt(approvalPolicy())
  const read = requestState => mcp('tools/call', { name: 'pantry.setup.status', arguments: {}, requestState })
  const unboundRead = await read(), priorRead = await read()
  assert.equal(error(unboundRead).code, 'approval_required')
  assert.equal((await decide(h, priorRead, 'approve')).state, 'executed')
  assert.deepEqual(result(await read(priorRead.value.result.requestState)), result(reviewed))
  const done = await post('done')
  assert.equal((await decide(h, done, 'approve')).state, 'executed')
  const receipt = result(await post('done'))
  assert.ok(receipt.id)
  const holds = {}
  for (const key of ['pending', 'pre-source', 'in-flight', 'local']) {
    const r = await post(key)
    assert.equal(error(r).code, 'approval_required')
    assert.equal(r.value.result._meta['com.runeditrun/decision'].classes.find(c => c.class === 'commitment').facts.measure, 1234)
    holds[key] = await approval(h, r)
  }
  // Historical shapes not produced by this writer. Preserve the original
  // claim, evidence and marks, including a drained execution with no result.
  await h.db.batch([
    h.db.prepare("UPDATE agent_door_approvals SET saved=json_remove(saved,'$.principal.source') WHERE id=?").bind(holds['pre-source'].id),
    h.db.prepare("UPDATE agent_door_approvals SET state='executing' WHERE id=?").bind(holds['in-flight'].id),
    h.db.prepare("UPDATE agent_door_approvals SET saved=json_set(saved,'$.principal.source','local') WHERE id=?").bind(holds.local.id),
  ])
  const before = await snapshot(h)
  const approvals = await rows(h, 'agent_door_approvals')
  const calls = await rows(h, 'agent_door_calls')
  assert.equal(before.pt_journal_entries.length, 1)
  assert.equal(before.agent_door_access_revocations.length, 1)
  assert.ok(before.agent_door_usage.length > 0)
  await h.restart({ entry, migrateRemaining: true })
  await checkDoorSchema(h.db)
  for (const invalid of [-1, 0.5, 9007199254740992]) {
    await assert.rejects(h.db.prepare('UPDATE agent_door_reviews SET version=? WHERE id=?').bind(invalid, reviewId).run(), /CHECK constraint failed/)
  }
  assert.deepEqual(await rows(h, 'agent_door_reviews'), reviews.map(row => ({ ...row, version: 0 })))
  assert.deepEqual(await snapshot(h), before)
  await approvalEvents(installation, error(done).approval.id)
  const migrated = await rows(h, 'agent_door_approvals')
  assert.equal(migrated.length, approvals.length)
  for (const old of approvals) {
    const row = migrated.find(item => item.id === old.id)
    if (old.id === holds['in-flight'].id) assert.deepEqual(row, { ...old, state: 'uncertain' })
    else if (old.state === 'executed' || old.id === holds.local.id) assert.deepEqual(row, old)
    else {
      assert.equal(row.state, 'refused')
      assert.equal(JSON.parse(row.result).code, 'approval_unbound')
      assert.deepEqual(JSON.parse(row.saved), { ...JSON.parse(old.saved), withdrawn: 'approval_unbound' })
      assert.equal(row.approvals, old.approvals)
    }
  }
  const after = await rows(h, 'agent_door_calls')
  assert.equal(after.length, calls.length)
  for (const old of calls) {
    const row = after.find(item => item.decision_id === old.decision_id)
    if (['pending', 'pre-source'].includes(old.key)) {
      assert.equal(row.state, 'refused')
      assert.equal(JSON.parse(row.outcome).code, 'approval_unbound')
      assert.ok(row.expires_at > Date.now())
    } else assert.deepEqual(row, old)
  }
  for (const key of ['pending', 'pre-source', 'in-flight']) {
    const { id, revision, summary_sha256 } = holds[key]
    const state = (await owner(h, 'approvals/' + id + '/approve', { revision, summary_sha256 })).approval.state
    assert.equal(state, key === 'in-flight' ? 'uncertain' : 'refused')
    assert.equal(error(await post(key)).code, key === 'in-flight' ? 'approval_uncertain' : 'approval_unbound')
  }
  assert.equal((await post('dead', retired.grant)).status, 401)
  assert.deepEqual(result(await post('done')), receipt)
  for (const previous of [unboundRead, priorRead]) {
    withheld(await read(previous.value.result.requestState), 'approval_unbound')
  }
  assert.equal((await owner(h, mark, {})).review.version, 1)
  assert.equal((await owner(h, mark, {})).review.version, 2)
  const decisions = await relay(installation)
  assert.equal(decisions.find(row => row.id === holds.pending.decision_id).approval.state, 'refused')
  assert.deepEqual(await rows(h, 'pt_journal_entries'), before.pt_journal_entries)
  assert.deepEqual(await rows(h, 'pt_journal_lines'), before.pt_journal_lines)
  assert.deepEqual(await rows(h, 'pt_audit'), before.pt_audit)
  assert.deepEqual(await rows(h, 'agent_door_usage'), before.agent_door_usage)
  // Code-only undo. Do not admit the old Business, approval or review writer.
  const tables = [...retained, 'agent_door_reviews', 'agent_door_approvals', 'agent_door_calls', 'agent_door_state']
  const dump = () => Promise.all(tables.map(table => rows(h, table)))
  const committed = await dump()
  await h.restart({ entry: previous })
  assert.ok((await h.view('journal')).entries.some(row => row.id === receipt.id))
  assert.deepEqual(await dump(), committed)
  await h.restart({ entry })
  assert.deepEqual(await dump(), committed)
  assert.deepEqual(result(await post('done')), receipt)
  assert.deepEqual(await rows(h, 'pt_journal_entries'), before.pt_journal_entries)
  assert.deepEqual(h.mail, [])
})

test('Withhold different report counts through holds, denials, events and retries', t =>
  agingWire({ entry, after: fn => t.after(fn) }))

test('Commit close packet checks and saved authority together through retirement, expiry and Stop', t =>
  packetWithdrawal({ entry, after: fn => t.after(fn) }))
