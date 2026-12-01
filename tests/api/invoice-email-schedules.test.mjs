import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, harness } from './harness.mjs'

test('INVOICE-002 staff schedule or cancel an invoice email in the business time zone', async t => {
  const h = await harness({ clock: '2026-03-07T18:00:00Z' })
  t.after(() => h.close())
  const { acct } = await books(h)
  const { sending } = await h.view('invoicing')
  const timeZone = 'America/New_York'
  await h.command('sending.save', { revision: sending.revision, reminderDays: '0', remindersOn: false, timeZone })
  const sales = await h.member('sales@example.test', 'sales')
  const payables = await h.member('payables@example.test', 'payables-clerk')
  const viewer = await h.member('viewer@example.test', 'viewer')
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio', email: 'billing@cedar.example' })
  async function draft() {
    return h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-03-07',
      lines: [{ description: 'Design services', quantity: '1', rate: '100.00', accountId: acct['4000'], taxCode: 'exempt' }] })
  }
  async function issue() {
    const inv = await draft()
    await h.command('invoice.approve', { id: inv.id, revision: inv.revision })
    return h.command('invoice.issue', { id: inv.id })
  }
  const [send, cancel, unissued] = [await issue(), await issue(), await draft()]
  const localTime = '2026-03-08T08:00'
  const request = { id: send.id, localTime, timeZone }
  const schedule = (body, cookie = sales, status = 200) => h.command('invoice.schedule-email', body, cookie, status)
  const cancelSchedule = (id, scheduleId, cookie = sales, status = 200) => h.command('invoice.cancel-email', { id, scheduleId }, cookie, status)
  const state = async id => at((await h.view('sales', sales)).emailSchedules, s => s.id === id)

  await schedule(request, '', 401)
  await schedule(request, viewer, 403)
  await schedule({ ...request, id: unissued.id }, sales, 409)
  await schedule({ ...request, localTime: '2026-03-08T02:30' }, sales, 400)
  await schedule({ ...request, localTime: '2026-11-01T01:30' }, sales, 400)
  await schedule({ ...request, localTime: '2026-03-07T08:00' }, sales, 400)
  await schedule({ ...request, timeZone: 'America/Chicago' }, sales, 409)
  const scheduled = await schedule(request)
  assert.equal(scheduled.sendAt, '2026-03-08T12:00:00.000Z', '8 a.m. falls after the spring clock change')
  assert.deepEqual((await h.view('sales', payables)).emailSchedules, [])
  const saved = await state(scheduled.id)
  assert.deepEqual([saved.status, saved.local_time, saved.time_zone, saved.recipients], ['scheduled', localTime, timeZone, ['billing@cedar.example']])
  await schedule(request, sales, 409)
  const cancelled = await schedule({ ...request, id: cancel.id, to: 'cancelled@example.test' })
  await cancelSchedule(send.id, cancelled.id, sales, 409)
  await cancelSchedule(cancel.id, cancelled.id, viewer, 403)
  await cancelSchedule(cancel.id, cancelled.id)
  assert.equal((await state(cancelled.id)).status, 'cancelled')
  const current = (await h.view('invoicing')).sending
  await h.command('sending.save', { revision: current.revision, reminderDays: '0', remindersOn: false, timeZone: 'America/Chicago' })

  const countBefore = h.mail.length
  const tick = (time, cron = '* * * * *') => h.cron(Date.parse(time), cron)
  assert.equal((await tick('2026-03-08T11:59:00Z')).outcome, 'ok')
  assert.equal(h.mail.length, countBefore)
  const due = '2026-03-08T12:00:00Z'
  for (const result of await Promise.all([tick(due), tick(due, '*/30 * * * *')])) assert.equal(result.outcome, 'ok')
  assert.equal(h.mail.length - countBefore, 1, 'the saved time zone determines the send time')
  assert.equal((await tick('2026-03-08T12:01:00Z')).outcome, 'ok')
  assert.equal(h.mail.length - countBefore, 1)
  const message = h.mail.at(-1)
  assert.deepEqual(message.to, ['billing@cedar.example'])
  assert.equal(message.attachments[0].filename, `${send.number}.pdf`)
  const link = new URL(message.text.match(/http:\/\/[^\s]+\/i\/\S+/)[0])
  assert.equal((await h.send(link.pathname)).status, 200)
  assert.equal((await state(scheduled.id)).status, 'accepted')
  assert.equal((await state(cancelled.id)).status, 'cancelled')
  const delivery = at((await h.view('sales')).deliveries, d => d.invoice_id === send.id)
  assert.equal(delivery.status, 'accepted')
  assert.equal(delivery.schedule_id, scheduled.id)
  assert.ok(!(await h.view('sales')).deliveries.some(d => d.invoice_id === cancel.id))

  const erasedRecipient = await schedule({ id: cancel.id, localTime: '2026-03-09T08:00', to: 'departed@cedar.example' })
  const former = await h.command('contact.save', { kind: 'customer', name: 'Other Studio',
    contacts: [{ name: 'Former buyer', email: 'departed@cedar.example', roles: ['primary'] }] })
  const subject = { kind: 'contact-person', id: former.id, personIndex: 0 }
  const preview = await h.command('erasure.preview', subject)
  await h.command('erasure.execute', { ...subject, fingerprint: preview.fingerprint, confirm: 'ERASE',
    requester: 'privacy@example.test', channel: 'email', reason: 'Remove former contact' })
  const erasedSchedule = await state(erasedRecipient.id)
  assert.equal(erasedSchedule.status, 'cancelled')
  assert.deepEqual(erasedSchedule.recipients, ['[erased]'])
  assert.equal((await tick('2026-03-09T13:00:00Z')).outcome, 'ok')
  assert.equal(h.mail.length - countBefore, 1)
})
