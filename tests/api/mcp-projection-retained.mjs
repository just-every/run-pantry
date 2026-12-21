// Build the allocation-dates parent separately and supply its Worker entry.
// Reuse the same migrated store and origin, with one Worker at a time.
import assert from 'node:assert/strict'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { revocable } from './agent-evidence.mjs'
import { withheld } from './agent-wire.mjs'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { act, activity, args, lab, name, scope, seed } from './mcp-cash-projection.mjs'
import { eraseBuyer } from './mcp-projection-authority.mjs'

const parent = process.argv[2]
assert.ok(parent, 'Supply the built allocation-dates Worker entry')
const candidate = 'dist/server/index.js'

test('CASH-001 undo removes the projection on retained books and preserves withdrawn authority', async t => {
  const installation = await lab({ entry: candidate, after: fn => t.after(fn) })
  const { h, call, grant, mcp, adopt } = installation
  const records = await seed(h)
  await records.schedule('2027-03-17')
  await eraseBuyer(h, records)
  const native = () => h.view('cash-planner?asOf=' + args.asOf)
  const before = await native()
  const summary = result(await call())
  assert.deepEqual([summary.firstShortfallWeek, summary.firstShortfallClosing], ['2027-03-15', -1999])
  assert.deepEqual(summary.weeks.map(w => w.closing), before.weeks.map(w => w.closing))

  await adopt(approvalPolicy())
  const token = await revocable(installation, { act, scope })
  const pending = await call(args, token.grant)
  withheld(pending, 'approval_required')
  const approved = await call()
  withheld(approved, 'approval_required')
  const execution = await decide(h, approved, 'approve')
  assert.equal(execution.state, 'executed')
  const retrieve = () => call(args, grant, approved.value.result.requestState)
  const receipt = r => r.value.result._meta['com.runeditrun/receipt']
  const original = await retrieve()
  assert.deepEqual(result(original), summary)
  assert.equal(receipt(original).approval_id, execution.id)
  await token.retire()
  const retired = () => call(args, grant, pending.value.result.requestState)
  withheld(await retired(), 'approval_authority_lost')

  const tables = ['pt_journal_entries', 'pt_journal_lines', 'pt_allocations', 'pt_payments', 'pt_invoices',
    'pt_bills', 'pt_bank_accounts', 'pt_audit', 'pt_erasure_journal', 'agent_door_access_revocations',
    'agent_door_usage', 'agent_door_approvals', 'agent_door_audit']
  const read = async table => (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results
  const saved = new Map()
  for (const table of tables) saved.set(table, await read(table))
  for (const table of ['pt_erasure_journal', 'agent_door_access_revocations', 'agent_door_approvals', 'agent_door_usage'])
    assert.ok(saved.get(table).length)
  async function unchanged() {
    for (const [table, expected] of saved) {
      const rows = await read(table)
      // New polls add audit rows. Every prior decision must survive verbatim.
      assert.ok(isDeepStrictEqual(table === 'agent_door_audit' ? rows.slice(0, expected.length) : rows, expected), table)
    }
    assert.deepEqual(await native(), before)
    await activity(h)
  }

  await h.restart({ entry: parent })
  await unchanged()
  const tools = async () => (await mcp('tools/list', {}, grant)).value.result.tools.map(t => t.name)
  assert.deepEqual(await tools(), [])
  for (const response of [await call(), await retrieve()]) {
    assert.equal(response.status, 400)
    withheld(response, 'tool_not_found')
  }
  assert.equal((await call(args, token.grant)).status, 401)
  await unchanged()

  await h.restart({ entry: candidate })
  assert.deepEqual(await tools(), [name])
  const again = await retrieve()
  assert.deepEqual(result(again), summary)
  assert.deepEqual(receipt(again), receipt(original))
  assert.equal((await call(args, token.grant)).status, 401)
  withheld(await retired(), 'approval_authority_lost')
  await unchanged()
})
