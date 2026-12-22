// A statement arrives after its payments were already recorded: the owner is
// asked to match the two, and only a line the books lack is called missing.
import assert from 'node:assert/strict'
import { at, books, harness } from './harness.mjs'

export async function recordedPaymentsAreAskedToBeMatched(t) {
  const h = await harness({ clock: '2026-11-10T12:00:00.000Z' }); t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2025-12-31', openingBalance: '0' })
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Harbor Hosting' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Henderson' })
  const spend = async (date, memo, amount) => {
    const draft = await h.command('journal.save-draft', { date, memo, lines: [{ accountId: acct['6300'], debit: amount }, { accountId: acct['1000'], credit: amount }] })
    return h.command('journal.post', { id: draft.id, revision: draft.revision })
  }

  // Both payments are dated more than a week before the bank shows them, so the import leaves them unmatched.
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'HH-1', billDate: '2026-09-01', post: true, lines: [{ description: 'Hosting', accountId: acct['6000'], amount: '59.99' }] })
  await h.command('payment.record', { direction: 'paid', contactId: vendor.id, date: '2026-09-23', amount: '59.99', bankAccountId: bank.id, reference: 'HH-1', allocations: [{ targetId: bill.id, amount: '59.99' }] })
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-25', amount: '500.00', bankAccountId: bank.id, reference: 'DEP-1' })
  await spend('2026-10-05', 'Parking for the fair', '40.00')
  const undone = await spend('2026-10-07', 'Entered by mistake', '25.00')
  await h.command('journal.reverse', { id: undone.id, revision: undone.revision, date: '2026-10-07', memo: 'Entered by mistake' })
  await spend('2026-10-09', 'Courier', '15.00')

  await h.command('statement.import', {
    bankAccountId: bank.id, fileName: 'october.csv', opening: '0', closing: '228.01', start: '2026-10-01', end: '2026-10-12', confirmLast4: '4821',
    content: 'Posting Date,Description,Amount\n10/02/2026,HARBOR HOSTING,-59.99\n10/03/2026,HENDERSON DEPOSIT,500.00\n10/05/2026,CITY PARKING,-40.00\n10/06/2026,CITY PARKING LOT 2,-40.00\n' +
      '10/07/2026,TOOL STORE,-25.00\n10/09/2026,SPEEDY COURIER,-15.00\n10/10/2026,SPEEDY COURIER AGAIN,-15.00\n10/12/2026,PRINT SHOP,-77.00\n',
  })
  const bankLines = (await h.view('bank/lines')).lines
  const line = description => at(bankLines, l => l.description === description)
  const courier = at((await h.view('journal')).entries, e => e.memo === 'Courier')
  await h.command('match.approve', { bankLineIds: [line('SPEEDY COURIER').id], journalLineIds: [at(courier.lines, l => l.account_id === acct['1000']).id] })

  const settings = (await h.view('questions')).agent.settings
  await h.command('books-agent.save', { ...settings, emailOn: true, perDay: 20, depositDays: 0, fileDays: 0 })
  await h.command('books-agent.run', {})
  const asked = async description => at((await h.view('questions')).open, q => q.subject_kind === 'bank-line' && q.facts['The bank says'] === description)
  const mailed = q => at(h.mail, m => m.subject.includes(q.ref)).text

  for (const description of ['HARBOR HOSTING', 'HENDERSON DEPOSIT', 'CITY PARKING']) {
    const q = await asked(description)
    assert.match(q.question, /^Match the .+, recorded (Sep|Oct) \d+, 2026\?$/, description)
    assert.ok(q.facts['Already recorded'], description)
    assert.deepEqual(q.choices.map(c => c.action.type), ['posting'], description)
    assert.match(mailed(q), /only needs matching to that entry/)
    assert.doesNotMatch(mailed(q), /is missing from your reports|cannot tell whether it is income/)
  }
  // One entry accounts for one line; a reversed entry and a matched one account for none.
  const second = await asked('CITY PARKING LOT 2')
  assert.match(second.why, /so it is missing from your reports\. Parking for the fair, recorded Oct 5, 2026, already accounts for another \$40\.00 line, on Oct 5, 2026/)
  assert.ok(!second.choices.some(c => c.action.type === 'posting'))
  for (const description of ['TOOL STORE', 'SPEEDY COURIER AGAIN', 'PRINT SHOP']) {
    const q = await asked(description)
    assert.match(q.why, /so it is missing from your reports\.$/, description)
    assert.equal(q.facts['Already recorded'], undefined, description)
  }

  // Recorded after Pantry asked: the same question says so, and the numbers already mailed keep their meaning.
  const before = await asked('PRINT SHOP')
  await spend('2026-10-11', 'Flyers', '77.00')
  await h.command('books-agent.run', {})
  const after = await asked('PRINT SHOP')
  assert.equal(after.id, before.id)
  assert.match(after.question, /^Match the .+ to Flyers, recorded Oct 11, 2026\?$/)
  assert.deepEqual(after.choices.slice(0, -1), before.choices)
  const match = after.choices.at(-1)
  assert.equal(match.action.type, 'posting')
  await h.command('books-agent.run', {})
  assert.equal((await asked('PRINT SHOP')).revision, after.revision, 'an unchanged finding is left alone')

  const entries = (await h.view('journal')).entries.length
  const answer = { id: after.id, choice: match.id }, { effects } = await h.command('question.preview', answer)
  assert.equal((await h.command('question.answer', { ...answer, date: effects.date, previewToken: effects.token })).question.status, 'filed')
  assert.equal((await h.view('journal')).entries.length, entries, 'matching posts nothing')
}
