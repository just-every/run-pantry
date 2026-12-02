import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { books, harness } from './harness.mjs'
import { saveHostedArchive } from './hosted-restore-journey.mjs'

const entry = 'tests/api/first-run-worker.ts'
const sending = h => h.db.prepare('SELECT reply_to, time_zone, revision FROM pt_sending WHERE id = 1').first()
const entity = {
  legalName: 'Alder Studio LLC', entityType: 'other', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01',
}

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

test('company setup preserves sending defaults on existing books', async t => {
  const h = await harness({ entry, bindings: { RER_DEMO: '1' } })
  t.after(() => h.close())
  await books(h)
  const initial = await sending(h)
  assert.equal((await h.send('/test/first-run', { email: 'billing@example.test', timeZone: 'America/Denver' })).status, 204)
  assert.deepEqual(await sending(h), initial)
  assert.equal(await h.db.prepare("SELECT 1 FROM pt_audit WHERE action = 'sending.first-run'").first(), null)
})

test('a company archive carries sending settings without depending on installer bookkeeping', async t => {
  const h = await harness({ entry })
  t.after(() => h.close())
  const dir = await mkdtemp(join(tmpdir(), 'pantry-company-archive-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const receipt = await saveHostedArchive(h.db, join(dir, 'books.rer'), await h.bucket('PANTRY_DOCUMENTS'))
  assert.deepEqual(receipt.tables.find(table => table.name === 'pt_sending'), { name: 'pt_sending', count: 1 })
  assert.ok(receipt.exclusions.tables.includes('rer_first_run'))
})

test('creating books through the API uses the supported company currency when omitted', async t => {
  const h = await harness({ company: { name: entity.legalName, currency: 'CAD' } })
  t.after(() => h.close())
  const initial = await h.view('state')
  assert.equal(initial.settings.entity, null)
  assert.equal(initial.settings.accountingPrefill.currency, 'CAD')
  const saved = await h.command('entity.save', entity)
  assert.equal(saved.currency, 'CAD')
})

test('an unsupported company currency requires an explicit supported choice', async t => {
  const h = await harness({ company: { name: entity.legalName, currency: 'JPY' } })
  t.after(() => h.close())
  assert.equal((await h.view('state')).settings.accountingPrefill.unsupportedCurrency, 'JPY')
  await h.command('entity.save', entity, h.owner, 400)
  assert.equal((await h.view('state')).settings.entity, null)
  const saved = await h.command('entity.save', { ...entity, currency: 'CAD' })
  assert.equal(saved.currency, 'CAD')
})

test('the owner can switch back to the installed invoice time zone', async t => {
  const timeZone = 'America/Toronto'
  const h = await harness({ entry, company: { timeZone } })
  t.after(() => h.close())
  const initial = await sending(h)
  assert.equal(initial.time_zone, timeZone)
  const reminderDays = '-3,0,7'
  await h.command('sending.save', { revision: initial.revision, reminderDays, timeZone: 'America/New_York' })
  const { sending: view } = await h.view('invoicing')
  assert.ok(view.zones.includes(timeZone))
  await h.command('sending.save', { revision: view.revision, reminderDays, timeZone })
  assert.equal((await sending(h)).time_zone, timeZone)
})
