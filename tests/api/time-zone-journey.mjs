import assert from 'node:assert/strict'
import { books, harness } from './harness.mjs'

/** Due, overdue and reminder days follow the company's own time zone. Books that never chose one stay on US Eastern. */
export async function timeZoneJourney(t) {
  // Sydney is 16 hours ahead of New York in December, so its morning is still the day before there.
  const h = await harness({ clock: '2026-12-01T01:00:00Z' }); t.after(() => h.close())
  const { acct } = await books(h), due = '2026-12-10', morning = '2026-12-09T22:30:00Z', nextMorning = '2026-12-10T22:30:00Z'
  const { sending } = await h.view('invoicing')
  assert.equal(sending.time_zone, 'America/New_York')
  const send = async name => {
    const email = name + '@customer.example', customer = await h.command('contact.save', { kind: 'customer', name, email })
    const draft = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-12-01', dueDate: due, lines: [{ description: 'Consultation', quantity: '1', rate: '100.00', accountId: acct['4000'], taxCode: 'exempt' }] })
    await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
    const invoice = await h.command('invoice.issue', { id: draft.id })
    await h.command('invoice.send', { id: invoice.id })
    await h.command('autopay.policy', { customerId: customer.id, mailControl: { recipient: email, revision: null, timeZone: 'Australia/Sydney' } })
    return new URL(h.mail.at(-1).text.match(/http:\/\/[^\s]+\/i\/[A-Za-z0-9_-]{32}/)[0]).pathname
  }
  const reminders = async at => { const before = h.mail.length; await h.cron(Date.parse(at)); return h.mail.slice(before) }
  const page = async (path, at) => (await h.send(path, undefined, { headers: { 'x-synthetic-pantry-clock': at } })).value
  await h.command('sending.save', { revision: sending.revision, remindersOn: true, reminderDays: '0', timeZone: sending.time_zone })

  // Never chosen: on the due morning in Sydney it is still 9 December in New York.
  await send('unset')
  assert.deepEqual(await reminders(morning), [])
  assert.match((await reminders(nextMorning))[0].text, /is due today/)

  const path = await send('chosen')
  const { entity } = (await h.view('state')).settings
  const business = { revision: entity.revision, legalName: entity.legal_name, entityType: entity.entity_type, state: entity.state, fiscalYearStart: 1, taxMethod: 'cash', booksStart: entity.books_start }
  for (const timeZone of ['+10:00', 'Australia/Nowhere']) await h.command('entity.save', { ...business, timeZone }, h.owner, 400)
  await h.command('entity.save', { ...business, timeZone: 'Australia/Sydney' })
  assert.equal((await h.view('invoicing')).sending.time_zone, 'Australia/Sydney')
  const [reminder, ...others] = await reminders(morning)
  assert.deepEqual(others, [])
  assert.match(reminder.text, /is due today/)
  // Overdue starts with 11 December in Sydney, while it is still the 10th in UTC and New York.
  assert.doesNotMatch(await page(path, '2026-12-10T12:59:00Z'), /Overdue/)
  assert.match(await page(path, '2026-12-10T13:01:00Z'), /Overdue/)
}
