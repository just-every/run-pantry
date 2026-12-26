import assert from 'node:assert/strict'
import { decide, error, result } from './close-routine.mjs'
import { payoutApprovals } from './payout-activity.mjs'
import { balances, close } from './payout-months.mjs'
import { studio } from './vat-quarter.mjs'

export async function transferReversal(t, locked = false) {
  const shop = await studio(t, { legalName: 'Synthetic Studio', currency: 'EUR', taxMethod: 'accrual' })
  const { h, ask, read, write, adopt, bank, acct } = shop
  const july = '2026-07-31', august = '2026-08-31', reversed = '2026-08-06', corrected = '2026-08-12'
  const statement = { bankAccountId: bank.id, confirmLast4: '1234', opening: '0' }
  const inspect = period => read('close.inspect', { period })
  if (locked) {
    const empty = await write('statement.import', { ...statement, fileName: 'july.csv', start: '2026-07-01', end: july,
      closing: '0', content: 'Date,Description,Amount\n' })
    await close(shop, empty.id)
  }
  const julyClose = await inspect('2026-07')
  assert.equal(julyClose.status, locked ? 'locked' : 'open')
  // Only the corrected transfer arrives near the bank deposit.
  const deposit = await write('statement.import', { ...statement, fileName: 'august.csv', start: '2026-08-01', end: august,
    closing: '10', content: 'Date,Description,Amount\n2026-08-12,Square payout,10.00\n' })
  const { approve, journal, events } = await payoutApprovals(h, adopt)
  const sale = { id: 'admission', type: 'sale', date: july, gross: '10' }
  const record = (key, arrivalDate) => () => ask('payout.record', { bankAccountId: bank.id, idempotency_key: key,
    payout: { id: 'po_admission', provider: 'square', currency: 'EUR', amount: '10', arrivalDate }, lines: [sale] })
  const resolve = key => () => ask('payout.resolve', { lineId: sale.id, accountId: acct['4000'], reason: 'Door sale', idempotency_key: key })
  const original = record('first', '2026-08-03'), settle = resolve('settle'), correct = record('correct', corrected)
  const check = state => state.checks.find(c => c.key === 'payouts')
  const first = await approve(original)
  assert.deepEqual([first.state, first.bankMatch, first.lines[0].status], ['booked-with-lines-waiting', null, 'waiting'])
  const wait = [{ id: sale.id, date: july, amount: 1000 }]
  assert.deepEqual(check(await inspect('2026-08')).waiting, wait)
  assert.deepEqual(await balances(h, august), { 1000: 1000, 'Square payouts': -1000 })
  const undo = await approve(() => ask('journal.reverse', { id: first.journalId, date: reversed,
    memo: 'Wrong arrival date', idempotency_key: 'reverse' }))
  await h.restart()
  assert.deepEqual(result(await original()), first)
  assert.deepEqual(await balances(h, august), {})
  assert.deepEqual(check(await inspect('2026-08')).waiting, wait)
  const history = await events()
  assert.equal(history.length, 1)
  const pending = await approve(settle)
  const entries = await journal()
  assert.equal(entries.length, 3)
  assert.equal(entries.find(e => e.id === first.journalId).reversed_by_id, undo.id)
  assert.equal(entries.find(e => e.id === undo.id).reverses_id, first.journalId)
  const [line] = pending.lines
  assert.deepEqual([line.id, line.date, line.status, line.gross, line.bookedOn], [sale.id, july, 'matched', 1000, locked ? first.arrivalDate : undefined])
  const signed = entry => entry.lines.map(l => [l.account_code, l.debit_cents - l.credit_cents])
  const posted = entries.find(e => e.id === line.record.journalId)
  assert.deepEqual([posted.entry_date, posted.source_id], [locked ? first.arrivalDate : july, sale.id])
  assert.deepEqual(signed(posted), [['1050', 1000], ['4000', -1000]])
  const inClearing = { 'Square payouts': 1000, 4000: -1000 }
  async function evidence(receipt, beforeCorrection) {
    assert.deepEqual([receipt.id, receipt.amount, receipt.explained.sales], [first.id, 1000, 1000])
    assert.deepEqual([receipt.matched, receipt.waiting, receipt.waitingAmount, receipt.lines], [1, 0, 0, [line]])
    assert.deepEqual(await balances(h, july), locked ? {} : inClearing)
    assert.deepEqual(await balances(h, august), beforeCorrection ? inClearing : { 1000: 1000, 4000: -1000 })
    const month = await inspect('2026-08')
    assert.deepEqual([check(month).ok, check(month).waiting, month.bank?.agrees], [true, undefined, beforeCorrection ? false : undefined])
    const proof = await read('statement.inspect', { id: deposit.id })
    assert.equal(proof.lines[0].match_id, receipt.bankMatch)
    if (locked) assert.deepEqual(await inspect('2026-07'), julyClose)
    else assert.equal(check(await inspect('2026-07')).waiting, undefined)
    assert.deepEqual(result(await original()), first)
    return proof
  }
  await evidence(pending, true)
  assert.deepEqual([pending.state, pending.existing, pending.journalId, pending.bankMatch], ['transfer-reversed', false, undefined, null])
  assert.deepEqual(pending.reversedTransfer, { journalId: first.journalId, reversalId: undo.id, reversedOn: reversed })
  assert.match(pending.next, /pantry\.payout\.record.*new idempotency_key/)
  if (locked) assert.doesNotMatch(pending.bookedAfterTheirMonth.next, /nothing is left/i)
  await h.restart()
  assert.deepEqual(result(await settle()), pending)
  assert.deepEqual(await approve(resolve('fresh')), { ...pending, existing: true })
  if (locked) assert.equal(error(await record('closed', july)()).code, 'period_locked')
  assert.deepEqual(await journal(), entries)
  assert.deepEqual(await events(), history)

  const request = await correct()
  assert.deepEqual(await journal(), entries)
  const review = await decide(h, request, 'approve')
  assert.equal(review.state, 'executed')
  assert.equal(review.classes.find(c => c.class === 'commitment').facts.measure, 1000)
  assert.match(review.summary.items.join(' '), /reversed on 2026-08-06/)
  const done = result(await correct())
  assert.deepEqual([done.state, done.existing, done.arrivalDate, done.reversedTransfer, done.next], ['booked', false, corrected, undefined, undefined])
  assert.ok(done.bankMatch)
  await h.restart()
  assert.deepEqual(result(await settle()), pending)
  assert.deepEqual(result(await correct()), done)
  assert.deepEqual(await approve(record('repeat', corrected)), { ...done, existing: true })
  assert.deepEqual(await approve(resolve('again')), { ...done, existing: true })
  const blocked = await shop.refused('journal.reverse', { id: done.journalId, date: corrected, memo: 'Check matched deposit' })
  assert.equal(blocked.code, 'books_conflict')
  const proof = await evidence(done, false)
  const final = await journal()
  assert.deepEqual(final.slice(1), entries)
  const [replacement] = final
  assert.deepEqual([replacement.id, replacement.entry_date, replacement.source_id, replacement.reversed_by_id], [done.journalId, corrected, first.id, null])
  assert.deepEqual(signed(replacement), [['1050', -1000], ['1000', 1000]])
  assert.deepEqual(proof.postings.filter(p => p.match_id === done.bankMatch).map(p => p.id), [replacement.lines[1].id])
  const activity = await events()
  assert.deepEqual(activity.slice(0, -1), history)
  assert.equal(JSON.parse(activity.at(-1).detail).lines, 0)
}
