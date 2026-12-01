import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { at, harness } from './harness.mjs'
import { downloadSpreadsheet } from '../xlsx.mjs'

test("ACCT-002 reconciles and scopes the Form 1120-S worksheet", t => runJourneys(t, [
  ['ACCT-002 an accountant maps a fiscal year-end and the UltraTax worksheet ties to the trial balance', acctAnAccountantMapsAFiscalYearEnd],
  ['ACCT-002 chart accounts, sessions and mappings are isolated to their installation', acctChartAccountsSessionsAndMappingsAreIsolated],
]))

async function acctAnAccountantMapsAFiscalYearEnd(t) {
  const h = await harness(); t.after(() => h.close())
  const entity = { legalName: 'Juniper Lane Design', state: 'NY', fiscalYearStart: 7, taxMethod: 'accrual', booksStart: '2025-01-01' }
  const original = await h.command('entity.save', { ...entity, entityType: 'c-corporation' })
  const path = 'year-end/2026/tax-trial-balance', xlsx = 'year-end/2026/ultratax.xlsx'
  await h.view(path, h.owner, 409)
  await h.view(xlsx, h.owner, 409)
  const corporation = await h.command('entity.save', { ...entity, entityType: 's-corporation', revision: original.revision })
  await h.command('chart.start', {})
  const acct = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  const accrual = await h.command('account.save', { code: '02500', name: 'Accrued & unpaid expenses', type: 'liability' })
  const post = async (date, debit, credit, amount) => {
    const draft = await h.command('journal.save-draft', { date, memo: 'Synthetic accounts', lines: [{ accountId: debit, debit: amount }, { accountId: credit, credit: amount }] })
    await h.command('journal.post', { id: draft.id, revision: draft.revision })
  }
  await post('2025-06-30', acct['1500'], acct['4000'], '150.41')
  await post('2025-06-30', acct['6300'], acct['1500'], '13.08')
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
  assert.deepEqual([review.start, review.end, review.basis, review.unmapped, review.priorEarnings], ['2025-07-01', '2026-06-30', 'accrual', 1, 13733])
  const missing = at(review.rows, row => row.id === accrual.id)
  assert.deepEqual([missing.code, missing.suggestedCode, missing.taxCode], ['02500', null, null])
  assert.match((await h.view(xlsx, accountant, 409)).error, /Map every trial balance account/)
  const save = (accountId, taxCode, revision = null, cookie = accountant, status = 200, source = review) =>
    h.command('tax-trial-balance.save', {
      year: 2026, accountId, taxCode, revision, entityRevision: source.entityRevision,
      accountRevision: at(source.rows, row => row.id === accountId).accountRevision,
    }, cookie, status)
  await save(accrual.id, '442', null, bookkeeper, 403)
  await save(accrual.id, '442', null, restricted, 403)
  await save(accrual.id, '442', null, '', 401)
  await save(accrual.id, '999', null, accountant, 400)
  const saved = await save(accrual.id, '442')
  await save(accrual.id, '451', null, accountant, 409)
  const subscriptions = await save(acct['6200'], '204')
  const blank = await save(acct['1500'], '')
  assert.equal(at((await h.view(path, accountant)).rows, row => row.code === '1500').taxCode, null)
  await h.view(xlsx, accountant, 409)
  await save(acct['1500'], '425', blank.revision)

  const completed = await h.view(path, accountant)
  assert.equal(completed.unmapped, 0)
  assert.equal(at(completed.rows, row => row.id === accrual.id).revision, saved.revision)
  const overridden = at(completed.rows, row => row.code === '6200')
  assert.deepEqual([overridden.suggestedCode, overridden.taxCode, overridden.revision], ['212', '204', subscriptions.revision])
  assert.equal((await h.view('year-end/2027/tax-trial-balance', accountant)).unmapped, 1, 'overrides belong to the selected fiscal year')
  const download = snapshot => `${xlsx}?revision=${snapshot.revision}`
  await h.view(download(review), accountant, 409)
  const [head, ...rows] = await downloadSpreadsheet(h.origin, download(completed), accountant)
  assert.deepEqual(head, ['Account number', 'Description', 'Unit', 'Tax code', 'Amount'])
  assert.deepEqual(rows, [
    ['02500', 'Accrued & unpaid expenses', '1', '442', -200.27],
    ['1500', 'Equipment', '1', '425', 1137.46],
    ['3900', 'Retained earnings', '1', '467', -137.33],
    ['4000', 'Service revenue', '1', '100', -1000.13],
    ['6200', 'Software and subscriptions', '1', '204', 200.27],
  ])
  const cents = rows.map(row => Math.round(row[4] * 100))
  assert.deepEqual(rows.map((row, index) => [row[0], cents[index]]), completed.rows.map(row => [row.code, row.debit - row.credit]))
  assert.equal(cents.filter(value => value > 0).reduce((sum, value) => sum + value, 0), completed.debit)
  assert.equal(-cents.filter(value => value < 0).reduce((sum, value) => sum + value, 0), completed.credit)
  const asOf = await h.view('reports/trial-balance?to=2026-06-30&basis=accrual')
  const opening = await h.view('reports/trial-balance?to=2025-06-30&basis=accrual')
  const bridge = new Map(asOf.rows.map(row => [row.code, row.net]))
  for (const row of opening.rows.filter(row => ['income', 'expense'].includes(row.type))) {
    bridge.set(row.code, (bridge.get(row.code) ?? 0) - row.net)
    bridge.set('3900', (bridge.get('3900') ?? 0) + row.net)
  }
  assert.deepEqual([...bridge].filter(([, net]) => net).sort(), rows.map((row, i) => [row[0], cents[i]]))
  assert.equal(cents.reduce((sum, value) => sum + value, 0), 0)
  const audit = await h.db.prepare("SELECT subject_revision, detail FROM pt_audit WHERE action = 'tax-trial-balance.mapping' AND subject_revision = ?").bind(saved.revision).first()
  assert.deepEqual([audit.subject_revision, JSON.parse(audit.detail).after], [saved.revision, '442'])

  await post('2026-06-30', acct['1500'], acct['4000'], '0.01')
  await h.view(download(completed), accountant, 409)
  await h.command('account.save', { id: accrual.id, revision: accrual.revision, code: '02500', name: 'Accrued expense balances', type: 'liability' })
  await save(accrual.id, '442', saved.revision, accountant, 409, completed)
  const renamed = await h.view(path, accountant)
  const staleMapping = at(renamed.rows, row => row.id === accrual.id)
  assert.deepEqual([renamed.unmapped, staleMapping.needsReview, staleMapping.taxCode, staleMapping.previousCode], [1, true, null, '442'])
  await h.view(download(renamed), accountant, 409)
  const reconfirmed = await save(accrual.id, '442', saved.revision, accountant, 200, renamed)
  await h.command('entity.save', { ...entity, fiscalYearStart: 8, entityType: 's-corporation', revision: corporation.revision })
  await save(accrual.id, '442', reconfirmed.revision, accountant, 409, renamed)
  const newDates = await h.view(path, accountant)
  assert.equal(newDates.end, '2026-07-31')
  assert.equal(at(newDates.rows, row => row.id === accrual.id).needsReview, true, 'an override cannot carry into a different fiscal period')
}

async function acctChartAccountsSessionsAndMappingsAreIsolated(t) {
  const first = await harness(); t.after(() => first.close())
  const second = await harness(); t.after(() => second.close())
  const setup = async (h, legalName) => {
    const entity = await h.command('entity.save', { legalName, entityType: 's-corporation', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2025-01-01' })
    const { accounts } = await h.command('chart.start', {})
    return { entity, equipment: at(accounts, row => row.code === '1500') }
  }
  const a = await setup(first, 'First design firm')
  const b = await setup(second, 'Second design firm')
  const mapping = { year: 2025, entityRevision: a.entity.revision, accountId: a.equipment.id, accountRevision: a.equipment.revision, revision: null, taxCode: '425' }
  await first.command('tax-trial-balance.save', mapping)
  await second.command('tax-trial-balance.save', mapping, first.owner, 401)
  await second.command('tax-trial-balance.save', { ...mapping, entityRevision: b.entity.revision }, second.owner, 404)
  await second.view('year-end/2025/tax-trial-balance', first.owner, 401)
  assert.equal(await second.db.prepare('SELECT COUNT(*) AS count FROM pt_tax_trial_balance_mappings').first('count'), 0)
}
