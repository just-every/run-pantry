// A British bank's own list opens with "Balance brought forward" and ends with
// "Closing balance". Those rows hold no money. The file goes in as the bank gave
// it, and a row that lost its amount is still refused.
import assert from 'node:assert/strict'
import { studio } from './vat-quarter.mjs'

export async function printedBalances(t) {
  const { read, write, refused, bank } = await studio(t, { legalName: 'Tidewater Studio Ltd', currency: 'GBP', taxMethod: 'accrual', timeZone: 'Europe/London', booksStart: '2026-10-31' })
  const file = rows => ['Date,Description,Money out,Money in,Balance', ...rows].join('\n') + '\n'
  const week = (start, end, opening, closing, rows) => ({ bankAccountId: bank.id, fileName: start + '.csv', confirmLast4: '1234', start, end, opening, closing, content: file(rows) })
  const lines = async id => (await read('statement.inspect', { id })).lines.map(l => [l.posted_date, l.amount_cents]).sort()

  const first = await write('statement.import', week('2026-11-01', '2026-11-07', '0.00', '92.00', [
    '2026-11-01,Balance brought forward,,,0.00', '2026-11-03,HARBOR BOOKS,,100.00,100.00', '2026-11-06,ACCOUNT FEE,8.00,,92.00', '2026-11-07,Closing balance,,,92.00']))
  assert.deepEqual([first.added, await lines(first.id)], [2, [['2026-11-03', 10000], ['2026-11-06', -800]]])
  // The same bank, newest row first.
  const second = await write('statement.import', week('2026-11-08', '2026-11-14', '92.00', '80.00', [
    '2026-11-14,Closing balance,,,80.00', '2026-11-12,PAPER SHOP,20.00,,80.00', '2026-11-10,LOCAL BOOKS,,8.00,100.00', '2026-11-08,Balance brought forward,,,92.00']))
  assert.deepEqual([second.added, await lines(second.id)], [2, [['2026-11-10', 800], ['2026-11-12', -2000]]])

  // 30.00 left between these two balances and the row does not say so. Nothing of the file comes in.
  const lost = await refused('statement.import', week('2026-11-15', '2026-11-21', '80.00', '55.00', [
    '2026-11-15,Balance brought forward,,,80.00', '2026-11-17,CARD PAYMENT,,,50.00', '2026-11-20,REFUND,,5.00,55.00']))
  assert.equal(lost.code, 'invalid_record')
  assert.match(lost.next, /no amount where the balance moves/)
  // Two printed balances and nothing between them are a week in which nothing moved, but only when the opening and closing given are equal.
  const quiet = ['2026-11-15,Balance brought forward,,,80.00', '2026-11-21,Closing balance,,,80.00']
  assert.equal((await refused('statement.import', week('2026-11-15', '2026-11-21', '80.00', '70.00', quiet))).code, 'invalid_record')
  const still = await write('statement.import', week('2026-11-15', '2026-11-21', '80.00', '80.00', quiet))
  assert.deepEqual([still.added, await lines(still.id)], [0, []])
}
