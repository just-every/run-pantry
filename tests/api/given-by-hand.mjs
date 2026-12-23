// An invented Irish joiner hands some invoices over at the door. Pantry says it
// will not chase those, wherever an agent looks, until someone records the day
// the customer got them. Then the ordinary reminder schedule holds.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { studio } from './vat-quarter.mjs'

const today = () => new Date().toISOString().slice(0, 10)
const daysAgo = n => new Date(Date.parse(today()) - n * 86400000).toISOString().slice(0, 10)

export async function givenByHand(t) {
  const { h, company, mcp, ask, read, write, refused, acct, contact } = await studio(t, { legalName: 'Boyne Joinery Ltd', currency: 'EUR', taxMethod: 'accrual', timeZone: 'UTC' })
  const customer = await contact('customer', 'Slane House')
  const issue = () => write('invoice.issue', { customerId: customer, issueDate: daysAgo(20), dueDate: daysAgo(8), lines: [{ description: 'Shelves', rate: '400', taxCode: 'exempt', accountId: acct['4000'] }] })
  const evidence = async id => JSON.parse((await mcp('resources/read', { uri: 'pantry://invoice/' + id })).value.result.contents[0].text)
  const aging = async () => (await read('receivables.aging', { asOf: today() })).reminders
  const reminded = async () => (await h.db.prepare("SELECT invoice_id AS id FROM pt_deliveries WHERE kind = 'reminder' ORDER BY at").all()).results.map(r => r.id)
  const settings = async (remindersOn, reminderDays) => h.command('sending.save', { revision: (await h.view('invoicing')).sending.revision, remindersOn, reminderDays, timeZone: 'UTC' })

  // Switched off, the answer says so and names nothing to send.
  await settings(false, '0, 7')
  assert.equal((await issue()).reminders.state, 'off')
  assert.deepEqual([(await aging()).on, (await aging()).notSent], [false, []])
  await settings(true, '0, 7')

  // Switched on, an unsent invoice is silent for the customer and never for the agent.
  const handed = await issue(), waiting = await issue()
  for (const reminders of [handed.reminders, (await evidence(handed.id)).reminders]) {
    assert.equal(reminders.state, 'not_sent')
    assert.match(reminders.next, /No payment reminder.*pantry\.invoice\.send.*pantry\.invoice\.delivered/)
  }
  const before = await aging()
  assert.ok(before.on && before.notSent.length === 3 && before.notSent.includes(handed.id))
  assert.match(before.next, /pantry\.invoice\.send.*pantry\.invoice\.delivered/)
  await h.cron()
  assert.deepEqual(await reminded(), [])

  // The day is recorded once, by a grant of its own, and nothing goes out for it.
  const given = { invoiceId: handed.id, date: daysAgo(19), how: 'Handed over at the door' }, mails = h.mail.length
  assert.equal((await ask('invoice.delivered', { ...given, idempotency_key: 'narrow' }, await accessToken(company, { scope: 'invoices:send' }))).status, 403)
  for (const date of [daysAgo(21), daysAgo(-1)]) assert.match((await refused('invoice.delivered', { ...given, date })).next, /not before its own date/)
  const { reminders: follow, ...recorded } = await write('invoice.delivered', given)
  assert.deepEqual([recorded, follow.state], [{ id: handed.id, number: handed.number, countsAsSentOn: daysAgo(19) }, 'on'])
  assert.match((await refused('invoice.delivered', given)).next, /already follow/)
  assert.match((await refused('invoice.send', { invoiceId: handed.id })).next, /Do not email it/)
  assert.equal(h.mail.length, mails)
  const { results: [kept] } = await h.db.prepare("SELECT actor_kind, detail FROM pt_audit WHERE action = 'invoice.delivered-outside'").all()
  const { date, how } = JSON.parse(kept.detail)
  assert.deepEqual([kept.actor_kind, date, how], ['agent', daysAgo(19), 'Handed over at the door'])

  // From here the schedule is the one a mailed invoice has: the latest step, once.
  assert.equal((await evidence(handed.id)).reminders.state, 'on')
  assert.deepEqual((await aging()).notSent.includes(handed.id), false)
  await h.cron()
  await h.cron()
  assert.deepEqual(await reminded(), [handed.id])
  assert.match(h.mail.at(-1).subject, new RegExp(`Reminder: invoice ${handed.number} .*overdue`))
  // Asked what the customer got, the agent reads both with their evidence and no address. The grant for invoices does not carry it.
  assert.equal((await ask('deliveries.inspect', { invoice: handed.id }, await accessToken(company, { scope: 'invoices:read invoices:send receivables:read' }))).status, 403)
  const got = await read('deliveries.inspect', { invoice: handed.number })
  assert.deepEqual([got.handedOver, got.messages], [{ date: daysAgo(19), how: 'Handed over at the door' }, [{ kind: 'reminder', channel: 'email', on: today(), daysAfterDue: 7, recipient: 1, status: 'accepted' }]])
  assert.doesNotMatch(JSON.stringify(got), /@/)

  // Overdue for so long that no step is sent any more: nothing goes, and every reading says so.
  const old = await write('invoice.issue', { customerId: customer, issueDate: daysAgo(90), dueDate: daysAgo(60), lines: [{ description: 'Stairs', rate: '900', taxCode: 'exempt', accountId: acct['4000'] }] })
  assert.equal((await write('invoice.delivered', { invoiceId: old.id, date: daysAgo(89), how: 'By post' })).reminders.state, 'ended')
  await h.cron()
  assert.deepEqual(await reminded(), [handed.id])
  assert.match((await evidence(old.id)).reminders.next, /none will go.*ring or write/)
  assert.deepEqual((await aging()).ended.sort(), [handed.id, old.id].sort())
  assert.match((await aging()).next, /No reminder is left/)

  // Stopping still wins, and the record says so.
  await write('reminders.stop', { invoiceId: waiting.id, reason: 'Pays on the first' })
  await write('invoice.delivered', { invoiceId: waiting.id, date: today(), how: 'By post' })
  assert.equal((await evidence(waiting.id)).reminders.state, 'stopped')
  const { next: _, ...stop } = (await read('deliveries.inspect', { invoice: waiting.id })).reminders
  assert.deepEqual(stop, { state: 'stopped', covers: 'this invoice', stoppedOn: today(), reason: 'Pays on the first' })
  await h.cron()
  assert.deepEqual(await reminded(), [handed.id])
  assert.deepEqual((await aging()).stopped, [waiting.id])

  // A stop for the whole customer counts the same way in the list.
  const last = await issue(), { notSent } = await aging()
  assert.ok(notSent.length === 2 && notSent.includes(last.id))
  await write('reminders.stop', { customerId: customer, reason: 'Pays on the first' })
  const quiet = await aging()
  assert.deepEqual([quiet.notSent, quiet.ended, quiet.stopped.length], [[], [], 5])
  assert.match(quiet.next, /Someone stopped.*Only a person/)
  assert.equal((await evidence(last.id)).reminders.state, 'stopped')
}
