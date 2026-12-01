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
  const addressRule = { name: 'Albany service rate', state: 'NY', accountId: acct['2200'],
    addressRule: { city: 'Albany', postalCode: '12207' },
    jurisdictions: [{ kind: 'state', rate: '4' }, { kind: 'county', name: 'Albany County', rate: '1.25' }] }
  const rate = await active.command('tax-code.save', addressRule)
  const customer = await active.command('contact.save', { kind: 'customer', name: 'Synthetic Albany customer' })
  const invoiceInput = { customerId: customer.id, issueDate: '2026-09-30',
    taxAddress: { source: 'service', street: '10 Example Avenue', city: 'Albany', state: 'NY', postalCode: '12207' },
    lines: [{ description: 'Design work', accountId: acct['4000'], rate: '10.20' }] }
  const typed = await active.command('invoice.save-draft', invoiceInput)
  await active.command('invoice.approve', { id: typed.id, revision: typed.revision })
  const issued = await active.command('invoice.issue', { id: typed.id })
  assert.equal(issued.tax_cents, 54)
  const replacement = await active.command('tax-code.save', { ...addressRule, id: rate.id, revision: rate.revision,
    jurisdictions: [{ kind: 'state', rate: '5' }, addressRule.jurisdictions[1]] })
  const taxRows = async h => (await h.db.prepare('SELECT * FROM pt_tax_codes WHERE id IN (?, ?) ORDER BY id').bind(rate.id, replacement.id).all()).results
  const expectedRates = await taxRows(active)
  const expected = await restoredSnapshot(active, document.id)
  assert.equal(expected.bytes, binary.toString('hex'))
  assert.equal(expected.report.balanced, true)
  assert.equal(expected.ledger.accounts.flatMap(account => account.rows).length, 5)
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
  assert.deepEqual(await taxRows(active), [], 'a separate company starts without the source company’s rates')
  const edge = cloudflareEdge(active.db,await active.bucket('PANTRY_DOCUMENTS'))
  const options = { env: restoreEnvironment, fetch: edge.fetch }
  const args = ['--input', archive, '--environment', 'ops-i987', '--yes']
  await assert.rejects(hostedRestoreCommand(args.filter(value => value !== '--yes'), options), /restore_confirmation_required/)
  await assert.rejects(hostedRestoreCommand(args, { ...options, env: { ...restoreEnvironment, CLOUDFLARE_ACCOUNT_ID: 'synthetic-pantry-wrong-account' } }), /provider_credentials_required/)
  assert.equal(edge.calls, 0, 'Confirmation and account refusals make no provider request')
  const receipt = await hostedRestoreCommand(args, options)
  assert.equal(receipt.erasureHistory, 'later-journal-not-supplied')
  assert.deepEqual(await restoredSnapshot(active, document.id), expected)
  assert.deepEqual(await taxRows(active), expectedRates, 'all active and historical tax code columns survive restore')
  const restoredInvoice = (await active.view('sales')).invoices.find(invoice => invoice.id === issued.id)
  assert.deepEqual(restoredInvoice.tax_address, issued.tax_address)
  assert.deepEqual(restoredInvoice.lines, issued.lines)
  const restoredDraft = await active.command('invoice.save-draft', invoiceInput)
  assert.deepEqual([restoredDraft.lines[0].tax_code, restoredDraft.tax_cents], [replacement.id, 64])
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
