// Run directly after build for the emitted Worker. Invoices-out runs the
// same flow against the source Worker. Only the mail relay is a stand-in.
import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { studio } from './vat-quarter.mjs'
import { approvalPolicy, error } from './close-routine.mjs'
import { carried } from './owner-today.mjs'

const relay = 'https://relay.example.test/send'
const accepted = () => Response.json({ messageId: '<one@relay.example.test>' }, { status: 202 })
const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
const shift = n => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)

export async function receiptReminders(t, entry) {
  const mail = []
  let answer = accepted
  const { h, ask, adopt, today, bank, contact, sell } = await studio(t, {
    entry, legalName: 'Spruce Workshop', currency: 'USD', taxMethod: 'cash', booksStart: shift(-60),
    bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relay },
    async outbound(request) {
      assert.equal(request.url, relay)
      const message = await request.json()
      mail.push(message)
      return answer(message)
    },
  })
  const owner = { cookie: h.owner }
  const schedule = async reminderDays => {
    const { sending } = await h.view('invoicing')
    await h.command('sending.save', { revision: sending.revision, remindersOn: true, reminderDays, timeZone: 'America/New_York' })
  }
  await schedule('14')
  const customer = await contact('customer', 'Fern Cards')
  const sale = async () => {
    const inv = await sell(customer, shift(-37), ['Print', '100', 'exempt'])
    await h.command('invoice.send', { id: inv.id })
    return inv
  }
  const full = await sale(), part = await sale(), racing = await sale(), lost = await sale(), control = await sale()
  const invoices = [full, part, racing, lost, control]
  const asks = inv => mail.filter(m => m.subject.startsWith('Reminder: invoice ' + inv.number + ' ')).map(m => m.text.match(/\$[\d.]+ is still open/)?.[0])
  const amounts = () => invoices.map(asks)
  await adopt(approvalPolicy())
  const hold = async (inv, amount) => {
    const args = { invoiceId: inv.id, bankAccountId: bank.id, date: day, amount, reference: 'Check ' + inv.number, idempotency_key: 'payment-' + inv.number + '-' + amount }
    const call = () => ask('receipt.record', args)
    const pending = await call()
    assert.equal(error(pending)?.code, 'approval_required')
    const request = carried(pending), path = '/agents/approvals/' + request.id, api = '/agents/api/approvals/' + request.id
    const snapshot = (await today(request)).value.ask
    const page = async () => {
      const result = await h.send(path, undefined, owner)
      assert.equal(result.status, 200)
      return result.value
    }
    const first = await page()
    assert.ok(first.includes('Received: USD ' + amount + '.00'))
    assert.ok(first.includes('scheduled for ' + shift(7) + ' (America/New_York)'))
    const form = first.match(/<form action="([^"]+)" method="post" data-json-action>[^]*?Stop reminders for this invoice<\/button>\s*<\/form>/)
    assert.ok(form && form[0].includes('name="paused" value="true"'))
    const digest = form[0].match(/name="summary_sha256" value="([^"]+)"/)[1]
    const stop = (cookie = h.owner, extra = {}) => h.send(form[1], { paused: true, summary_sha256: digest, ...extra }, { cookie })
    const { revision, summary_sha256 } = (await h.send(api, undefined, owner)).value.approval
    assert.equal(digest, summary_sha256)
    const submit = () => h.send(api + '/approve', { revision, summary_sha256 }, owner)
    const approve = async () => {
      assert.deepEqual((await today(request)).value.ask, snapshot, 'timing and stop do not rewrite the receipt')
      const r = await submit()
      assert.equal(r.value.approval.state, 'executed')
      assert.ok(!(await page()).includes('data-receipt-reminders'))
      const result = (await call()).value.result.structuredContent
      assert.deepEqual((await call()).value.result.structuredContent, result)
      return result.id
    }
    return { page, path, stop, approve, submit }
  }
  const fullReview = await hold(full, '100'), partialReview = await hold(part, '40')
  const racingReview = await hold(racing, '40'), lostReview = await hold(lost, '100')
  const early = await hold(control, '40'), stale = await hold(control, '10')
  const request = await ask('reminders.stop', { invoiceId: racing.id, reason: 'Check pending', idempotency_key: 'ask-first' })
  assert.equal(error(request)?.code, 'approval_required')
  const stopPage = await h.send('/agents/approvals/' + error(request).approval.id, undefined, owner)
  assert.ok(!stopPage.value.includes('data-receipt-reminders'))
  await schedule('7,14')
  assert.ok((await racingReview.page()).includes('separate request to stop reminders is awaiting approval'))
  assert.ok(!(await fullReview.page()).includes('separate request'))
  for (const held of [fullReview, partialReview, racingReview, lostReview]) {
    const page = await held.page()
    assert.ok(page.includes('due today, ' + day) && page.includes('could be asked for USD 100.00'))
    assert.ok(!page.includes('/i/') && !page.includes('@customer.example'))
  }
  assert.ok(!(await h.send(fullReview.path)).value.includes('data-receipt-reminders'))
  assert.equal((await fullReview.stop('')).status, 401)
  assert.equal((await fullReview.stop(h.owner, { paused: false })).status, 409)
  assert.equal((await fullReview.stop(h.owner, { summary_sha256: 'changed' })).status, 409)
  assert.deepEqual((await fullReview.stop()).value, { paused: true })
  assert.deepEqual((await partialReview.stop()).value, { paused: true })
  assert.equal((await partialReview.stop()).status, 409)
  const stopped = 'Automatic email and text reminders stopped for this invoice'
  assert.ok((await partialReview.page()).includes(stopped))
  // An actual posting does change the evidence. The stale review shows the
  // live balance but cannot approve a receipt against the old one.
  await early.approve()
  assert.ok((await stale.page()).includes('USD 60.00 open now'))
  assert.equal((await stale.submit()).value.approval.code, 'approval_evidence_changed')
  const balances = async () => {
    const sales = await h.view('sales')
    return invoices.map(inv => {
      const row = sales.invoices.find(i => i.id === inv.id)
      return [row.open_cents, row.reminders_paused]
    })
  }
  assert.deepEqual(await balances(), [[10000, 1], [10000, 1], [10000, 0], [10000, 0], [6000, 0]])
  await h.restart()
  assert.ok((await fullReview.page()).includes(stopped))
  assert.deepEqual(amounts(), [[], [], [], [], []])

  // Age only the traffic throttle. No cron or manual send starts this run.
  const release = Promise.withResolvers()
  answer = async m => {
    if (m.subject.includes(lost.number)) return new Response('', { status: 502 })
    if (m.subject.includes(racing.number)) await release.promise
    return accepted()
  }
  try {
    await h.db.prepare("UPDATE pt_due_work SET started_at='1970-01-01T00:00:00.000Z'").run()
    await h.view('state')
    for (let i = 0; i < 150 && !asks(racing).length; i++) await wait(50)
    assert.deepEqual(asks(racing), ['$100.00 is still open'])
    assert.ok((await racingReview.page()).includes('unresolved'))
    assert.deepEqual((await racingReview.stop()).value, { paused: true })
    const inFlight = await racingReview.page()
    assert.ok(inFlight.includes(stopped) && inFlight.includes('unresolved') && inFlight.includes('cannot recall'))
  } finally { release.resolve() }
  for (let i = 0; i < 150; i++) {
    const statuses = (await h.view('sales')).deliveries.filter(r => r.kind === 'reminder').map(r => r.status)
    if (statuses.length === 3 && !statuses.includes('sending')) {
      assert.deepEqual(statuses.sort(), ['accepted', 'accepted', 'uncertain'])
      break
    }
    assert.ok(i < 149, 'all three provider outcomes recorded')
    await wait(50)
  }
  const sent = await racingReview.page()
  assert.ok(sent.includes(stopped) && sent.includes('mail provider already accepted 1 email reminder'))
  assert.ok((await lostReview.page()).includes('provider’s answer for 1 email reminder is unresolved'))
  assert.deepEqual((await lostReview.stop()).value, { paused: true })
  await h.restart()
  assert.ok((await lostReview.page()).includes('provider’s answer for 1 email reminder is unresolved'))
  const pendingAsks = [[], [], ['$100.00 is still open'], ['$100.00 is still open'], ['$60.00 is still open']]
  assert.deepEqual(amounts(), pendingAsks)
  answer = accepted
  const payment = await fullReview.approve()
  await partialReview.approve()
  await racingReview.approve()
  await lostReview.approve()
  assert.equal((await fullReview.stop()).status, 409)
  assert.deepEqual(await balances(), [[0, 1], [6000, 1], [6000, 1], [0, 1], [6000, 0]])
  await h.cron()
  assert.deepEqual(amounts(), pendingAsks)

  const paid = (await h.view('sales')).payments.find(p => p.id === payment)
  await h.command('journal.reverse', { id: paid.journal_id, date: day, memo: 'Returned check' })
  await h.cron()
  assert.deepEqual((await balances())[0], [10000, 1])
  assert.deepEqual(amounts(), pendingAsks, 'reversal does not lift the stop')
  await h.command('invoice.reminders', { id: part.id, paused: false })
  await Promise.all([h.cron(), h.cron()])
  await h.cron()
  assert.deepEqual(amounts(), [[], ['$60.00 is still open'], ...pendingAsks.slice(2)])
  await h.command('invoice.reminders', { id: full.id, paused: false })
  await h.cron()
  assert.deepEqual(amounts(), [['$100.00 is still open'], ['$60.00 is still open'], ...pendingAsks.slice(2)])
  const stops = (await h.view('activity')).audit.filter(e => e.action === 'invoice.reminders-paused')
  assert.equal(stops.length, 4)
  assert.ok(stops.every(e => e.actor_kind === 'person'))
}

if (import.meta.main) test('Pending receipts and reminders on the emitted Worker', t => receiptReminders(t, 'dist/server/index.js'))
