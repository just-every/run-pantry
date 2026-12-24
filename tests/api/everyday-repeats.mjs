// Ordinary weeks repeat themselves: the same fuel bill every week, two equal
// postage labels in one day. Pantry asks only where one bill may have been paid
// twice, and records an equal purchase once it is called separate.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, error } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

export async function everydayRepeats(t) {
  const { h, adopt, ask, read, write, refused, acct, bank, contact, buy, paid } = await studio(t, { legalName: 'Corner Courier LLC', currency: 'USD', taxMethod: 'accrual' })
  const asked = async () => {
    await h.command('books-agent.run', {})
    return (await h.view('questions')).open.filter(q => q.kind === 'duplicate-payment').map(q => q.question).sort()
  }
  const pay = (vendor, date, reference, billId) => h.command('payment.record', { direction: 'paid', contactId: vendor, date, amount: '80', bankAccountId: bank.id, reference, ...(billId ? { allocations: [{ targetId: billId, amount: '80' }] } : {}) })

  // Three weeks of fuel, each with a reference of its own. Another supplier's two bills share one bank reference.
  const fuel = await contact('vendor', 'Fuel Stop'), toner = await contact('vendor', 'Toner Co')
  for (const [n, day] of [['F-1', '2026-07-03'], ['F-2', '2026-07-10'], ['F-3', '2026-07-17']]) await paid(await buy('Fuel Stop', n, day, ['Fuel', '80']), day, '80')
  for (const [n, day] of [['T-1', '2026-07-04'], ['T-2', '2026-07-05']]) await pay(toner, day, 'AUTOPAY', (await buy('Toner Co', n, day, ['Toner', '80'])).id)
  assert.deepEqual(await asked(), [])

  // One bill paid in two equal parts, a missing reference and an equal one are still asked about.
  // The later payment is entered first, and each date keeps its own reference.
  const half = await contact('vendor', 'Half Co'), blank = await contact('vendor', 'Blank Co'), equal = await contact('vendor', 'Equal Co')
  const split = await buy('Half Co', 'H-1', '2026-07-01', ['Van repair', '160'])
  await pay(half, '2026-07-09', 'CHK-2', split.id); await pay(half, '2026-07-06', 'CHK-1', split.id)
  await pay(blank, '2026-07-08', 'B-2'); await pay(blank, '2026-07-07', '')
  await pay(equal, '2026-07-11', 'WIRE 7'); await pay(equal, '2026-07-12', 'wire-7')
  assert.deepEqual(await asked(), [
    'Did you pay Blank Co $80.00 twice, on Jul 7, 2026 (no reference) and Jul 8, 2026 (reference B-2)?',
    'Did you pay Equal Co $80.00 twice, on Jul 11, 2026 (reference WIRE 7) and Jul 12, 2026 (reference wire-7)?',
    'Did you pay Half Co $80.00 twice, on Jul 6, 2026 (reference CHK-1) and Jul 9, 2026 (reference CHK-2)?',
  ])
  assert.equal((await read('investigation.inspect', { period: '2026-07', asOf: '2026-07-31' })).issues.filter(i => i.kind === 'duplicate-payment').length, 3)
  assert.ok(fuel)

  // One form sent twice at once, and again after its answer was lost, records one payment. Two forms record two equal ones.
  const cash = await contact('vendor', 'Cash Co'), form = requestId => h.send('/api/pantry/command/payment.record', { direction: 'paid', contactId: cash, date: '2026-07-14', amount: '12', bankAccountId: bank.id, requestId }, { cookie: h.owner })
  const [one, other] = [crypto.randomUUID(), crypto.randomUUID()]
  const answered = [...await Promise.all([form(one), form(one)]), await form(one), await form(other)]
  assert.deepEqual(answered.map(r => [r.status, r.value.id]), [[200, one], [200, one], [200, one], [200, other]])
  assert.equal((await h.db.prepare('SELECT count(*) n FROM pt_payments WHERE contact_id = ?').bind(cash).first()).n, 2)

  // Two postage labels, equal to the cent, on one day under one memo.
  const label = { date: '2026-07-20', memo: 'Postage label', lines: [{ accountId: acct['6300'], debit: '9.85' }, { accountId: acct['1000'], credit: '9.85' }] }
  const labels = async () => (await h.db.prepare("SELECT id FROM pt_journal_entries WHERE memo = 'Postage label'").all()).results.length
  const first = (await read('journal.record', { ...label, idempotency_key: 'label-1' })).id
  assert.equal((await read('journal.record', { ...label, idempotency_key: 'label-1' })).id, first, 'the same call answers with the same entry')
  const repeat = await refused('journal.record', label)
  assert.equal(repeat.code, 'already_recorded')
  assert.match(repeat.next, new RegExp(`new idempotency_key and separateFrom set to ${first}\\. The memo can stay the same`))
  assert.equal(await labels(), 1)
  const second = (await read('journal.record', { ...label, separateFrom: first, idempotency_key: 'label-2' })).id
  assert.notEqual(second, first)
  // Sent again, under its own key or as a stranger under a new one, the second label still records once.
  assert.equal((await read('journal.record', { ...label, separateFrom: first, idempotency_key: 'label-2' })).id, second)
  assert.match((await refused('journal.record', { ...label, separateFrom: first })).next, new RegExp(`separateFrom set to ${second}`))
  assert.match((await refused('journal.record', { ...label, memo: 'Other postage', separateFrom: first })).next, /Leave separateFrom out/)
  assert.equal(await labels(), 2)
  // At one moment, one of two equal calls posts.
  await Promise.all(['a', 'b'].map(k => ask('journal.record', { ...label, separateFrom: second, idempotency_key: 'race-' + k })))
  assert.equal(await labels(), 3)

  // The card is paid from checking. Pantry pairs the two lines by itself while the
  // bookkeeper still reads that an entry is missing, so the typed one would be the second.
  const ledger = (await write('account.record', { code: '2150', name: 'Company card', type: 'liability', subtype: 'bank' })).id
  const card = await write('bank_account.record', { name: 'Company card', institution: 'Synthetic Bank', accountId: ledger, numberLast4: '9921', openingDate: '2026-07-31', openingBalance: '-500' })
  const file = (account, last4, line, opening, closing) => ({ bankAccountId: account.id, fileName: last4 + '.csv', content: 'Date,Description,Amount\n' + line + '\n', start: '2026-08-01', end: '2026-08-31', opening, closing, confirmLast4: last4 })
  await write('statement.import', file(bank, '1234', '2026-08-20,CARDMEMBER SERVICES PAYMENT 9921,-500.00', '0', '-500'))
  // An owner who is asked about a statement reads what Pantry books from its lines afterwards.
  await adopt(approvalPolicy())
  const held = await ask('statement.import', { ...file(card, '9921', '2026-08-20,PAYMENT RECEIVED THANK YOU,500.00', '-500', '0'), idempotency_key: 'card-statement' })
  const { approval } = (await h.send('/agents/api/approvals/' + error(held).approval.id, undefined, { cookie: h.owner })).value
  assert.deepEqual(approval.summary.items.slice(-2), ['Pantry then books transfers between your own accounts from these lines', 'It also books the lines your standing permissions cover, without asking again'])
  assert.equal((await decide(h, held, 'approve')).state, 'executed')
  await adopt(autonomousPolicy())
  const owed = async () => (await read('balances.inspect', { asOf: '2026-08-31' })).accounts.find(a => a.code === '2150')?.balance ?? 0
  assert.equal((await read('costs.inspect', { from: '2026-08-01', to: '2026-08-31' })).notCosts[0].kind, 'transfer')
  await h.cron()
  assert.equal(await owed(), 50000)
  // The entry Pantry booked by itself names the agent that loaded both statements.
  const booked = await h.db.prepare("SELECT id FROM pt_journal_entries WHERE prepared_by = 'pantry:transfers'").first()
  const loaded = (await h.view('reports/record/entry/' + booked.id)).audit.filter(e => e.action === 'statement.import')
  assert.deepEqual(loaded.map(e => [e.actor_kind, JSON.parse(e.detail).file]), [['agent', '1234.csv'], ['agent', '9921.csv']])
  const payment = { date: '2026-08-20', memo: 'Card paid from checking', lines: [{ accountId: ledger, debit: '500.00' }, { accountId: acct['1000'], credit: '500.00' }] }
  const again = await refused('journal.record', payment)
  assert.equal(again.code, 'already_recorded')
  assert.match(again.next, /found both sides of this transfer.*Nothing is left to match/)
  assert.equal(await owed(), 50000)
  await write('journal.record', { ...payment, separateFrom: /separateFrom set to ([\w-]+)/.exec(again.next)[1] })
  assert.equal(await owed(), 100000)
}
