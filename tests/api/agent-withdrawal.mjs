import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { accessToken, seconds } from '../../src/modules/agent-door/conformance/crypto.mjs'
import policy from '../../src/pantry/archive-policy.mjs'
import { expireBusinessApprovals } from '../../src/pantry/agent-door/maintenance.ts'
import { packetBook } from './close-packet.mjs'
import { approvalPolicy, decide, error, result } from './close-routine.mjs'
import { approval, owner, relay, revocable } from './agent-evidence.mjs'
import { withheld } from './agent-wire.mjs'

export async function packetWithdrawal(t) {
  const book = await packetBook(t)
  const { h, company, share, read, write, check, audit, close, adopt, pair, act, grant, broad } = book
  const scope = 'close:packet'
  await share()
  const [first, second] = result(await read()).findings
  const original = await close()
  // Commit retirement with the immediate call claim, after admission and
  // before the native batch. Only the exact token is withdrawn.
  const deadline = seconds() + 300
  const immediate = await accessToken(company, { act, scope, jti: 'immediate', exp: deadline })
  await h.db.prepare(`CREATE TRIGGER retire_immediate AFTER INSERT ON agent_door_calls
    WHEN NEW.key='immediate'
    BEGIN INSERT INTO agent_door_access_revocations
      SELECT json_extract(envelope,'$.iss'),json_extract(envelope,'$.aud'),
        json_extract(envelope,'$.business'),json_extract(envelope,'$.sub'),'immediate',${deadline}
        FROM agent_door_state WHERE id=1; END`).run()
  const refused = await write(check(first), 'immediate', immediate)
  await h.db.prepare('DROP TRIGGER retire_immediate').run()
  withheld(refused, 'books_conflict')
  assert.equal((await read({}, immediate)).status, 401)
  assert.deepEqual((await close()).tasks, original.tasks)
  assert.deepEqual(await audit(), [])

  await adopt(approvalPolicy())
  const saved = async r => h.db.prepare('SELECT * FROM agent_door_approvals WHERE id=?').bind(error(r).approval.id).first()
  const hold = async (key, bearer = grant, item = first) => {
    const r = await write(check(item), key, bearer)
    withheld(r, 'approval_required')
    assert.deepEqual(r.value.result._meta['com.runeditrun/decision'].classes, [{ class: 'standard', rule: 'all', do: 'approval', facts: {} }])
    const row = await saved(r)
    const authority = JSON.parse(row.saved).businessAuthority
    assert.equal(authority.subject, company.person.sub)
    assert.ok(authority.tokenId)
    assert.equal(row.saved.includes(bearer), false)
    const copy = policy.exportRow('agent_door_approvals', row)
    assert.equal(copy.state, 'expired')
    assert.equal(Object.hasOwn(JSON.parse(copy.saved), 'businessAuthority'), false)
    assert.deepEqual(policy.importRow('agent_door_approvals', copy), copy)
    assert.throws(() => policy.importRow('agent_door_approvals', row), /private_agent_authority/)
    return r
  }
  const closed = async (r, code) => {
    const view = await approval(h, r)
    assert.deepEqual([view.state, view.code, view.approvals], ['refused', code, []])
    assert.deepEqual(await decide(h, r, 'approve'), view)
    const row = await saved(r)
    assert.equal(JSON.parse(row.saved).withdrawn, code)
    assert.equal(Object.hasOwn(JSON.parse(row.saved), 'businessAuthority'), false)
    const page = await h.send('/agents/approvals/' + view.id, undefined, { cookie: h.owner })
    assert.equal(page.status, 200)
    assert.doesNotMatch(page.value, /data-approval-action|businessAuthority|tokenId/)
  }

  const old = await revocable(book, { act, scope })
  const lost = await hold('retired', old.grant)
  const survivor = await hold('other-token')
  await old.retire()
  await h.restart()
  await closed(lost, 'approval_authority_lost')
  assert.equal((await read({}, old.grant)).status, 401)
  withheld(await write(check(first), 'retired'), 'approval_authority_lost')
  assert.equal((await approval(h, survivor)).state, 'pending')

  // Keep the revision and scopes. Resume cannot re-open a withdrawn hold.
  const revision = company.revision
  await adopt(approvalPolicy(), { revision, paused: true })
  await adopt(approvalPolicy(), { revision })
  await closed(survivor, 'approval_authority_lost')
  withheld(await write(check(first), 'other-token'), 'approval_authority_lost')

  // Hold the real decision lease so a fast Worker cannot finish before the
  // signed retirement reaches the executing claim. Release only our lease.
  const active = await revocable(book, { act, scope })
  const busy = await hold('running', active.grant)
  const lease = await h.db.prepare(`UPDATE agent_door_state SET decision_lock='competing', decision_until=?
    WHERE id=1 AND decision_lock IS NULL`).bind(Date.now() + 30000).run()
  assert.equal(lease.meta.changes, 1)
  const [interrupted] = await Promise.all([decide(h, busy, 'approve'), (async () => {
    for (let i = 0; i < 200; i++) {
      const row = await saved(busy)
      if (row.state === 'executing') {
        await active.retire()
        const running = await saved(busy)
        assert.equal(running.state, 'executing')
        assert.equal(JSON.parse(running.saved).withdrawn, 'approval_authority_lost')
        const release = await h.db.prepare(`UPDATE agent_door_state SET decision_lock=NULL, decision_until=NULL
          WHERE id=1 AND decision_lock='competing'`).run()
        assert.equal(release.meta.changes, 1)
        return
      }
      assert.equal(row.state, 'pending')
      await delay(5)
    }
    assert.fail('Owner claim never reached execution')
  })()])
  assert.deepEqual([interrupted.state, interrupted.code], ['refused', 'approval_authority_lost'])
  assert.equal(JSON.parse((await saved(busy)).saved).nativeCommitted, undefined)
  withheld(await write(check(first), 'running'), 'approval_authority_lost')

  // Arrange a grant change just after the marker, in the same D1 transaction.
  // The native guard must affect zero rows. Even that grant change rolls back.
  const stale = await hold('zero')
  await h.db.prepare(`CREATE TRIGGER change_grant AFTER UPDATE OF saved ON agent_door_approvals
    WHEN json_extract(NEW.saved,'$.nativeCommitted')=1 AND NEW.state='executing'
    BEGIN UPDATE agent_door_agents SET revoked=1 WHERE id=json_extract(NEW.saved,'$.principal.agent.id'); END`).run()
  const conflict = await decide(h, stale, 'approve')
  await h.db.prepare('DROP TRIGGER change_grant').run()
  assert.deepEqual([conflict.state, conflict.code], ['refused', 'conflict'])
  assert.equal(JSON.parse((await saved(stale)).saved).nativeCommitted, undefined)
  assert.equal(await h.db.prepare('SELECT revoked FROM agent_door_agents WHERE id=?').bind(act.sub).first('revoked'), 0)
  withheld(await write(check(first), 'zero'), 'conflict')

  // The request waits as long as the rule says, past the bearer that asked.
  const exp = seconds() + 10
  const short = await accessToken(company, { scope, act, exp })
  const expires = await hold('deadline', short)
  assert.ok(Date.parse((await approval(h, expires)).expires_at) > (exp + 3000) * 1000, 'the rule waits an hour')
  const allowed = await read({}, short)
  withheld(allowed, 'approval_required')
  assert.equal((await decide(h, allowed, 'approve')).state, 'executed')
  const completedRead = await saved(allowed)
  const kept = JSON.parse(completedRead.saved)
  assert.equal(kept.businessAuthority.exp, exp)
  delete kept.businessAuthority
  await delay(Math.max(0, exp * 1000 - Date.now() + 100))
  await expireBusinessApprovals(h.db)
  assert.equal((await saved(expires)).state, 'pending', 'an expired bearer expires no request')
  assert.deepEqual(await saved(allowed), completedRead)
  // The built Worker has no test clock: bring both saved deadlines up to now.
  for (const id of [(await saved(expires)).id, completedRead.id])
    await h.db.prepare("UPDATE agent_door_approvals SET saved=json_set(saved,'$.expires_at',?) WHERE id=?")
      .bind(new Date().toISOString(), id).run()
  completedRead.saved = (await saved(allowed)).saved
  kept.expires_at = JSON.parse(completedRead.saved).expires_at
  await expireBusinessApprovals(h.db)
  const forgotten = await saved(allowed)
  assert.deepEqual(JSON.parse(forgotten.saved), kept)
  assert.deepEqual(forgotten, { ...completedRead, saved: forgotten.saved })
  assert.equal((await saved(expires)).state, 'expired')
  assert.equal((await decide(h, expires, 'approve', 409)).code, 'approval_expired')
  withheld(await write(check(first), 'deadline'), 'approval_expired')
  assert.equal(Object.hasOwn(JSON.parse((await saved(expires)).saved), 'businessAuthority'), false)
  assert.deepEqual((await close()).tasks, original.tasks)
  assert.deepEqual(await audit(), [])

  const live = await revocable(book, { act, scope })
  const done = await hold('once', live.grant)
  const { id, revision: rev, summary_sha256 } = await approval(h, done)
  // Discard the response. Resolve the original operation after a restart.
  await owner(h, 'approvals/' + id + '/approve', { revision: rev, summary_sha256 })
  await h.restart()
  const committed = await saved(done)
  assert.equal(committed.state, 'executed')
  assert.equal(JSON.parse(committed.saved).nativeCommitted, 1)
  assert.equal(Object.hasOwn(JSON.parse(committed.saved), 'businessAuthority'), false)
  await live.retire()
  const collected = await write(check(first), 'once')
  const receipt = result(collected)
  const originalReceipt = JSON.parse(committed.result).receipt
  assert.ok(originalReceipt.id)
  assert.equal(originalReceipt.approval_id, id)
  const wireReceipt = collected.value.result._meta['com.runeditrun/receipt']
  for (const [name, value] of Object.entries(originalReceipt)) assert.deepEqual(wireReceipt[name], value)
  assert.deepEqual(receipt, { id: first.id, revision: (await close()).tasks.find(t => t.id === first.id).revision, status: 'done' })
  const again = await write(check(first), 'once')
  assert.deepEqual(result(again), receipt)
  assert.deepEqual(again.value.result._meta['com.runeditrun/receipt'], wireReceipt)
  assert.equal((await write(check(first), 'once', broad)).status, 403)
  assert.equal((await audit()).length, 1)
  assert.deepEqual(await saved(done), committed)
  const execution = (await relay(book)).find(row => row.execution_of === JSON.parse(committed.saved).decision_id)
  assert.equal(execution.approval.state, 'executed')

  const stop = await hold('stop', grant, second)
  const before = await saved(stop)
  // A failed native batch rolls withdrawal back along with the stopped bit.
  await assert.rejects(h.db.batch([h.db.prepare('UPDATE bs_settings SET stopped=1 WHERE singleton=1'),
    h.db.prepare('INSERT INTO pt_guard(ok) VALUES(0)')]), /CHECK constraint failed/)
  assert.deepEqual(await saved(stop), before)
  assert.equal((await approval(h, stop)).state, 'pending')
  await pair(true)
  await h.restart()
  await closed(stop, 'sponsor_unavailable')
  assert.equal((await read()).status, 401)
  assert.equal((await write(check(second), 'stop')).status, 401)
  assert.deepEqual(await saved(done), committed)
  assert.equal((await audit()).length, 1)
  assert.equal((await close()).tasks.find(task => task.id === second.id).status, 'open')
  assert.deepEqual(h.mail, [])
}
