import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, fixture, harness } from './harness.mjs'
import { importStatements, matchSeptember, september } from './scenario.mjs'
import { recordedPaymentsAreAskedToBeMatched } from './recorded-payment-questions.mjs'

/** A reply as a mail client writes it: the owner's words above the quoted question. */
const reply = (from, to, subject, words) => [`From: Olivia Owner <${from}>`, `To: ${to}`, `Subject: Re: ${subject}`, `Message-ID: <${crypto.randomUUID()}@mail.example.test>`, `Date: ${new Date().toUTCString()}`,
  'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', words, '', 'On Sat, Oct 17, 2026, Juniper Lane Design books wrote:', '> What was the $1,250.00 ...', ''].join('\r\n')

function receiptReply(from, to, subject, pdf) {
  return [`From: ${from}`, `To: ${to}`, `Subject: Re: ${subject}`, `Message-ID: <${crypto.randomUUID()}@mail.example.test>`, `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=receipt-test', '', '--receipt-test',
    'Content-Type: text/plain', '', 'Here is my receipt.', '--receipt-test',
    'Content-Type: application/pdf', 'Content-Disposition: attachment; filename=card-receipt.pdf',
    'Content-Transfer-Encoding: base64', '', pdf.toString('base64'), '--receipt-test--', ''].join('\r\n')
}

test("CAPTURE-008 requests, receives and closes out cardholder receipts within the send limit", t => runJourneys(t, [
  ['CAPTURE-008 cardholders receive requests and unanswered reminders, attach receipts by reply or upload, and a post-grant waiver clears close', captureCardholdersReceiveRequestsAndUnansweredRemindersAttach],
  ['CAPTURE-008 overlapping checks share the mail limit, failed reminders stay visible and split matches stay private', captureOverlappingChecksShareTheMailLimitFailed],
]))

async function captureCardholdersReceiveRequestsAndUnansweredRemindersAttach(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct } = await books(h)
  const secondLedger = await h.command('account.save', { code: '2110', name: 'Second credit card', type: 'liability', subtype: 'bank' })
  const noPost = await h.member('bea@example.test', 'bookkeeper')
  const canPost = await h.member('jordan@example.test', 'accountant', { canPost: true })
  const maya = 'maya@example.test', sam = 'sam@example.test'
  const period = '2026-09', box = (await h.command('receipt-address.create', { mailbox: 'books@example.test' })).address
  const { settings } = (await h.view('questions')).agent
  assert.deepEqual([settings.receiptAmount, settings.receiptReminderDays], ['75.00', 7])
  await h.command('books-agent.save', { ...settings, fileDays: 0, perDay: 20, receiptReminderDays: 2 })
  assert.equal((await h.view('questions', noPost)).agent.cards, undefined)

  const entries = {}
  async function importCard(accountId, last4, email, charges, closing) {
    const card = await h.command('bank-account.save', { name: `Company card ${last4}`, institution: 'Amex',
      accountId, numberLast4: last4, openingDate: '2026-08-31', openingBalance: '0' })
    const assign = { cardId: card.id, email, consent: true }
    await h.command('receipt.cardholder-save', assign, noPost, 403)
    await h.command('receipt.cardholder-save', { ...assign, consent: false }, h.owner, 400)
    await h.command('receipt.cardholder-save', assign)
    assert.deepEqual((await h.view('questions')).agent.cards.find(c => c.id === card.id).email, email)
    const content = 'Posting Date,Description,Amount\n' + charges.map(([merchant, amount], i) => `09/1${i}/2026,${merchant},-${amount}\n`).join('')
    const imported = await h.command('statement.import', { bankAccountId: card.id, fileName: `card-${last4}.csv`, content,
      opening: '0', closing, start: '2026-09-01', end: '2026-09-30', confirmLast4: last4 })
    const path = `reconciliation/${imported.statement.id}`
    for (const [merchant, amount] of charges) {
      const line = at((await h.view(path)).lines, l => l.description === merchant)
      await h.command('match.approve', { bankLineIds: [line.id], create: [{ type: 'fee', amount, accountId: acct['6500'], direction: 'out', memo: merchant }] })
      entries[merchant] = at((await h.view('journal')).entries, e => e.memo === merchant).id
    }
    await h.command('reconciliation.complete', { statementId: imported.statement.id })
  }
  await importCard(acct['2100'], '1234', maya, [['LODGING', '90.00'], ['RIDE', '100.00']], '-190.00')
  await importCard(secondLedger.id, '5678', sam, [['SUPPLIES', '125.00'], ['THRESHOLD', '75.00']], '-200.00')
  const check = async key => at((await h.view(`close/${period}`)).checks, c => c.key === key)
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id).sort(), [entries.LODGING, entries.RIDE, entries.SUPPLIES].sort())
  const tasks = (await h.command('close.tasks', { period })).tasks
  for (const task of tasks) await h.command('close.task', { id: task.id, revision: task.revision, done: true })
  const blocked = await h.command('period.lock', { period }, h.owner, 409)
  assert.match(blocked.error, /Card charges have receipts or waivers/)

  const anchor = Date.now(), days = n => anchor + n * 86_400_000
  const requests = () => h.mail.filter(m => /^Receipt for your card|^Reminder: receipt for your card/.test(m.subject))
  await h.cron(anchor)
  assert.equal(requests().length, 3)
  assert.equal(h.mail.filter(m => /\[Books [A-Z2-9]{10}\]/.test(m.subject)).length, 3, 'cardholder requests do not also go to the owner')
  const hotel = at(requests(), m => /lodging/i.test(m.text)), ride = at(requests(), m => /ride charge/i.test(m.text))
  const supplies = at(requests(), m => /supplies/i.test(m.text))
  assert.deepEqual([hotel.to, ride.to, supplies.to].map(to => [to].flat()), [[maya], [maya], [sam]])
  assert.ok(requests().every(m => m.reply_to === box))

  const original = Buffer.from('%PDF-1.4\nExact lodging receipt\n')
  const wrong = await h.email(receiptReply(sam, box, hotel.subject, original), { from: sam, to: box })
  assert.notEqual(wrong.status, 200)
  const mismatchedEnvelope = await h.email(receiptReply(maya, box, hotel.subject, original), { from: sam, to: box })
  assert.notEqual(mismatchedEnvelope.status, 200)
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id).sort(), [entries.LODGING, entries.RIDE, entries.SUPPLIES].sort())
  const received = await h.email(receiptReply(maya, box, hotel.subject, original), { from: maya, to: box })
  assert.equal(received.status, 200, received.text)
  const doc = at((await h.view('documents')).documents, d => d.name === 'card-receipt.pdf')
  assert.deepEqual([doc.linked_kind, doc.linked_id, doc.uploaded_by], ['journal', entries.LODGING, maya])
  assert.equal((await h.send(`/api/pantry/documents/${doc.id}`, undefined, { cookie: h.owner })).value, original.toString())
  assert.equal((await h.email(reply(maya, box, ride.subject, 'I will send a photo tomorrow.'), { from: maya, to: box })).status, 200)
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id).sort(), [entries.RIDE, entries.SUPPLIES].sort())

  await h.cron(days(1))
  assert.equal(requests().length, 3)
  await h.cron(days(2))
  await h.cron(days(2) + 3_600_000)
  assert.equal(requests().length, 4)
  const reminder = requests().at(-1)
  assert.match(reminder.subject, /^Reminder: receipt for your card ending 5678/)
  assert.deepEqual([reminder.to].flat(), [sam])
  assert.ok(reminder.subject.endsWith(supplies.subject.slice(supplies.subject.indexOf('[Books '))))

  const uploadPath = m => new URL(m.text.match(/^https?:\/\/[^\s]+\/receipt-request\/[^\s]+$/m)[0]).pathname
  assert.equal((await h.send(uploadPath(hotel))).status, 410, 'settling the charge closes its old upload link')
  const uploadPage = await h.send(uploadPath(ride))
  assert.match(uploadPage.value, /Choose a photo or PDF/)
  assert.equal(uploadPage.headers.get('cache-control'), 'no-store')
  const other = await harness(); t.after(() => other.close())
  assert.equal((await other.send(uploadPath(ride))).status, 404, 'another installation cannot open the request')
  assert.equal((await h.send('/receipt-request/invalid')).status, 404)
  const form = new FormData()
  form.set('receipt', new Blob(['This is no receipt'], { type: 'application/pdf' }), 'ride.pdf')
  const refusedUpload = await fetch(h.origin + uploadPath(ride), { method: 'POST', headers: { origin: h.origin }, body: form })
  assert.equal(refusedUpload.status, 400)
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id).sort(), [entries.RIDE, entries.SUPPLIES].sort())
  form.set('receipt', new Blob([original], { type: 'application/pdf' }), 'ride.pdf')
  const upload = await fetch(h.origin + uploadPath(ride), { method: 'POST', headers: { origin: h.origin }, body: form })
  assert.equal(upload.status, 200, await upload.text())
  assert.equal(at((await h.view('documents')).documents, d => d.name === 'ride.pdf').linked_id, entries.RIDE)
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id), [entries.SUPPLIES])

  const samCard = at((await h.view('questions')).agent.cards, c => c.email === sam)
  await h.command('receipt.cardholder-save', { cardId: samCard.id, email: '' }, h.owner, 409)
  await h.command('receipt.cardholder-save', { cardId: samCard.id, revision: samCard.revision, email: '' })
  assert.equal((await h.send(uploadPath(reminder))).status, 410, 'revoking the assignment closes outstanding links')
  assert.notEqual((await h.email(receiptReply(sam, box, reminder.subject, original), { from: sam, to: box })).status, 200)
  await h.cron(days(4))
  assert.equal(requests().length, 4, 'revoking consent stops future messages')
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id), [entries.SUPPLIES])

  await h.command('receipt.cardholder-save', { cardId: samCard.id, email: sam, consent: true })
  await h.cron(days(5))
  assert.equal(requests().length, 5, 'fresh consent sends a new request')
  assert.equal((await h.send(uploadPath(reminder))).status, 410)
  assert.notEqual((await h.email(receiptReply(sam, box, reminder.subject, original), { from: sam, to: box })).status, 200,
    'the previous assignment’s reply stays invalid even after reconfirming the same address')
  assert.deepEqual((await check('card-receipts')).items.map(x => x.id), [entries.SUPPLIES])

  const waiver = { entryId: entries.SUPPLIES, reason: 'Merchant could not supply a duplicate' }
  await h.command('receipt.not-needed', waiver, noPost, 403)
  await h.command('receipt.not-needed', { ...waiver, reason: '' }, canPost, 400)
  await h.command('receipt.not-needed', waiver, canPost)
  const close = await h.view(`close/${period}`)
  assert.deepEqual(close.receipts.waived.map(w => [w.entry_id, w.reason, w.waived_by]), [[entries.SUPPLIES, waiver.reason, 'jordan@example.test']])
  assert.equal((await check('card-receipts')).ok, true)
  assert.equal((await check('questions')).ok, true, 'direct close waiver takes effect before the next agent pass')
  assert.equal(at((await h.view('questions')).settled, q => q.subject_id === entries.SUPPLIES).answer, waiver.reason)
  assert.equal((await h.command('period.lock', { period })).status, 'locked')
  await h.cron(days(6))
  assert.equal(requests().length, 5)
}

async function captureOverlappingChecksShareTheMailLimitFailed(t) {
  const h = await harness({ mailResponse: m => m.subject.startsWith('Reminder: receipt')
    ? Response.json({ name: 'validation_error', message: 'Refused by provider' }, { status: 422 }) : undefined })
  t.after(() => h.close())
  const { acct } = await books(h)
  const card = await h.command('bank-account.save', { name: 'Travel card', institution: 'Amex', accountId: acct['2100'],
    numberLast4: '4321', openingDate: '2026-08-31', openingBalance: '0' })
  const holder = 'cardholder@example.test'
  await h.command('receipt.cardholder-save', { cardId: card.id, email: holder, consent: true })
  for (const memo of ['Ferry charge', 'Hotel charge']) {
    const entry = await h.command('journal.save-draft', { date: '2026-09-04', memo,
      lines: [{ accountId: acct['6500'], debit: '90.00' }, { accountId: acct['2100'], credit: '90.00' }] })
    await h.command('journal.post', { id: entry.id, revision: entry.revision })
  }
  const imported = await h.command('statement.import', { bankAccountId: card.id, fileName: 'split-card.csv',
    content: 'Posting Date,Description,Amount\n09/05/2026,SPLIT BOOKING,-170.00', opening: '0', closing: '-170.00',
    start: '2026-09-01', end: '2026-09-30', confirmLast4: '4321' })
  const { lines } = await h.view(`reconciliation/${imported.statement.id}`)
  await h.command('match.approve', { bankLineIds: [lines[0].id], create: ['80.00', '90.00'].map(amount => ({ type: 'fee', amount,
    accountId: acct['6500'], direction: 'out', memo: 'Split booking' })) })

  const settings = async () => (await h.view('questions')).agent.settings
  await h.command('books-agent.save', { ...await settings(), emailOn: false, fileDays: 0, perDay: 1, receiptReminderDays: 1 })
  await h.command('books-agent.run', {})
  await h.command('books-agent.save', { ...await settings(), emailOn: true })
  const atTime = Date.parse('2026-12-02T12:00:00Z')
  const checkNow = at => h.send('/api/pantry/command/books-agent.run', {}, { cookie: h.owner,
    headers: { 'x-synthetic-pantry-clock': new Date(at).toISOString() } })
  const checkTwice = async at => {
    for (const result of await Promise.all([checkNow(at), checkNow(at)])) assert.equal(result.status, 200, result.value?.error)
  }
  const messages = () => h.mail.filter(m => /\[Books [A-Z2-9]{10}\]/.test(m.subject))
  await checkTwice(atTime)
  assert.equal(messages().length, 1, 'concurrent checks consume a single daily slot')
  await checkTwice(atTime + 86_400_000)
  assert.equal(messages().length, 2, 'the next day sends the second initial request')
  await checkTwice(atTime + 2 * 86_400_000)
  assert.equal(messages().length, 3, 'a failed attempt uses the same daily budget')
  assert.ok(messages().every(m => [m.to].flat().includes(holder) && !/split booking/i.test(m.text)))
  assert.match(messages().at(-1).subject.split(' [Receipt ')[0], /^Reminder: receipt/)
  const open = (await h.view('questions')).open
  assert.equal(open.filter(q => q.email_status === 'failed' && /rejected/i.test(q.email_detail)).length, 1)
  const close = await h.view('close/2026-09')
  assert.equal(at(close.checks, c => c.key === 'card-receipts').items.filter(x => x.label === 'Split booking').length, 2)
  await h.command('books-agent.save', { ...await settings(), receiptAmount: '100.00' })
  const afterThresholdChange = await h.view('close/2026-09')
  assert.equal(at(afterThresholdChange.checks, c => c.key === 'questions').ok, true)
  assert.equal(at(afterThresholdChange.checks, c => c.key === 'card-receipts').ok, true)
}

test("AGENT-002 keeps bank questions and follow-up emails bound to the recorded answer", t => runJourneys(t, [
  ['AGENT-002 scheduled bank question reminders and owner escalations happen once and stop after an answer', agentScheduledBankQuestionRemindersAndOwnerEscalations],
  ['BOOKS-AGENT the agent asks the owner what does not add up, by email first; the answer files it and the agent learns the rule only when told', booksAgentTheAgentAsksTheOwnerWhat],
  ['BOOKS-AGENT a bank line whose payment is already recorded is asked to be matched, never called missing', recordedPaymentsAreAskedToBeMatched],
]))

async function agentScheduledBankQuestionRemindersAndOwnerEscalations(t) {
  const clock = '2026-11-10T12:00:00.000Z', hour = 3_600_000
  const h = await harness({ clock }); t.after(() => h.close())
  const tick = (days, hours = 0) => h.cron(Date.parse(clock) + (days * 24 + hours) * hour)
  const { acct } = await books(h)
  const email = 'jordan@example.test', retiredEmail = 'retired@example.test'
  const accountant = await h.member(email, 'accountant')
  await h.member(retiredEmail, 'accountant')
  const box = (await h.command('receipt-address.create', { mailbox: 'books@example.test' })).address
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2025-12-31', openingBalance: '0' })
  await h.command('statement.import', {
    bankAccountId: bank.id, fileName: 'bank-questions.csv', opening: '0', closing: '2500', start: '2026-10-01', end: '2026-10-08', confirmLast4: '4821',
    content: 'Posting Date,Description,Amount\n10/01/2026,OFFICE SUPPLY,-25.00\n10/02/2026,HENDERSON DEPOSIT,2150.00\n10/03/2026,ONLINE TRANSFER,-50.00\n10/06/2026,WORKSHOP DEPOSIT,325.00\n10/08/2026,REASSIGN DEPOSIT,100.00\n',
  })
  const settings = (await h.view('questions')).agent.settings
  assert.deepEqual([settings.followUpOn, settings.followUpDays, settings.escalateDays], [false, 3, 7])
  const schedule = { ...settings, followUpOn: true, followUpDays: 2, escalateDays: 4 }
  await h.command('books-agent.save', schedule, accountant, 403)
  await h.command('books-agent.save', { ...schedule, escalateDays: 2 }, h.owner, 400)
  const saved = (await h.command('books-agent.save', schedule)).settings
  assert.deepEqual([saved.followUpOn, saved.followUpDays, saved.escalateDays], [true, 2, 4])
  const { followUpOn, followUpDays, escalateDays, ...legacy } = saved
  const kept = (await h.command('books-agent.save', legacy)).settings
  assert.deepEqual([kept.followUpOn, kept.followUpDays, kept.escalateDays], [followUpOn, followUpDays, escalateDays])

  await h.command('books-agent.run', {})
  const open = (await h.view('questions')).open
  const byDescription = desc => at(open, q => q.facts['The bank says'] === desc)
  const deposit = byDescription('HENDERSON DEPOSIT'), transfer = byDescription('ONLINE TRANSFER')
  const early = byDescription('WORKSHOP DEPOSIT'), expense = byDescription('OFFICE SUPPLY')
  const restricted = byDescription('REASSIGN DEPOSIT')
  for (const q of [deposit, transfer]) await h.command('question.assign', { id: q.id, assignee: email })
  await h.command('question.assign', { id: restricted.id, assignee: retiredEmail })
  await h.command('member.save', { email: retiredEmail, name: 'Restricted', role: 'sales' })

  const answerDeposit = async q => {
    const answer = { id: q.id, accountId: acct['4000'] }
    const { effects } = await h.command('question.preview', answer)
    return (await h.command('question.answer', { ...answer, date: effects.date, previewToken: effects.token })).question
  }
  assert.equal((await answerDeposit(early)).status, 'filed')
  const read = async (q, state = 'open') => at((await h.view(`questions?q=${q.id}`))[state], row => row.id === q.id)
  const reminders = q => h.mail.filter(m => m.subject.startsWith('Reminder: ') && m.subject.includes(q.ref))
  const ledger = async () => ({ journal: await h.view('journal'), lines: (await h.view('bank/lines')).lines.map(l => [l.id, l.match_id]) })
  const before = await ledger()
  await tick(1)
  assert.equal((await read(deposit)).followed_up_at, null)
  assert.equal(reminders(deposit).length, 0)

  await tick(2)
  await tick(2, 1)
  for (const q of [deposit, transfer]) {
    const current = await read(q)
    assert.equal(current.followed_up_at, '2026-11-12T12:00:00.000Z')
    assert.equal(current.escalated_at, null)
    assert.equal(current.messages.filter(m => m.body.startsWith('Follow-up')).length, 1)
    assert.equal(reminders(q).length, 1)
    assert.deepEqual([reminders(q)[0].to].flat(), [email])
    assert.equal(reminders(q)[0].reply_to, box)
    assert.ok(reminders(q)[0].text.includes(`/app/questions?q=${q.id}`))
    assert.match(reminders(q)[0].subject, /\[Books [A-Z2-9]{10}\]$/)
  }
  assert.ok((await read(restricted)).followed_up_at)
  assert.equal(reminders(restricted).length, 0)
  assert.equal((await h.view('home')).questions.first.needsOwner, false)
  await Promise.all([tick(4), tick(4)])
  await tick(4, 1)
  const escalated = (await h.view('home')).questions
  assert.equal(escalated.first.id, deposit.id)
  assert.equal(escalated.first.needsOwner, true)
  assert.equal(at(escalated.next, q => q.id === transfer.id).needsOwner, true)
  assert.equal((await h.view('home', accountant)).questions.first.id, expense.id)
  for (const q of [deposit, transfer]) {
    const current = await read(q)
    assert.equal(current.escalated_at, '2026-11-14T12:00:00.000Z')
    assert.equal(current.messages.filter(m => m.body === 'Escalated to the owner in Overview.').length, 1)
    assert.equal(reminders(q).length, 1)
  }
  assert.equal((await read(expense)).followed_up_at, null)
  assert.equal((await read(expense)).escalated_at, null)
  assert.equal((await read(early, 'settled')).followed_up_at, null)
  assert.equal((await read(early, 'settled')).escalated_at, null)
  assert.deepEqual(await ledger(), before)

  await h.email(reply(email, box, reminders(deposit)[0].subject, '1'), { from: email, to: box })
  assert.equal((await read(deposit)).status, 'confirm')
  assert.equal((await h.view('home')).questions.first.id, transfer.id)
  assert.deepEqual(await ledger(), before)
  assert.equal((await answerDeposit(deposit)).status, 'filed')
  const afterAnswer = await ledger(), answered = await read(deposit, 'settled')
  assert.equal(afterAnswer.journal.entries.length, before.journal.entries.length + 1)
  await tick(5)
  assert.deepEqual(await read(deposit, 'settled'), answered)
  assert.equal(reminders(deposit).length, 1)
  const overview = (await h.view('home')).questions
  assert.ok(![overview.first, ...overview.next].some(q => q?.id === deposit.id))
  assert.deepEqual(await ledger(), afterAnswer)
  const attempts = (await h.view('activity')).audit.filter(event => event.action === 'question.reminder-email')
  assert.deepEqual(attempts.map(event => event.subject_id).sort(), [deposit.id, transfer.id].sort())
}

test('emailed financial answers wait for authenticated native confirmation', async t => {
  const h = await harness(); t.after(() => h.close())
  const s = await september(h), st = await importStatements(h, s)
  await matchSeptember(h, s, st)
  const october = (await fixture('bank/operating-checking-2026-10.csv')).split('\n').slice(0, 4).join('\n') + '\nCREDIT,10/06/2026,"STRIPE TRANSFER ST-X7Y2",1250.00,ACH_CREDIT,28885.64,\n'
  await h.command('statement.import', { bankAccountId: s.checking.id, fileName: 'operating-checking-2026-10a.csv', content: october, opening: '27797.02', closing: '28885.64', start: '2026-10-01', end: '2026-10-08', confirmLast4: '4821' })
  const settings = (await h.view('questions')).agent.settings
  await h.command('books-agent.save', { ...settings, emailOn: true, perDay: 20, depositDays: 0, fileDays: 0, receiptAmount: '75.00' })
  const box = (await h.command('receipt-address.create', { mailbox: 'books@example.test' })).address
  await h.command('books-agent.run', {})

  let view = await h.view('questions')
  const missing = at(view.open, q => q.kind === 'missing-receipt' && q.subject_id === s.bills.harbor.id)
  const missingMail = h.mail.find(m => m.subject.includes(missing.ref))
  // A reply Pantry cannot take goes back with the reason.
  const long = await h.email(reply('owner@example.test', box, missingMail.subject, 'word '.repeat(1000)), { from: 'owner@example.test', to: box })
  assert.equal(long.status, 400); assert.match(long.text, /at most 4000 characters/)
  await h.email(reply('owner@example.test', box, missingMail.subject.replace(`[Books ${missing.ref}]`, `[Pantry ${missing.ref}]`), '2 lost it'), { from: 'owner@example.test', to: box })
  view = await h.view('questions')
  let pending = at(view.open, q => q.id === missing.id)
  assert.equal(pending.status, 'confirm')
  assert.equal(pending.pending.choice, 'no-receipt')
  assert.equal((await h.view('sales')).bills.find(b => b.id === s.bills.harbor.id).evidence_waived, null)
  await h.command('question.confirm', { id: missing.id, revision: pending.revision, yes: true })
  assert.equal(at((await h.view('questions')).settled, q => q.id === missing.id).status, 'filed')
  assert.match((await h.view('sales')).bills.find(b => b.id === s.bills.harbor.id).evidence_waived, /lost it/)

  // A receipt that comes by email is kept, and attached with one yes in Pantry.
  const invoice = at((await h.view('questions')).open, q => q.kind === 'missing-receipt')
  await h.email(receiptReply('owner@example.test', box, h.mail.find(m => m.subject.includes(invoice.ref)).subject, Buffer.from('%PDF-1.4\ninvoice')), { from: 'owner@example.test', to: box })
  pending = at((await h.view('questions')).open, q => q.id === invoice.id)
  assert.deepEqual([pending.status, pending.pending.from], ['confirm', 'owner@example.test'])
  assert.equal(at((await h.view('documents')).documents, d => d.id === pending.pending.document.id).linked_id, null)
  // Another reply changes what waits: a yes or no to the one read before is refused.
  await h.email(reply('owner@example.test', box, h.mail.find(m => m.subject.includes(invoice.ref)).subject, '2 it was lost'), { from: 'owner@example.test', to: box })
  for (const yes of [true, false]) {
    const stale = await h.send('/api/pantry/command/question.confirm', { id: invoice.id, revision: pending.revision, yes }, { cookie: h.owner })
    assert.deepEqual([stale.status, stale.value.error], [409, 'This question changed; read it again'])
  }
  await h.email(receiptReply('owner@example.test', box, h.mail.find(m => m.subject.includes(invoice.ref)).subject, Buffer.from('%PDF-1.4\ninvoice again')), { from: 'owner@example.test', to: box })
  pending = at((await h.view('questions')).open, q => q.id === invoice.id)
  const file = async () => at((await h.view('documents')).documents, d => d.id === pending.pending.document.id)
  await h.command('question.confirm', { id: invoice.id, revision: pending.revision, yes: true })
  assert.deepEqual([(await file()).linked_kind, (await file()).linked_id], [invoice.subject_kind, invoice.subject_id])
  assert.equal(at((await h.view('questions')).settled, q => q.id === invoice.id).status, 'filed')

  view = await h.view('questions')
  const category = at(view.open, q => q.subject_kind === 'bank-line' && q.choices[0]?.action.type === 'category')
  const categoryMail = h.mail.find(m => m.subject.includes(category.ref))
  const posted = (await h.view('journal')).entries.filter(e => e.status === 'posted').length
  await h.email(reply('owner@example.test', box, categoryMail.subject, '1'), { from: 'owner@example.test', to: box })
  await h.email(reply('owner@example.test', box, categoryMail.subject, 'yes'), { from: 'owner@example.test', to: box })
  pending = at((await h.view('questions')).open, q => q.id === category.id)
  assert.equal(pending.status, 'confirm')
  assert.equal((await h.view('journal')).entries.filter(e => e.status === 'posted').length, posted)
  await h.command('question.confirm', { id: category.id, revision: pending.revision, yes: true })
  assert.equal(at((await h.view('questions')).settled, q => q.id === category.id).status, 'filed')
  assert.equal((await h.view('journal')).entries.filter(e => e.status === 'posted').length, posted + 1)
})

async function booksAgentTheAgentAsksTheOwnerWhat(t) {
  const model = []
  // The install's AI model at its network edge: it reads the owner's words into one of the offered answers.
  const h = await harness({ async outbound(request) {
    assert.equal(request.url, 'https://api.anthropic.com/v1/messages')
    assert.equal(request.headers.get('x-api-key'), 'owner-test-key')
    const body = await request.json(), prompt = body.messages[0].content
    model.push(prompt)
    const answer = body.system.includes('owner’s answer') || body.system.includes("owner's answer")
      ? { understood: true, choice: null, category: '4000', remember: true, note: 'Stripe payout of workshop sales' }
      : { category: null }
    return Response.json({ content: [{ type: 'text', text: JSON.stringify(answer) }], stop_reason: 'end_turn' })
  } })
  t.after(() => h.close())
  const s = await september(h), st = await importStatements(h, s)
  await matchSeptember(h, s, st)
  // Early October, in the layout of the October fixture (every date already past, so each line is old enough to ask about).
  const october = (await fixture('bank/operating-checking-2026-10.csv')).split('\n').slice(0, 4).join('\n') + '\nCREDIT,10/06/2026,"STRIPE TRANSFER ST-X7Y2",1250.00,ACH_CREDIT,28885.64,\n'
  await h.command('statement.import', { bankAccountId: s.checking.id, fileName: 'operating-checking-2026-10a.csv', content: october, opening: '27797.02', closing: '28885.64', start: '2026-10-01', end: '2026-10-08', confirmLast4: '4821' })
  const settings = (await h.view('questions')).agent.settings
  await h.command('books-agent.save', { ...settings, emailOn: true, perDay: 20, depositDays: 0, fileDays: 0, receiptAmount: '75.00' })
  // Replies come back to the Pantry address the owner routed to this install.
  const box = (await h.command('receipt-address.create', { mailbox: 'books@example.test' })).address
  const entries = async () => (await h.view('journal')).entries.filter(e => e.status === 'posted').length
  const posted = await entries()

  // No model key: the rule checks still run, and the page says so.
  const run = (await h.command('books-agent.run', {})).run
  assert.equal(run.model, 'missing')
  let view = await h.view('questions')
  assert.match(view.agent.model.line, /built-in rules/)
  const stripe = at(view.open, x => x.kind === 'unmatched-deposit' && x.facts['The bank says'].includes('STRIPE TRANSFER'))
  assert.match(stripe.question, /\$1,250\.00/)
  assert.ok(view.open.some(x => x.kind === 'unfiled' && x.facts['The bank says'].includes('ADOBE')))
  assert.ok(view.open.some(x => x.kind === 'missing-receipt' && x.subject_id === s.bills.harbor.id))
  assert.equal(await entries(), posted, 'asking posts nothing')

  // By email first: one plain question per email, with a link to the exact record.
  const sent = h.mail.filter(m => /\[Books [A-Z2-9]{10}\]/.test(m.subject))
  assert.equal(sent.length, view.open.length)
  assert.equal(run.emailed, sent.length)
  const asked = sent.find(m => m.subject.includes(stripe.ref))
  assert.ok(asked, 'the deposit question was emailed')
  assert.deepEqual([asked.to].flat(), ['owner@example.test'])
  assert.equal(asked.reply_to, box)
  assert.ok(asked.text.includes(`/app/questions?q=${stripe.id}`))
  assert.match(asked.text, /1\. .+\n {3}.*net income/)

  // A reply in the owner's own words is kept but not guessed at without a model.
  const words = 'That was our Stripe payout for the workshop sales. Always file Stripe that way.'
  assert.equal((await h.email(reply('owner@example.test', box, asked.subject, words), { from: 'owner@example.test', to: box })).status, 200)
  let q = at((await h.view('questions')).open, x => x.id === stripe.id)
  assert.equal(q.status, 'open')
  assert.ok(q.messages.some(m => m.via === 'email' && m.body.startsWith('That was our Stripe payout')))

  // Someone else cannot answer for the owner, even with the reference.
  await h.email(reply('mallory@example.test', box, asked.subject, '1'), { from: 'mallory@example.test', to: box })
  assert.equal(at((await h.view('questions')).open, x => x.id === stripe.id).status, 'open')

  // With the install's own key Pantry reads the same words. While agents are paused it starts nothing by itself and keeps them.
  await h.command('reader.save', { provider: 'anthropic', key: 'owner-test-key' })
  const pause = async paused => assert.equal((await h.send('/agents/api/pause', { paused }, { cookie: h.owner })).status, 200)
  await pause(true)
  const mailed = h.mail.length, later = Date.now() + 7_200_000
  await h.email(reply('owner@example.test', box, asked.subject, words), { from: 'owner@example.test', to: box })
  await h.cron(later)
  assert.match((await h.command('books-agent.run', {}, h.owner, 409)).error, /^Agents are paused/)
  assert.deepEqual([model.length, h.mail.length], [0, mailed])
  q = at((await h.view('questions')).open, x => x.id === stripe.id)
  assert.equal(q.status, 'open')
  // Resume: they are read once, into an answer that waits for the owner's yes.
  await pause(false)
  await h.cron(later); await h.cron(later)
  assert.equal(model.filter(prompt => prompt.includes('Stripe payout for the workshop sales')).length, 1)
  q = at((await h.view('questions')).open, x => x.id === stripe.id)
  assert.equal(q.status, 'confirm')
  assert.equal(q.pending.accountId, s.acct['4000'])
  assert.equal(q.pending.effects.netIncome.after - q.pending.effects.netIncome.before, 125000)
  assert.equal(q.pending.effects.bases.accrual.after.cashFlow.ties, true)
  assert.equal(await entries(), posted, 'nothing is filed before the yes')
  const confirmMail = h.mail.findLast(m => m.subject.includes(stripe.ref))
  assert.ok(confirmMail)

  // A From header cannot confirm the change. The signed-in owner confirms it in Pantry.
  await h.email(reply('owner@example.test', box, confirmMail.subject, 'Yes'), { from: 'owner@example.test', to: box })
  view = await h.view('questions')
  q = at(view.open, x => x.id === stripe.id)
  assert.equal(q.status, 'confirm')
  assert.equal(await entries(), posted)
  await h.command('question.confirm', { id: stripe.id, revision: q.revision, yes: true })
  q = at((await h.view('questions')).settled, x => x.id === stripe.id)
  assert.deepEqual([q.status, q.answered_via, q.answered_by, q.result_kind], ['filed', 'app', 'owner@example.test', 'match'])
  assert.equal(await entries(), posted + 1)
  const line = at((await h.view('bank/lines')).lines, l => l.description.includes('STRIPE TRANSFER'))
  assert.deepEqual(line.filed_to, ['Service revenue'])
  const rule = at((await h.view('bank/rules')).rules, r => r.id === q.rule_id)
  assert.equal(rule.payee, 'Stripe')
  const tb = await h.view('reports/trial-balance?to=2026-10-31&basis=accrual')
  assert.equal(tb.balanced, true)

  // Learned: the next Stripe payout files itself by the rule; nobody is asked about it.
  await h.command('statement.import', { bankAccountId: s.checking.id, fileName: 'operating-checking-2026-10b.csv', content: 'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nCREDIT,10/13/2026,"STRIPE TRANSFER ST-Q4M1",980.00,ACH_CREDIT,29865.64,\n', opening: '28885.64', closing: '29865.64', start: '2026-10-09', end: '2026-10-15', confirmLast4: '4821' })
  assert.equal(at((await h.view('bank/lines')).lines, l => l.description.includes('ST-Q4M1')).rule_id, rule.id)
  await h.command('books-agent.run', {})
  assert.ok(!(await h.view('questions')).open.some(x => x.facts['The bank says']?.includes('ST-Q4M1')))

  // In the app: a chosen answer files it without a rule unless asked; a receipt question takes the file.
  const adobe = at((await h.view('questions')).open, x => x.kind === 'unfiled' && x.record_date === '2026-10-02')
  const effects = (await h.command('question.preview', { id: adobe.id, accountId: s.acct['6200'] })).effects
  assert.equal(effects.netIncome.after - effects.netIncome.before, adobe.amount_cents)
  const filed = await h.command('question.answer', { id: adobe.id, accountId: s.acct['6200'], date: effects.date, previewToken: effects.token })
  assert.equal(filed.question.status, 'filed')
  assert.equal(filed.question.rule_id, null)
  assert.equal((await h.view('reports/profit-and-loss?from=2026-10-01&to=2026-10-31&basis=accrual')).netIncome, effects.netIncome.after)
  const harbor = at((await h.view('questions')).open, x => x.subject_id === s.bills.harbor.id)
  await h.command('question.receipt', { id: harbor.id, name: 'harbor-lease.pdf', mediaType: 'application/pdf', base64: Buffer.from('%PDF-1.4 lease').toString('base64') })
  assert.ok((await h.view('documents')).documents.some(d => d.name === 'harbor-lease.pdf' && d.linked_id === s.bills.harbor.id))

  // At close, the month's questions are one thread; what is still open says why, and blocks the lock.
  const close = await h.view('close/2026-10')
  const check = at(close.checks, c => c.key === 'questions')
  assert.equal(check.ok, false)
  assert.match(check.detail, /still open: .*no answer yet/)
  const thread = at(close.questions, x => x.id === stripe.id).messages.map(m => m.via)
  assert.deepEqual(thread.slice(0, 2), ['agent', 'agent'])
  assert.ok(thread.filter(v => v === 'email').length >= 3)
}

/** A payment Pantry asked about is filed elsewhere. No page asks for it again while the next check is still to come. */
async function filedOnTheBankPage(h, s, boardWaiting) {
  const asked = (await h.view('questions')).open.find(x => x.kind === 'unfiled' && x.choices.every(c => !['posting', 'bill'].includes(c.action.type)))
  const count = async () => [(await h.view('questions')).open.length, (await h.view('home')).questions.total, await boardWaiting(asked.period)]
  const before = await count()
  await h.command('match.approve', { bankLineIds: [asked.subject_id], create: [{ type: 'fee', amount: (Math.abs(asked.amount_cents) / 100).toFixed(2), accountId: s.acct['6200'] }] })
  assert.deepEqual(await count(), before.map(n => n - 1))
  const settled = at((await h.view('questions')).settled, x => x.id === asked.id)
  assert.deepEqual([settled.status, settled.answer], ['resolved', 'The bank line is now matched.'])
}

test('REPORT-005 / CLOSE-003 / ACCOUNTANT questions carry their entry or report, can be answered at close or by the invited recipient’s email, and survive agent checks', async t => {
  const h = await harness(); t.after(() => h.close())
  const s = await september(h)
  const accountant = await h.member('jordan@example.test', 'accountant', { canLock: true })
  const viewer = await h.member('viewer@example.test', 'viewer')
  const box = (await h.command('receipt-address.create', { mailbox: 'books@example.test' })).address
  const entry = (await h.view('journal')).entries.find(e => e.status === 'posted')
  const q = (await h.command('question.ask', { subjectKind: 'journal', subjectId: entry.id, question: 'Does this opening entry agree to the prior year?', assignee: 'jordan@example.test' })).question
  assert.equal(q.subject_id, entry.id)
  assert.equal(q.assignee, 'jordan@example.test')
  assert.equal(q.kind, 'accountant')
  await h.command('books-agent.run', {})
  assert.ok((await h.view('questions')).open.some(x => x.id === q.id), 'agent does not silently settle a person’s question')
  const close = await h.view(`close/${q.period}`, accountant)
  assert.equal(at(close.checks, c => c.key === 'questions').ok, false)
  assert.ok(close.questions.some(x => x.id === q.id && x.facts.Record))
  const boardWaiting = async period => (await h.view('close-board?year=' + period.slice(0, 4))).months.find(m => m.id === period).waiting
  const waitingBefore = await boardWaiting(q.period)
  assert.ok(waitingBefore > 0)
  await h.command('question.answer', { id: q.id, words: 'Agreed to the signed trial balance.' }, viewer, 403)
  const done = await h.command('question.answer', { id: q.id, words: 'Agreed to the signed trial balance.' }, accountant)
  assert.equal(done.heard.question.status, 'answered')
  assert.equal(done.heard.question.answered_by, 'jordan@example.test')
  assert.equal(await boardWaiting(q.period), waitingBefore - 1)
  const report = { report: 'profit-and-loss', line: 'net-income', from: '2026-09-01', to: '2026-09-30', basis: 'accrual' }
  const figure = (await h.command('question.ask', { subjectKind: 'report-line', subjectId: JSON.stringify(report), question: 'Is this September profit ready for review?', assignee: 'jordan@example.test' })).question
  assert.equal(figure.record_date, report.to)
  const mail = h.mail.find(m => m.subject.includes(figure.ref))
  assert.deepEqual([mail.to].flat(), ['jordan@example.test'])
  await h.email(reply('owner@example.test', box, mail.subject, 'An unrelated sender cannot answer.'), { from: 'owner@example.test', to: box })
  assert.ok((await h.view('questions')).open.some(x => x.id === figure.id))
  const beforeEmail = await boardWaiting(figure.period)
  // An out-of-office note answers nothing.
  await h.email('Auto-Submitted: auto-replied\r\n' + reply('jordan@example.test', box, mail.subject, 'I am out of the office.'), { from: 'jordan@example.test', to: box })
  const waiting = async id => at((await h.view('questions')).open, x => x.id === id)
  assert.deepEqual([(await waiting(figure.id)).status, (await waiting(figure.id)).messages.length], ['open', 2])
  // The accountant's emailed answer is kept, marked with its address, and settles with one yes in Pantry.
  const words = 'Yes, the September income is complete.', sentBefore = h.mail.length
  await h.email(reply('jordan@example.test', box, mail.subject, words), { from: 'jordan@example.test', to: box })
  await h.email(reply('jordan@example.test', box, mail.subject, 'Yes'), { from: 'jordan@example.test', to: box })
  const emailed = await waiting(figure.id)
  assert.deepEqual([emailed.status, emailed.pending.from, emailed.pending.read, emailed.answer], ['confirm', 'jordan@example.test', words, ''])
  assert.equal(await boardWaiting(figure.period), beforeEmail)
  assert.deepEqual(h.mail.slice(sentBefore).map(m => [m.to].flat()[0]), ['jordan@example.test'], 'one email says the answer waits')
  await h.command('question.confirm', { id: figure.id, revision: emailed.revision, yes: true }, viewer, 403)
  await h.command('question.confirm', { id: figure.id, revision: emailed.revision, yes: true }, accountant)
  const answered = at((await h.view('questions')).settled, x => x.id === figure.id)
  assert.deepEqual([answered.status, answered.answer, answered.answered_by, answered.answered_via], ['answered', words, 'jordan@example.test', 'app'])
  assert.equal(await boardWaiting(figure.period), beforeEmail - 1)
  assert.ok(answered.messages.some(m => m.via === 'email' && m.body === words))
  // A mention can ask the current owner, keeping their answer on the deposit.
  await importStatements(h, s)
  const depositLine = (await h.view('bank/lines')).lines.find(l => l.amount_cents > 0)
  assert.ok(depositLine)
  const ownerQuestion = (await h.command('question.ask', { subjectKind: 'bank-line', subjectId: depositLine.id, question: 'What customer does this deposit belong to?', assignee: '@owner@example.test' }, accountant)).question
  assert.equal(ownerQuestion.assignee, 'owner@example.test')
  const ownerMail = h.mail.find(m => m.subject.includes(ownerQuestion.ref))
  assert.deepEqual([ownerMail.to].flat(), ['owner@example.test'])
  const ownerWaiting = await boardWaiting(ownerQuestion.period)
  await h.email(reply('jordan@example.test', box, ownerMail.subject, 'Wrong recipient.'), { from: 'jordan@example.test', to: box })
  assert.equal(await boardWaiting(ownerQuestion.period), ownerWaiting)
  await h.email(reply('owner@example.test', box, ownerMail.subject, 'This is the Cedar Studio deposit.'), { from: 'owner@example.test', to: box })
  await h.command('question.confirm', { id: ownerQuestion.id, revision: (await waiting(ownerQuestion.id)).revision, yes: true })
  const depositThread = await h.view(`questions/record?kind=bank-line&id=${depositLine.id}`)
  const ownerAnswered = depositThread.questions.find(q => q.id === ownerQuestion.id)
  assert.deepEqual([ownerAnswered.answer, ownerAnswered.answered_by, ownerAnswered.answered_via], ['This is the Cedar Studio deposit.', 'owner@example.test', 'app'])
  assert.equal(await boardWaiting(ownerQuestion.period), ownerWaiting - 1)
  const bookkeeper =await h.member('close-bookkeeper@example.test', 'bookkeeper')
  const bookkeeperQuestion = (await h.command('question.ask', { subjectKind: 'journal', subjectId: entry.id, question: 'Please confirm the opening balance.', assignee: '@close-bookkeeper@example.test' })).question
  const bookkeeperMail = h.mail.find(m => m.subject.includes(bookkeeperQuestion.ref))
  await h.email(reply('close-bookkeeper@example.test', box, bookkeeperMail.subject, 'Confirmed against the statement.'), { from: 'close-bookkeeper@example.test', to: box })
  // Someone else's yes keeps whose address the words came from.
  await h.command('question.confirm', { id: bookkeeperQuestion.id, revision: (await waiting(bookkeeperQuestion.id)).revision, yes: true })
  assert.equal((await h.view('questions', bookkeeper)).settled.find(q => q.id === bookkeeperQuestion.id).answer, 'By email from close-bookkeeper@example.test: Confirmed against the statement.')
  await h.command('member.save', { email: 'close-bookkeeper@example.test', name: 'Restricted bookkeeper', role: 'bookkeeper', bankAccounts: [] })
  assert.ok(!(await h.view('questions')).recipients.some(p => p.email === 'close-bookkeeper@example.test'))
  await h.command('question.ask', { subjectKind: 'journal', subjectId: entry.id, question: 'Restricted recipient refused.', assignee: '@close-bookkeeper@example.test' }, h.owner, 400)
  // Existing bank findings can be routed to the accountant, who uses the same supported filing choices.
  await importStatements(h, s)
  await h.command('books-agent.run', {})
  const deposit = (await h.view('questions')).open.find(x => x.kind === 'unmatched-deposit')
  assert.ok(deposit)
  await filedOnTheBankPage(h, s, boardWaiting)
  await h.command('question.assign', { id: deposit.id, assignee: 'jordan@example.test' })
  const routed = h.mail.findLast(m => m.subject.includes(deposit.ref))
  assert.deepEqual([routed.to].flat(), ['jordan@example.test'])
  // Matching a recorded posting adds no ledger activity; paying the open bill
  // projects its real payment-basis reports, including unknown 1099 methods.
  let pending = (await h.view('questions')).open
  const recorded = at(pending, q => q.subject_kind === 'bank-line' && q.choices.some(c => c.action.type === 'posting'))
  const posting = recorded.choices.find(c => c.action.type === 'posting')
  const matchEffects = (await h.command('question.preview', { id: recorded.id, choice: posting.id }, accountant)).effects
  assert.deepEqual(matchEffects.bases.accrual.before, matchEffects.bases.accrual.after)
  await h.command('question.answer', { id: recorded.id, choice: posting.id, date: matchEffects.date, previewToken: matchEffects.token }, accountant)
  await h.command('contractor.save', { contactId: s.c['Brightline Software'].id, is1099: true })
  pending = (await h.view('questions')).open
  const payable = at(pending, q => q.subject_kind === 'bank-line' && q.choices.some(c => c.action.type === 'bill'))
  const bill = payable.choices.find(c => c.action.type === 'bill')
  const paidEffects = (await h.command('question.preview', { id: payable.id, choice: bill.id }, accountant)).effects
  const before1099 = paidEffects.bases.accrual.before.contractors.vendors.find(v => v.id === s.c['Brightline Software'].id)
  const after1099 = paidEffects.bases.accrual.after.contractors.vendors.find(v => v.id === before1099.id)
  assert.equal(after1099.unrecorded - before1099.unrecorded, 64000)
  assert.equal(paidEffects.bases.cash.after.profitAndLoss.netIncome - paidEffects.bases.cash.before.profitAndLoss.netIncome, -64000)
  await h.command('question.answer', { id: payable.id, choice: bill.id, date: paidEffects.date, previewToken: paidEffects.token }, accountant)
  const taxYear = await h.view('reports/contractors?year=2026')
  assert.equal(taxYear.contractors.find(v => v.id === before1099.id).unrecorded, after1099.unrecorded)
  // The tax reports carry their server-resolved figure too, without copying tax identifiers.
  await h.command('contractor.save', { contactId: s.c['Harbor Office Rentals'].id, is1099: true })
  for (const scope of [
    { report: 'sales-tax', line: 'total', from: '2026-09-01', to: '2026-09-30', basis: 'accrual' },
    { report: 'trial-balance', line: s.acct['1000'], from: '2026-09-01', to: '2026-09-30', basis: 'accrual' },
    { report: 'trial-balance', line: JSON.stringify(['total', 'debit']), from: '2026-09-01', to: '2026-09-30', basis: 'cash' },
    { report: 'general-ledger', line: JSON.stringify([s.acct['1000'], 'closing']), from: '2026-09-01', to: '2026-09-30', basis: 'accrual' },
    { report: 'contractors', line: s.c['Harbor Office Rentals'].id, from: '2026-01-01', to: '2026-12-31', basis: 'cash' },
  ]) {
    const asked = (await h.command('question.ask', { subjectKind: 'report-line', subjectId: JSON.stringify(scope), question: 'Please confirm this report line.', assignee: 'jordan@example.test' })).question
    const source = await h.view(`questions/record?kind=report-line&id=${encodeURIComponent(JSON.stringify(scope))}`)
    assert.ok(source.questions.some(q => q.id === asked.id && q.facts.Figure && q.facts.Amount))
    assert.ok(!Object.keys(asked.facts).some(k => /TIN/i.test(k)))
  }
  // Revocation closes the email door even when a reply still has the thread reference.
  await h.db.prepare("UPDATE pt_members SET active = 0 WHERE email = ?").bind('jordan@example.test').run()
  await h.email(reply('jordan@example.test', box, routed.subject, '1'), { from: 'jordan@example.test', to: box })
  assert.ok((await h.view('questions')).open.some(x => x.id === deposit.id))
  await h.command('question.ask', { subjectKind: 'journal', subjectId: 'missing', question: 'Does this exist?', assignee: 'viewer@example.test' }, h.owner, 400)
})
