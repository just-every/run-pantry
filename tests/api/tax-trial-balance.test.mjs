import test from 'node:test'
import assert from 'node:assert/strict'
import { at, harness } from './harness.mjs'
import { downloadSpreadsheet } from '../xlsx.mjs'

test('ACCT-002 an accountant maps a fiscal year-end and the UltraTax worksheet ties to the trial balance', async t => {
  const h = await harness(); t.after(() => h.close())
  const entity = { legalName: 'Juniper Lane Design', state: 'NY', fiscalYearStart: 7, taxMethod: 'accrual', booksStart: '2025-07-01' }
  const original = await h.command('entity.save', { ...entity, entityType: 'c-corporation' })
  const path = 'year-end/2026/tax-trial-balance', xlsx = 'year-end/2026/ultratax.xlsx'
  await h.view(path, h.owner, 409)
  await h.view(xlsx, h.owner, 409)
  await h.command('entity.save', { ...entity, entityType: 's-corporation', revision: original.revision })
  await h.command('chart.start', {})
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  const accrual = await h.command('account.save', { code: '02500', name: 'Accrued & unpaid expenses', type: 'liability' })
  const post = async (date, debit, credit, amount) => {
    const draft = await h.command('journal.save-draft', { date, memo: 'Synthetic accounts', lines: [{ accountId: debit, debit: amount }, { accountId: credit, credit: amount }] })
    await h.command('journal.post', { id: draft.id, revision: draft.revision })
  }
  await post('2026-06-30', acct['1500'], acct['4000'], '1000.13')
  await post('2026-06-30', acct['6200'], accrual.id, '200.27')
  await post('2026-07-01', acct['1500'], acct['4000'], '50.03')
  const accountant = await h.member('tax-accountant@example.test', 'accountant')
  const bookkeeper = await h.member('tax-bookkeeper@example.test', 'bookkeeper', { canPost: true })
  const restricted = await h.member('tax-restricted@example.test', 'accountant', { bankAccounts: [] })
  await h.view(path, '', 401)
  await h.view(xlsx, '', 401)
  await h.view(path, restricted, 403)
  await h.view(xlsx, restricted, 403)

  const review = await h.view(path, accountant)
  assert.deepEqual([review.start, review.end, review.basis, review.unmapped], ['2025-07-01', '2026-06-30', 'accrual', 1])
  const missing = at(review.rows, row => row.id === accrual.id)
  assert.deepEqual([missing.code, missing.suggestedCode, missing.taxCode], ['02500', null, null])
  assert.match((await h.view(xlsx, accountant, 409)).error, /Map every trial balance account/)
  const save = (accountId, taxCode, revision = null, cookie = accountant, status = 200) =>
    h.command('tax-trial-balance.save', { year: 2026, accountId, taxCode, revision }, cookie, status)
  await save(accrual.id, '442', null, bookkeeper, 403)
  await save(accrual.id, '442', null, restricted, 403)
  await save(accrual.id, '442', null, '', 401)
  await save(accrual.id, '999', null, accountant, 400)
  const saved = await save(accrual.id, '442')
  await save(accrual.id, '451', null, accountant, 409)
  const rent = await save(acct['6200'], '204')
  const blank = await save(acct['1500'], '')
  assert.equal(at((await h.view(path, accountant)).rows, row => row.code === '1500').taxCode, null)
  await h.view(xlsx, accountant, 409)
  await save(acct['1500'], '425', blank.revision)

  const completed = await h.view(path, accountant)
  assert.equal(completed.unmapped, 0)
  assert.equal(at(completed.rows, row => row.id === accrual.id).revision, saved.revision)
  const overridden = at(completed.rows, row => row.code === '6200')
  assert.deepEqual([overridden.suggestedCode, overridden.taxCode, overridden.revision], ['212', '204', rent.revision])
  assert.equal((await h.view('year-end/2027/tax-trial-balance', accountant)).unmapped, 1, 'overrides belong to the selected fiscal year')
  const [head, ...rows] = await downloadSpreadsheet(h.origin, xlsx, accountant)
  assert.deepEqual(head, ['Account number', 'Description', 'Unit', 'Tax code', 'Amount'])
  assert.deepEqual(rows, [
    ['02500', 'Accrued & unpaid expenses', '1', '442', -200.27],
    ['1500', 'Equipment', '1', '425', 1000.13],
    ['4000', 'Service revenue', '1', '100', -1000.13],
    ['6200', 'Software and subscriptions', '1', '204', 200.27],
  ])
  const trial = await h.view('reports/trial-balance?to=2026-06-30&basis=accrual')
  const cents = rows.map(row => Math.round(row[4] * 100))
  assert.deepEqual(rows.map((row, index) => [row[0], cents[index]]), trial.rows.map(row => [row.code, row.net]))
  assert.equal(cents.filter(value => value > 0).reduce((sum, value) => sum + value, 0), trial.debit)
  assert.equal(-cents.filter(value => value < 0).reduce((sum, value) => sum + value, 0), trial.credit)
})
