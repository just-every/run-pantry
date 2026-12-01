import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileRecords } from '@runeditrun/rer/modules/portability/files'
import { harness } from '../api/harness.mjs'
import { currencyScenario } from '../api/currency-journey.mjs'
import { cloudflareEdge, recordHostedMigrations, restoreEnvironment, saveHostedArchive } from '../api/hosted-restore-journey.mjs'
import { hostedRestoreCommand } from '../../scripts/hosted-restore.mjs'

test('FX archive preserves every field and both linked journals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'fx-archive-proof-'))
  const archive = join(directory, 'books.rer')
  let source, target
  t.after(async () => {
    await source?.close()
    await target?.close()
    await rm(directory, { recursive: true, force: true })
  })

  source = await harness()
  await recordHostedMigrations(source.db)
  const { bill, rates } = await currencyScenario(source)
  const fx = await source.command('account.save', { code: '6900', name: 'Unrealized exchange gain or loss', type: 'expense' })
  const { documents: [worksheet] } = await source.command('currency.link', {
    kind: 'bill', targetId: bill.id, revision: bill.revision, rateId: rates[2].id, amount: '1000.00', confirm: true,
  })
  const fields = { id: worksheet.id, rateId: rates[3].id, accountId: fx.id }
  const review = await source.command('currency.revaluation-review', fields)
  const { journalId, reversalId, id } = await source.command('currency.revaluation-approve', { ...fields, revision: review.revision })
  const paths = ['currency', 'reports/payables?to=2026-09-30', 'reports/payables?to=2026-10-01',
    'reports/record/entry/' + journalId, 'reports/record/entry/' + reversalId]
  const expected = []
  for (const path of paths) expected.push(await source.view(path))
  assert.equal(expected[1].valuation, 2000)
  await saveHostedArchive(source.db, archive, await source.bucket('PANTRY_DOCUMENTS'))
  const rows = []
  for await (const record of fileRecords(archive)) if (record.kind === 'part')
    for (const item of record.items) if (item.kind === 'row' && item.table === 'pt_currency_bill_revaluations') rows.push(item.row)
  assert.deepEqual(rows, [{ id, document_id: worksheet.id, rate_id: rates[3].id, as_of: '2026-09-30',
    revision: review.revision, journal_id: journalId, reversal_id: reversalId }])
  await source.close()
  source = null
  target = await harness()
  await recordHostedMigrations(target.db)
  assert.deepEqual((await target.view('currency')).documents, [])
  await target.command('currency.revaluation-review', fields, target.owner, 404)
  await target.view('reports/record/entry/' + journalId, target.owner, 404)
  const edge = cloudflareEdge(target.db, await target.bucket('PANTRY_DOCUMENTS'))
  await hostedRestoreCommand(['--input', archive, '--environment', 'ops-i987', '--yes'], { env: restoreEnvironment, fetch: edge.fetch })
  for (let i = 0; i < paths.length; i++) assert.deepEqual(await target.view(paths[i]), expected[i])
})
