// The owner of an invented Irish studio hears of a held call on their Business's
// Today. The Business signs its policy and its reads; Pantry's Worker, store and
// page are real. The mail relay is the only stand-in. A person acts only where
// `answer` says so.
import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { mailPolicy } from './business-installation.mjs'
import { approvalPolicy, error } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const relayUrl = 'https://relay.example.test/send'
/** The request a held answer carries for the Business. It names the call by its IDs and holds no words of it. */
export const carried = r => {
  const meta = r.value.result?._meta ?? {}, request = meta['com.runeditrun/business-request'] ?? error(r)?.business_request
  assert.equal(request?.tool, 'native_approval.reference', 'a held call says who can answer it: ' + JSON.stringify(error(r)))
  return request.arguments
}
/** What holds for every held call: its own title, its sum with the currency, and no record ID or raw argument in the words. */
export function readable({ state, ask }, title, commitment) {
  const words = JSON.stringify(ask)
  assert.deepEqual([state, ask.title, ask.more], ['pending', title, undefined], words)
  assert.ok(ask.lines?.length, title)
  assert.doesNotMatch(words, /[0-9a-f]{8}-[0-9a-f]{4}|[{[]\\"|undefined|null|NaN|\[object/, title)
  if (commitment?.measure) assert.ok(ask.lines.some(line => line.endsWith(`: ${commitment.currency} ${(commitment.measure / 100).toLocaleString('en', { minimumFractionDigits: 2 })}`)), words)
}

async function company(t) {
  const relayed = []
  const s = await studio(t, { legalName: 'Dockside Studio Ltd', currency: 'EUR', taxMethod: 'accrual', bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relayUrl },
    async outbound(request) { assert.equal(request.url, relayUrl); relayed.push(await request.json()); return Response.json({ messageId: '<one@relay.example.test>' }, { status: 202 }) } })
  let keys = 0
  const hold = async (name, args, key = 'today-' + ++keys) => {
    const r = await s.ask(name, { ...args, idempotency_key: key }), request = carried(r)
    assert.doesNotMatch(JSON.stringify(r.value), /customer\.example|Liffey|Paper Co/, 'the agent carries no name or address')
    assert.deepEqual([request.tool, request.business, request.owner], ['pantry.' + name, 'test-business', 'business-owner'])
    const shown = await s.today(request)
    assert.equal(shown.status, 200, name)
    return { ...request, name, args, key, ask: shown.value.ask, state: shown.value.state, standing: shown.value.standing }
  }
  const page = (id, action, body) => s.h.send(`/agents/api/approvals/${id}${action ? '/' + action : ''}`, body, { cookie: s.h.owner })
  const answer = async ({ id }, action, more = {}) => {
    const { revision, summary_sha256 } = (await page(id)).value.approval
    return page(id, action, { revision, summary_sha256, ...more })
  }
  const state = async request => (await s.today(request)).value.state
  const again = held => s.ask(held.name, { ...held.args, idempotency_key: held.key })
  const tool = async name => (await s.mcp('tools/list', {})).value.result.tools.find(t => t.name === 'pantry.' + name)
  return { ...s, relayed, hold, answer, state, again, tool }
}

export async function moneyOnToday(t) {
  const { h, ask, mcp, tool, adopt, today, hold, answer, state, again, write, acct, bank, contact, sell, buy, paidBy } = await company(t)
  const liffey = await contact('customer', 'Liffey Books')
  await contact('vendor', 'Paper Co')
  const lines = [{ description: 'Design', rate: '100', accountId: acct['4000'], taxCode: 'exempt' }]
  const sale = await sell(liffey, '2026-07-10', ['Design', '1250', 'exempt']), other = await sell(liffey, '2026-07-11', ['Repairs', '80', 'exempt'])
  const paid = await sell(liffey, '2026-07-12', ['Prints', '40', 'exempt']), receipt = await paidBy(paid, '2026-07-20', '40')
  const credit = await write('credit.issue', { invoiceId: paid.id, date: '2026-07-21', reason: 'Torn', lines: [{ ...lines[0], rate: '15' }] })
  const paper = await buy('Paper Co', 'P-1', '2026-07-12', ['Paper', '200'])
  const ahead = (await write('account.record', { code: '2300', name: 'Customers paid ahead', type: 'liability' })).id
  const vat = (await write('tax.code.record', { name: 'VAT 23%', country: 'IE', taxName: 'VAT', treatment: 'standard', rate: '23' })).id
  const into = 'Current account …1234', noMoney = 'This moves no money'
  await adopt(approvalPolicy())

  // Every kind of money call, with exactly what the owner reads.
  const asks = {
    'receipt.record': [{ invoiceId: sale.id, bankAccountId: bank.id, date: '2026-07-22', amount: '500.50', reference: 'IN 7' }, 'Liffey Books',
      [`Record money received for invoice ${sale.number} on 2026-07-22`, 'Received: EUR 500.50', 'Into ' + into, 'Reference: IN 7', 'Open on the invoice before it: EUR 1,250.00, due 2026-08-09', noMoney]],
    'receipt.reverse': [{ paymentId: receipt.id, date: '2026-07-23', reason: 'The bank took it back' }, 'Liffey Books',
      ['Reverse the receipt of 2026-07-20 on 2026-07-23', 'Owed again: EUR 40.00', 'Reason: The bank took it back', 'It paid: ' + paid.number, `Reference: IN ${paid.number} 2026-07-20`, noMoney]],
    'refund.record': [{ creditId: credit.id, bankAccountId: bank.id, date: '2026-07-24', amount: '15', reason: 'Torn on arrival' }, 'Liffey Books',
      [`Record a refund already paid against credit ${credit.number} on 2026-07-24`, 'Paid back: EUR 15.00', 'Reason: Torn on arrival', 'From ' + into, noMoney]],
    'bill.record': [{ supplier: 'Paper Co', reference: 'P-2', billDate: '2026-07-25', lines: [{ accountId: acct['6300'], amount: '75.25', description: 'Card' }] }, 'Paper Co',
      ['Enter supplier bill P-2 dated 2026-07-25, due 2026-08-24', 'Total: EUR 75.25', 'Card: EUR 75.25, account 6300 Office supplies', 'No source document', 'This pays nothing']],
    'bill.payment.record': [{ billId: paper.id, bankAccountId: bank.id, date: '2026-07-26', amount: '200', reference: 'OUT 1' }, 'Paper Co',
      ['Record a payment already made for bill P-1 on 2026-07-26', 'Paid: EUR 200.00', 'From ' + into, 'Reference: OUT 1', 'Open on the bill before it: EUR 200.00, due 2026-08-11', noMoney]],
    'payable.reverse': [{ kind: 'bill', id: paper.id, date: '2026-07-27', reason: 'Entered twice' }, 'Paper Co',
      ['Reverse bill P-1 of 2026-07-12 on 2026-07-27', 'Reversed: EUR 200.00', 'Reason: Entered twice', noMoney]],
    'invoice.issue': [{ customerId: liffey, issueDate: '2026-07-28', lines }, 'Liffey Books',
      ['Issue an invoice dated 2026-07-28, due 2026-08-27', 'Total with tax: EUR 100.00', 'Design: EUR 100.00, account 4000 Service revenue, tax exempt', 'Nothing is sent to the customer']],
    'invoice.void': [{ invoiceId: other.id, date: '2026-07-28', reason: 'Sold twice' }, 'Liffey Books',
      [`Void invoice ${other.number} on 2026-07-28`, 'Taken off what they owe: EUR 80.00', 'Reason: Sold twice', 'Pantry has no record that the customer was sent this invoice']],
    'credit.issue': [{ invoiceId: sale.id, date: '2026-07-29', reason: 'One page dropped', lines }, 'Liffey Books',
      [`Credit invoice ${sale.number} on 2026-07-29`, 'Credit with tax: EUR 100.00', 'Reason: One page dropped', 'The invoice: EUR 1,250.00, of which EUR 1,250.00 is open', 'Design: EUR 100.00, account 4000 Service revenue, tax exempt', noMoney]],
    'deposit.record': [{ customerId: liffey, bankAccountId: bank.id, liabilityAccountId: ahead, date: '2026-07-30', amount: '60', currency: 'EUR', fee: { amount: '3', accountId: acct['6400'] }, reference: 'AHEAD', memo: 'Autumn prints' }, 'Liffey Books',
      ['Record money a customer paid ahead on 2026-07-30', 'Held for them: EUR 63.00', 'For: Autumn prints', 'Reference: AHEAD', 'Into ' + into, 'The bank kept: EUR 3.00', 'Held in 2300 Customers paid ahead', noMoney]],
    'journal.record': [{ date: '2026-07-31', memo: 'Owner paid for software', lines: [{ accountId: acct['6200'], debit: '100' }, { accountId: acct['2200'], debit: '23', taxCode: vat, taxSide: 'purchases', taxNet: '100' }, { accountId: acct['3000'], credit: '123' }] }, undefined,
      ['Post an entry on 2026-07-31', 'Total of each side: EUR 123.00', 'Memo: Owner paid for software', 'Debit 6200 Software and subscriptions: EUR 100.00', 'Debit 2200 Sales tax payable: EUR 23.00, tax VAT 23% on purchases of EUR 100.00', 'Credit 3000 Owner\'s equity: EUR 123.00']],
  }
  const requests = {}
  for (const [name, [args, subject, words]] of Object.entries(asks)) {
    const held = requests[name] = await hold(name, args)
    assert.deepEqual([held.state, held.standing, held.ask], ['pending', false, { title: (await tool(name)).title,...(subject ? { subject } : {}), lines: words }], name)
  }

  // Nobody else reads it: another key, another agent or another decision learns nothing.
  const one = requests['receipt.record'], { privateKey: stranger } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  assert.equal((await today(one, stranger)).status, 401)
  for (const wrong of [{ actor: 'another-agent' }, { decision: requests['bill.record'].decision }]) assert.equal((await today({ ...one, ...wrong })).status, 404)

  // A yes runs the call once, pressed twice at the same moment and asked for again.
  const count = (table, where = '1') => h.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).first('n')
  const payments = await count('pt_payments')
  const pressed = await Promise.all([answer(one, 'approve'), answer(one, 'approve')])
  assert.ok(pressed.some(r => r.value.approval?.state === 'executed'), JSON.stringify(pressed.map(r => r.value)))
  const [first, second] = [await again(one), await again(one)].map(r => r.value.result)
  assert.deepEqual([first.structuredContent, await count('pt_payments'), await state(one)], [second.structuredContent, payments + 1, 'executed'])

  // A No reaches the agent with the owner's reason, and nothing is booked.
  const no = requests['bill.payment.record']
  assert.equal((await answer(no, 'reject', { reason: 'Already paid by card in July.' })).value.approval.state, 'rejected')
  const told = error(await again(no))
  assert.deepEqual([told.code, told.reason, await count('pt_payments'), await state(no)], ['approval_rejected', 'Already paid by card in July.', payments + 1, 'rejected'])

  // What the yes was asked about has changed: it runs nothing, and the Business hears that it ended.
  const stale = requests['credit.issue']
  assert.equal(await state(stale), 'ended')
  assert.equal((await answer(stale, 'approve')).value.approval.code, 'approval_evidence_changed')
  assert.equal(await count('pt_invoices', `credit_for='${sale.id}'`), 0)

  // A stricter rule and Pause win over a request that waits.
  const ruled = requests['deposit.record'], sent = requests['journal.record']
  await adopt({ ...approvalPolicy(), rules: [...approvalPolicy().rules, { id: 'no-books', class: 'commitment', do: 'blocked' }] })
  assert.equal(await state(ruled), 'ended')
  assert.equal((await answer(ruled, 'approve')).value.approval.code, 'policy_blocked')
  await adopt(approvalPolicy(), { paused: true })
  assert.equal((await today(sent)).status, 404)
  assert.equal(await count('pt_customer_deposits'), 0)

  // A read that waits says what it would show, and a yes shows it. A record's link carries the request too.
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'approval', approver: ['sponsor'], wait: 'P1D' }] })
  for (const [call, words] of [
    [() => ask('recurring.inspect', {}), { title: 'List what repeats', lines: ['See every repeating invoice, bill and journal: for whom, how much and when next'] }],
    [() => ask('deliveries.inspect', { invoice: sale.id }), { title: 'See what a customer was sent for an invoice', subject: 'Liffey Books', lines: [`See each message sent about invoice ${sale.number}, and its next reminder`] }],
    [() => mcp('resources/read', { uri: 'pantry://bill/P-1' }), { title: 'Supplier bill', lines: ['Record: pantry://bill/P-1'] }],
  ]) {
    const held = await call(), request = held.value.error ? held.value.error.data.business_request.arguments : carried(held)
    assert.deepEqual((await today(request)).value.ask, words)
    assert.equal((await answer(request, 'approve')).value.approval.state, 'executed')
  }
}

