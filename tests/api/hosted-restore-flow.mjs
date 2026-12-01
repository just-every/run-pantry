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
  const lead = await active.command('contact.save', { kind: 'customer', name: 'Synthetic obsolete hosted enquiry' })
  const original = await restoredSnapshot(active, document.id)
  assert.equal(original.bytes, binary.toString('hex'))
  assert.equal(original.report.balanced, true)
  assert.equal(original.ledger.accounts.flatMap(account => account.rows).length, 2)
  const vendor = await active.command('contact.save', { kind: 'vendor', name: 'Synthetic landlord', is1099: true, vendorTaxBox: 'MISC-1' })
  await active.command('contractor.save', {
    contactId: vendor.id, is1099: true, legalName: 'Synthetic landlord', tinKind: 'ein', tin: '000000123',
    address: '45 Example Street', city: 'Albany', state: 'NY', zip: '12207',
  })
  const bank = await active.command('bank-account.save', {
    name: 'Synthetic checking', institution: 'Example', accountId: acct['1000'], numberLast4: '0123',
    openingDate: '2025-01-01', openingBalance: '0',
  })
  await active.command('payment.record', { direction: 'paid', contactId: vendor.id, bankAccountId: bank.id, date: '2025-06-04', method: 'ach', amount: '650.00' })
  const expected = await restoredSnapshot(active, document.id)
  const taxReport = 'reports/contractors?year=2025', csvPath = '/api/pantry/reports/contractors/2025/1099-misc.csv'
  const filing = await active.view(taxReport)
  const csv = await active.send(csvPath, undefined, { cookie: active.owner })
  assert.equal(csv.status, 200)
  assert.equal(filing.miscForms[0].amount, 65000)
  await saveHostedArchive(active.db, archive, await active.bucket('PANTRY_DOCUMENTS'))
  const preview = await active.command('erasure.preview', { kind: 'contact', id: lead.id })
  await active.command('erasure.execute', {
    kind: 'contact', id: lead.id, fingerprint: preview.fingerprint,
    requester: 'Synthetic requester', channel: 'in-person', reason: 'Remove obsolete enquiry', confirm: 'ERASE',
  })
  await saveHostedArchive(active.db, journal, await active.bucket('PANTRY_DOCUMENTS'))
  await active.close(); active = undefined

  active = await harness({ bindings: { SESSION_SECRET: 'synthetic-restore-destination-key-0123456789' } })
  await recordHostedMigrations(active.db)
  const edge = cloudflareEdge(active.db,await active.bucket('PANTRY_DOCUMENTS'))
  const options = { env: restoreEnvironment, fetch: edge.fetch }
  const args = ['--input', archive, '--environment', 'ops-i987', '--yes']
  await assert.rejects(hostedRestoreCommand(args.filter(value => value !== '--yes'), options), /restore_confirmation_required/)
  await assert.rejects(hostedRestoreCommand(args, { ...options, env: { ...restoreEnvironment, CLOUDFLARE_ACCOUNT_ID: 'synthetic-pantry-wrong-account' } }), /provider_credentials_required/)
  assert.equal(edge.calls, 0, 'Confirmation and account refusals make no provider request')
  const receipt = await hostedRestoreCommand(args, options)
  assert.equal(receipt.erasureHistory, 'later-journal-not-supplied')
  assert.deepEqual(await restoredSnapshot(active, document.id), expected)
  assert.deepEqual(await active.view(taxReport), filing)
  assert.equal((await active.send(csvPath, undefined, { cookie: active.owner })).value, csv.value)
  await active.command('contractor.step-up', {})
  const confirmLink = new URL(active.mail.at(-1).text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  assert.equal((await active.send('/auth/confirm', { token: confirmLink.searchParams.get('token') }, { cookie: active.owner })).status, 303)
  const fullTin = await active.send(csvPath + '?fullTin=true', undefined, { cookie: active.owner })
  assert.equal(fullTin.status, 409)
  assert.match(fullTin.value.error, /Re-enter the TIN from the W-9/)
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
