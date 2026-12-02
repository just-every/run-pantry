import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'

const entry = 'tests/api/first-run-worker.ts'
const sending = h => h.db.prepare('SELECT reply_to, time_zone, revision FROM pt_sending WHERE id = 1').first()

test('company setup seeds invoice settings once and preserves the owner’s later changes', async t => {
  const h = await harness({ entry })
  t.after(() => h.close())
  const initial = await sending(h)
  assert.equal(initial.reply_to, 'billing@example.test')
  assert.equal(initial.time_zone, 'America/Los_Angeles')
  const retry = { email: 'other@example.test', timeZone: 'America/Denver' }
  assert.equal((await h.send('/test/first-run', retry)).status, 204)
  assert.deepEqual(await sending(h), initial)

  await h.command('sending.save', { revision: initial.revision, reminderDays: '-3,0,7', timeZone: 'America/Chicago', replyTo: 'private@example.test' })
  const edited = await sending(h)
  assert.equal((await h.send('/test/first-run', retry)).status, 204)
  assert.deepEqual(await sending(h), edited)
  const { results } = await h.db.prepare("SELECT actor_kind, actor_email, subject_revision FROM pt_audit WHERE action = 'sending.first-run'").all()
  assert.deepEqual(results, [{ actor_kind: 'system', actor_email: 'pantry:installer', subject_revision: initial.revision }])
  assert.equal(h.mail.length, 0)
})

test('the first-run hook leaves demo invoice settings alone', async t => {
  const h = await harness({ entry, bindings: { RER_DEMO: '1' } })
  t.after(() => h.close())
  assert.deepEqual(await sending(h), { reply_to: '', time_zone: 'America/New_York', revision: 'initial' })
})
