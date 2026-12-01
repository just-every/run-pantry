import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness, books } from './harness.mjs'
import { hostedRestoreCommand, hostedRestoreFailure } from '../../scripts/hosted-restore.mjs'
import { cloudflareEdge, domainImage, recordHostedMigrations, restoredSnapshot, restoreEnvironment, saveHostedArchive } from './hosted-restore-journey.mjs'

export async function hostedRestoreFlow(t) {
  const directory = await mkdtemp(join(tmpdir(), 'pantry-hosted-restore-'))
  let active
  t.after(async () => { await active?.close(); await rm(directory, { recursive: true, force: true }) })
  const archive = join(directory, 'books.rer'), journal = join(directory, 'later.rer')
  active = await harness()
  await recordHostedMigrations(active.db)
  const { acct } = await books(active)
  const draft = await active.command('journal.save-draft', {
    date: '2026-09-30', memo: 'Synthetic hosted recovery purchase',
    lines: [{ accountId: acct['6500'], debit: '12.34' }, { accountId: acct['3000'], credit: '12.34' }],
  })
  const posted = await active.command('journal.post', { id: draft.id, revision: draft.revision })
  const binary = Buffer.from([0, 255, 128, 13, 10, 1, 0, 254, 65, 66])
  const document = await active.command('document.upload', {
    name: 'synthetic-pantry-original.bin', mediaType: 'text/plain', base64: binary.toString('base64'),
    linkedKind: 'journal', linkedId: posted.id,
  })
  const original = await restoredSnapshot(active, document.id)
  assert.equal(original.bytes, binary.toString('hex'))
  assert.equal(original.report.balanced, true)
  assert.equal(original.ledger.accounts.flatMap(account => account.rows).length, 2)

  const ny = await active.command('tax-code.save', { name: 'New York', state: 'NY', rate: '8', accountId: acct['2200'] })
  const customer = await active.command('contact.save', { kind: 'customer', name: 'Synthetic filing customer' })
  const invoice = await active.command('invoice.save-draft', {
    customerId: customer.id, issueDate: '2026-10-01',
    lines: [{ description: 'Design', quantity: '1', rate: '100', accountId: acct['4000'], taxCode: ny.id }],
  })
  await active.command('invoice.approve', { id: invoice.id, revision: invoice.revision })
  await active.command('invoice.issue', { id: invoice.id })
  const remittance = await active.command('journal.save-draft', {
    date: '2026-11-10', memo: 'October sales tax remittance',
    lines: [{ accountId: acct['2200'], debit: '8' }, { accountId: acct['1000'], credit: '8' }],
  })
  await active.command('journal.post', { id: remittance.id, revision: remittance.revision })
  const calendarPath = 'sales-tax/calendar'
  const period = await active.command('sales-tax.save-deadline', { state: 'NY', from: '2026-10-01', to: '2026-10-31', dueDate: '2026-11-20', basis: 'accrual' })
  await active.command('sales-tax.save-deadline', { state: 'NY', from: '2026-11-01', to: '2026-11-30', dueDate: '2026-12-20', basis: 'cash' })
  const pdf = Buffer.from('%PDF-1.4\nSynthetic filing from hosted books\n%%EOF\n')
  const filed = await active.command('sales-tax.record-return', {
    id: period.id, revision: period.revision, filedOn: '2026-11-12', expectedOwed: 800, remittanceId: remittance.id,
    name: 'ny-return.pdf', base64: pdf.toString('base64'),
  })
  const filingPeriods = (await active.view(calendarPath)).periods
  assert.equal(filingPeriods.find(row => row.id === filed.id).remittance_id, remittance.id)
  const lead = await active.command('contact.save', { kind: 'customer', name: 'Synthetic obsolete hosted enquiry' })
  const expected = await restoredSnapshot(active, document.id)
  await saveHostedArchive(active.db, archive, await active.bucket('PANTRY_DOCUMENTS'))
  const preview = await active.command('erasure.preview', { kind: 'contact', id: lead.id })
  await active.command('erasure.execute', {
    kind: 'contact', id: lead.id, fingerprint: preview.fingerprint,
    requester: 'Synthetic requester', channel: 'in-person', reason: 'Remove obsolete enquiry', confirm: 'ERASE',
  })
  await saveHostedArchive(active.db, journal, await active.bucket('PANTRY_DOCUMENTS'))
  await active.close(); active = undefined

  active = await harness()
  await recordHostedMigrations(active.db)
  const pdfPath = '/api/pantry/documents/' + filed.document_id
  assert.deepEqual((await active.view(calendarPath)).periods, [])
  assert.equal((await active.send(pdfPath, undefined, { cookie: active.owner })).status, 404)
  const edge = cloudflareEdge(active.db,await active.bucket('PANTRY_DOCUMENTS'))
  const options = { env: restoreEnvironment, fetch: edge.fetch }
  const args = ['--input', archive, '--environment', 'ops-i987', '--yes']
  await assert.rejects(hostedRestoreCommand(args.filter(value => value !== '--yes'), options), /restore_confirmation_required/)
  await assert.rejects(hostedRestoreCommand(args, { ...options, env: { ...restoreEnvironment, CLOUDFLARE_ACCOUNT_ID: 'synthetic-pantry-wrong-account' } }), /provider_credentials_required/)
  assert.equal(edge.calls, 0, 'Confirmation and account refusals make no provider request')
  const receipt = await hostedRestoreCommand(args, options)
  assert.equal(receipt.erasureHistory, 'later-journal-not-supplied')
  assert.deepEqual(await restoredSnapshot(active, document.id), expected)
  assert.deepEqual((await active.view(calendarPath)).periods, filingPeriods)
  const originalReturn = await fetch(active.origin + pdfPath, { headers: { cookie: active.owner } })
  assert.equal(originalReturn.status, 200)
  assert.deepEqual(Buffer.from(await originalReturn.arrayBuffer()), pdf)
  const occupied = await domainImage(active.db)
  await assert.rejects(hostedRestoreCommand(args, options), error => hostedRestoreFailure(error) === 'target_not_empty')
  assert.deepEqual(await domainImage(active.db), occupied, 'Occupied destination books remain unchanged')
  await active.close(); active = undefined

  active = await harness()
  await recordHostedMigrations(active.db)
  const fresh = await domainImage(active.db)
  const fenced = cloudflareEdge(active.db,await active.bucket('PANTRY_DOCUMENTS'))
  await assert.rejects(hostedRestoreCommand([...args, '--journal', journal], { env: restoreEnvironment, fetch: fenced.fetch }), error => ['erased_row', 'erasure_epoch', 'later_journal'].includes(hostedRestoreFailure(error)))
  assert.deepEqual(await domainImage(active.db), fresh, 'A later erasure journal prevents all product-row publication')
  await active.close(); active = undefined
}