export async function firstMailOnToday(t) {
  const { h, tool, adopt, relayed, hold, answer, state, again, ask, write, contact, sell, lasting } = await company(t)
  // The owner enters these customers. The one an agent enters is named below.
  const customer = async name => (await h.command('contact.save', { kind: 'customer', name, email: name.toLowerCase().replaceAll(' ', '.') + '@customer.example' })).id
  const sale = async name => sell(await customer(name), '2026-07-10', ['Design', '100', 'exempt'])
  const to =name => relayed.filter(m => m.to === name.toLowerCase().replaceAll(' ', '.') + '@customer.example')
  const need = async name => (await tool(name))._meta['com.runeditrun/standing']?.map(kind => kind.yes)
  const takeBack = async surface => {
    const { id } = (await lasting()).find(row => row.surface === surface)
    assert.equal((await h.send(`/agents/api/standing/${id}/take-back`, {}, { cookie: h.owner })).status, 200)
  }
  const mail = 'pantry.invoices.send', follow = 'pantry.reminders.start'

  // The company lets agents do everything, and no rule of its owner names mail. The first mail to a customer still waits for the owner, in its exact words.
  await adopt(autonomousPolicy())
  assert.deepEqual([await need('invoice.send'), await lasting()], [['needed', 'needed'], []])
  const ada = await sale('Ada Byrne'), no = await hold('invoice.send', { invoiceId: ada.id })
  assert.deepEqual([no.state, no.standing, no.ask.title, no.ask.subject, no.ask.to], ['pending', true, 'Email an issued invoice to its customer', 'Ada Byrne', ['ada.byrne@customer.example']])
  assert.match(no.ask.lines[0], new RegExp(`^Email invoice ${ada.number}, 100\\.00 EUR due 2026-08-09, to 1 billing contact$`))
  assert.match(no.ask.allows, /^Agents may email your customers their issued invoices/)
  assert.equal((await answer(no, 'reject', { reason: 'Ada pays cash.' })).value.approval.state, 'rejected')
  assert.equal(error(await again(no)).reason, 'Ada pays cash.')
  assert.equal(relayed.length, 0)

  // A yes for this one only sends it once. The next one asks again, and a lasting yes covers the ones after it.
  const ben = await hold('invoice.send', { invoiceId: (await sale('Ben Casey')).id })
  assert.equal((await answer(ben, 'approve')).value.approval.state, 'executed')
  const [letter] = to('Ben Casey')
  const link = /http\S+/g, shown = ben.ask.text.split('\n\n'), wentOut = `Subject: ${letter.subject}\n\n${letter.text.trim()}`.split('\n\n')
  assert.deepEqual(shown.map(p => p.replace('[the customer’s private link]', 'LINK')), wentOut.map(p => p.replace(link, 'LINK')), 'the owner read the words that went out')
  const cy = await hold('invoice.send', { invoiceId: (await sale('Cy Dunne')).id })
  const both = await Promise.all([answer(cy, 'approve', { yes: 'standing' }), answer(cy, 'approve', { yes: 'standing' })])
  assert.ok(both.some(r => r.value.approval?.state === 'executed'))
  assert.equal((await again(cy)).value.result.structuredContent.accepted, 1)
  assert.deepEqual([to('Cy Dunne').length, (await lasting()).map(row => row.surface), await need('invoice.send'), await state(cy)], [1, [mail], ['standing', 'needed'], 'executed'])
  assert.equal((await write('invoice.send', { invoiceId: (await sale('Dee Egan')).id })).accepted, 1)

  // An address the agent entered itself needs one yes of its own, which says so. After it, the lasting yes covers that customer too.
  const ivy = await contact('customer', 'Ivy Jordan'), toIvy = async () => ({ invoiceId: (await sell(ivy, '2026-07-10', ['Design', '100', 'exempt'])).id })
  const entered = await hold('invoice.send', await toIvy())
  assert.match(entered.ask.allows, /also to addresses that agents entered/)
  assert.ok(entered.ask.lines.includes('Entered by an agent, and you have approved no mail there yet: ivy.jordan@customer.example'), JSON.stringify(entered.ask.lines))
  assert.equal((await answer(entered, 'approve')).value.approval.state, 'executed')
  assert.equal((await write('invoice.send', await toIvy())).accepted, 1)

  // Reminders for an invoice the customer already has are a kind of their own. A day before its last reminder asks nothing new.
  // An invoice whose reminders all lie more than 30 days back starts none, so there is nothing to ask.
  const late = await write('invoice.delivered', { invoiceId: (await sale('Ena Flood')).id, date: '2026-07-11', how: 'By post' })
  assert.equal(late.reminders.state, 'ended')
  const day = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10)
  const eve = await sell(await customer('Eve Foley'), day, ['Design', '100', 'exempt']), given = { invoiceId: eve.id, date: day, how: 'By post' }
  const starts = await hold('invoice.delivered', given)
  assert.deepEqual([starts.standing, starts.ask.title, starts.ask.subject], [true, 'Record that the customer already has an invoice', 'Eve Foley'])
  assert.match(starts.ask.allows, /^Agents may start Pantry’s payment reminders/)
  assert.equal((await answer(starts, 'approve', { yes: 'standing' })).value.approval.state, 'executed')
  assert.deepEqual((await lasting()).map(row => row.surface).sort(), [mail, follow])

  // Company rules win over a lasting yes: a rule that asks, a daily limit and a rule that forbids.
  const rules = (...more) => ({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules, ...more] })
  const askMail = { id: 'ask-mail', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }
  await adopt(rules(askMail))
  assert.equal((await hold('invoice.send', { invoiceId: (await sale('Fay Glynn')).id })).standing, false)
  await adopt(rules({ id: 'no-mail', class: 'external', do: 'blocked' }))
  const gil = { invoiceId: (await sale('Gil Hayes')).id }
  assert.equal(error(await ask('invoice.send', { ...gil, idempotency_key: 'forbidden' })).code, 'policy_blocked')
  // Starting reminders is mail too. With them stopped, the day the customer got the invoice can still be recorded.
  const jon = { invoiceId: (await sell(await customer('Jon Keane'), day, ['Design', '100', 'exempt'])).id }
  assert.equal(error(await ask('invoice.delivered', { ...given, ...jon, idempotency_key: 'reminding' })).code, 'policy_blocked')
  await write('reminders.stop', { ...jon, reason: 'The company mails nobody' })
  assert.equal((await write('invoice.delivered', { ...given, ...jon })).reminders.state, 'stopped')
  // The owner's own rule for mail is their yes already, and it asks nothing up to its limit for the day.
  // Five went out and one start of reminders ran so far today, so a limit of seven leaves room for one.
  await adopt(rules(askMail, { ...mailPolicy().rules.at(-1), seed: 'pantry', max_per_day: 7 }))
  assert.deepEqual([(await write('invoice.send', gil)).accepted, to('Gil Hayes').length], [1, 1])
  const over = await hold('invoice.send', { invoiceId: (await sale('Ita Kane')).id })
  assert.deepEqual([over.standing, to('Ita Kane').length], [false, 0])

  // Taken back, the next one asks again.
  await adopt(autonomousPolicy())
  await takeBack(mail)
  assert.deepEqual((await lasting()).map(row => row.surface), [follow])
  assert.equal((await hold('invoice.send', { invoiceId: (await sale('Hal Irwin')).id })).standing, true)
  assert.equal(to('Hal Irwin').length, 0)
}
