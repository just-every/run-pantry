// Run with the previous built Worker entry as the only argument. Both builds
// use the same migrations. The previous writer creates the historical overlap.
import assert from 'node:assert/strict'
import test from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { measured } from './agent-evidence.mjs'
import { withheld } from './agent-wire.mjs'
import { approvalPolicy, decide, result } from './close-routine.mjs'
import { august, books, end, evidence, july, june } from './mcp-allocation-lab.mjs'
import { decision } from './mcp-receivables.mjs'

const previous = process.argv[2]
assert.ok(previous, 'Supply the previous built Worker entry')
const candidate = 'dist/server/index.js'

async function ledger(h) {
  const tables = ['pt_journal_entries', 'pt_journal_lines', 'pt_invoices', 'pt_bills',
    'pt_payments', 'pt_allocations', 'pt_approvals', 'pt_audit']
  return Promise.all(tables.map(async table =>
    (await h.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results))
}

for (const report of ['payables', 'receivables']) {
  test('PAN-12 retained ' + report + ' expose the limits of a code rollback', async t => {
    const { h, post, pay, reverse, check, call, grant, adopt } =
      await books({ entry: previous, after: fn => t.after(fn) }, report)
    const future = await post(july, end, '2.87')
    await pay(june, '2.87', future)
    const target = await post(july, '2026-07-05', '27.63')
    await reverse(await pay('2026-07-06', '27.63', target))
    await pay('2026-07-07', '27.63', target)
    const saved = await ledger(h)
    const unchanged = async () => assert.ok(isDeepStrictEqual(await ledger(h), saved), 'Retained financial records changed')
    const native = day => h.view('reports/' + report + '?to=' + day)
    const closeAgrees = async () => (await h.view('close/2026-07')).checks.find(c => c.key === 'subledgers').ok
    const advance = await native(june), overlap = await native(end)
    assert.deepEqual([advance.unapplied, advance.subledger, advance.control.balance, advance.agrees], [0, 0, -287, false])
    assert.deepEqual([overlap.itemsTotal, overlap.control.balance, overlap.agrees], [-2763, -2763, true])
    assert.equal(await closeAgrees(), true)

    await h.restart({ entry: candidate })
    await check(june, [0, 287, 0, -287])
    const { signed } = await check(end, [-2763, 0, 0, -2763],
      { overappliedItems: 1, overdrawnSources: 0, unsupportedApplications: 0 })
    assert.deepEqual([signed.unaged, signed.current, signed.overdue], [-2763, 0, 0])
    assert.equal(await closeAgrees(), false)
    await check(august, [0, 0, 0, 0])
    await unchanged()

    // The negative item counts for policy. Its existence and measure stay
    // private until an authorized read returns the approved evidence.
    const args = { asOf: end }
    await adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] })
    const denied = await call(args)
    withheld(denied, 'policy_blocked')
    await measured(h, denied, 'deny', 'blocked', 2, {})
    await adopt(approvalPolicy())
    const held = await call(args)
    withheld(held, 'approval_required')
    await measured(h, held, 'all', 'approval', 2, {})
    for (const r of [denied, held]) assert.doesNotMatch(JSON.stringify(r.value), /allocationExceptions|unaged/)
    const approved = await decide(h, held, 'approve')
    assert.equal(approved.state, 'executed')
    const collect = () => call(args, grant, held.value.result.requestState)
    const receipt = r => r.value.result._meta['com.runeditrun/receipt']
    const first = await collect()
    assert.deepEqual(result(first), signed)
    assert.deepEqual(decision(first).classes[0].facts, { measure: 2 })
    assert.ok(receipt(first).id)
    assert.equal(receipt(first).approval_id, approved.id)
    assert.equal(receipt(first).decision_id, approved.decision_id)

    // Stop the candidate. Inspect native reports only on the old build.
    // Do not migrate, replay an instruction or change the stored dates.
    await h.restart({ entry: previous })
    assert.deepEqual(await native(june), advance)
    assert.deepEqual(await native(end), overlap)
    assert.equal(await closeAgrees(), true)
    await unchanged()
    await h.restart({ entry: candidate })
    const again = await collect()
    assert.deepEqual(result(again), signed)
    assert.deepEqual(receipt(again), receipt(first))
    assert.equal(await closeAgrees(), false)
    await unchanged()
    assert.equal((await evidence(h)).notifications, 0)
    assert.deepEqual(h.mail, [])
  })
}
