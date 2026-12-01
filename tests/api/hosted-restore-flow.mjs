import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { harness, books } from './harness.mjs'
import { hostedRestoreCommand, hostedRestoreFailure } from '../../scripts/hosted-restore.mjs'
import { cloudflareEdge, domainImage, recordHostedMigrations, restoredSnapshot, restoreEnvironment, saveHostedArchive } from './hosted-restore-journey.mjs'

async function expenseRows(db) {
  return {
    expenses: (await db.prepare('SELECT * FROM pt_billable_expenses ORDER BY id').all()).results,
    claims: (await db.prepare('SELECT * FROM pt_invoice_lines WHERE billable_expense_id IS NOT NULL ORDER BY id').all()).results,
  }
}

async function restoredSale(h, id) {
  const response = await fetch(`${h.origin}/api/pantry/sales-receipts/${id}/pdf`, { headers: { cookie: h.owner } })
  assert.equal(response.status, 200)
  const tables = ['pt_sales_deposit_receipts', 'pt_sales_deposits', 'pt_sales_receipt_lines', 'pt_sales_receipts']
  const results = await h.db.batch(tables.map(table => h.db.prepare(`SELECT * FROM ${table}`)))
  const rows = results.map(({ results }) => results.map(row => JSON.stringify(row)).sort())
  return { rows, pdf: Buffer.from(await response.arrayBuffer()) }
}

export async function hostedRestoreFlow(t) {
  const directory = await mkdtemp(join(tmpdir(), 'pantry-hosted-restore-'))
  let active
  t.after(async () => { await active?.close(); await rm(directory, { recursive: true, force: true }) })
  const archive = join(directory, 'books.rer'), journal = join(directory, 'later.rer')
  // Wall-clock time spent backing up these books must not start a second
  // background audit run between erasure preview and confirmation.
  active = await harness({ clock: new Date().toISOString() })
  await recordHostedMigrations(active.db)
  const { acct } = await books(active)
  const card = await active.command('bank-account.save', { name: 'Restorable card', institution: 'Test bank',
    numberLast4: '0924', accountId: acct['2100'], openingDate: '2026-08-31', openingBalance: '0' })
  const { cards } = await active.command('receipt.cardholder-save', { cardId: card.id, email: 'cardholder@example.test', consent: true })
  const assignment = cards.find(row => row.id === card.id)
  const { agent } = await active.view('questions')
  const { settings: bankQuestionSchedule } = await active.command('books-agent.save', {
    ...agent.settings, emailOn: true, followUpOn: true, followUpDays: 2, escalateDays: 6,
  })
  const reminderAuthority = db => db.prepare('SELECT follow_up_mail_owner_id FROM pt_books_agent WHERE id = 1').first('follow_up_mail_owner_id')
  assert.ok(await reminderAuthority(active.db), 'the source owner authorized reminders')
  const entity = (await active.view('state')).settings.entity
  await active.command('entity.save', {
    legalName: entity.legal_name, state: entity.state, booksStart: entity.books_start,
    entityType: 's-corporation', fiscalYearStart: 1, taxMethod: 'accrual', revision: entity.revision,
  })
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
  const item = await active.command('item.save', { name: 'Archived counter service', kind: 'service', rate: '25.50', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const counterAccount = await active.command('account.save', { code: '1015', name: 'Counter cash', type: 'asset', subtype: 'bank' })
  const counterBank = await active.command('bank-account.save', { name: 'Counter checking', institution: 'Fixture Bank', accountId: counterAccount.id, numberLast4: '1573', openingDate: '2025-12-31', openingBalance: '0' })
  const sale = await active.command('sales-receipt.record', { requestId: crypto.randomUUID(), date: '2026-09-28',
    method: 'check', reference: '0042', lines: [{ itemId: item.id, quantity: '2' }] })
  await active.command('sales-receipt.deposit', { date: '2026-09-30', bankAccountId: counterBank.id, receiptIds: [sale.id] })
  const salesEvidence = await restoredSale(active, sale.id)
  assert.equal(salesEvidence.rows.filter(rows => rows.length === 1).length, 4)
  assert.ok(salesEvidence.pdf.includes(Buffer.from(sale.number)))
  const lead = await active.command('contact.save', { kind: 'customer', name: 'Synthetic obsolete hosted enquiry', email: assignment.email })
  assert.equal((await restoredSnapshot(active, document.id)).ledger.accounts.flatMap(account => account.rows).length, 6)

  const customer = await active.command('contact.save', { kind: 'customer', name: 'Restored expense customer' })
  const vendor = await active.command('contact.save', { kind: 'vendor', name: 'Restored expense vendor' })
  const project = await active.command('time-project.save', { customerId: customer.id, name: 'Restored expense project' })
  const bill = await active.command('bill.save', { vendorId: vendor.id, reference: 'RESTORE-EXPENSE', billDate: '2026-09-25', post: true,
    lines: [{ description: 'Archived materials', accountId: acct['6500'], amount: '400' }] })
  const billExpense = await active.command('bill.mark-line-billable', { id: bill.lines[0].id, projectId: project.id,
    description: 'Archived materials', markup: '10' })
  const invoice = await active.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-30', lines: [{
    billableExpenseId: billExpense.id, expenseRevision: billExpense.revision, accountId: acct['4000'], taxCode: 'exempt',
  }] })
  await active.command('invoice.approve', { id: invoice.id, revision: invoice.revision })
  await active.command('invoice.issue', { id: invoice.id })
  const bank = await active.command('bank-account.save', { name: 'Restored checking', institution: 'Test bank',
    accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0' })
  await active.command('statement.import', { bankAccountId: bank.id, fileName: 'checking.csv',
    content: 'Posting Date,Description,Amount\n09/29/2026,Archived shipping,-25.00\n',
    opening: '0', closing: '-25', start: '2026-09-01', end: '2026-09-30', confirmLast4: '4821' })
  const [line] = (await active.view('bank/lines')).lines
  await active.command('match.approve', { bankLineIds: [line.id], create: [{ type: 'fee', amount: '25', accountId: acct['6500'] }] })
  const bankExpense = await active.command('bank-line.mark-billable', { id: line.id, projectId: project.id,
    description: 'Archived shipping', markup: '2.5' })
  const landlord = await active.command('contact.save', { kind: 'vendor', name: 'Synthetic landlord', is1099: true, vendorTaxBox: 'MISC-1' })
  await active.command('contractor.save', {
    contactId: landlord.id, is1099: true, legalName: 'Synthetic landlord', tinKind: 'ein', tin: '000000123',
    address: '45 Example Street', city: 'Albany', state: 'NY', zip: '12207',
  })
  await active.command('payment.record', { direction: 'paid', contactId: landlord.id, bankAccountId: counterBank.id, date: '2025-06-04', method: 'ach', amount: '650.00' })

  const ny = await active.command('tax-code.save', { name: 'New York', state: 'NY', rate: '8', accountId: acct['2200'] })
  const filingCustomer = await active.command('contact.save', { kind: 'customer', name: 'Synthetic filing customer' })
  const filingInvoice = await active.command('invoice.save-draft', {
    customerId: filingCustomer.id, issueDate: '2026-10-01',
    lines: [{ description: 'Design', quantity: '1', rate: '100', accountId: acct['4000'], taxCode: ny.id }],
  })
  await active.command('invoice.approve', { id: filingInvoice.id, revision: filingInvoice.revision })
  await active.command('invoice.issue', { id: filingInvoice.id })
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
  const rowsBeforeAddressInvoice = (await restoredSnapshot(active, document.id)).ledger.accounts.flatMap(account => account.rows).length
  const addressRule = { name: 'Albany service rate', state: 'NY', accountId: acct['2200'],
    addressRule: { city: 'Albany', postalCode: '12207' },
    jurisdictions: [{ kind: 'state', rate: '4' }, { kind: 'county', name: 'Albany County', rate: '1.25' }] }
  const rate = await active.command('tax-code.save', addressRule)
  const addressCustomer = await active.command('contact.save', { kind: 'customer', name: 'Synthetic Albany customer' })
  const invoiceInput = { customerId: addressCustomer.id, issueDate: '2026-09-30',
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

  const template = await active.command('invoice-template.save', {
    name: 'Archived freight', layout: 'banner', accentColor: '#11645e', textColor: '#202234', termsDays: 15,
    fields: [{ key: 'load_reference', label: 'Load reference' }],
  })
  const freightCustomer = await active.command('contact.save', {
    kind: 'customer', name: 'Synthetic invoice customer', email: 'recovery-ap@example.test', invoiceTemplateId: template.id,
  })
  const freightInvoice = await active.command('invoice.save-draft', {
    customerId: freightCustomer.id, issueDate: '2026-09-15', customFields: { load_reference: 'RESTORE-1047' },
    lines: [{ description: 'Freight', quantity: '1', rate: '100.00', taxCode: 'exempt', accountId: acct['4000'] }],
  })
  assert.equal(freightInvoice.due_date, '2026-09-30')
  await active.command('invoice.approve', { id: freightInvoice.id, revision: freightInvoice.revision })
  await active.command('invoice.issue', { id: freightInvoice.id })
  const sent = await active.command('invoice.send', { id: freightInvoice.id })
  const publicPath = '/i/' + sent.invoice.link_token
  assert.equal((await active.send(publicPath)).status, 200)
  const retained = await active.view(`invoice-documents/${freightInvoice.id}/preview`)
  const expectedRegister = await active.view('sales/invoices.csv')
  assert.match(expectedRegister, /RESTORE-1047/)
  const expected = await restoredSnapshot(active, document.id)
  const expectedExpenses = await expenseRows(active.db)
  assert.deepEqual(expectedExpenses.expenses.map(row => row.charge_cents).sort((a, b) => a - b), [2563, 44000])
  assert.equal(expectedExpenses.claims.length, 1)
  const taxReport = 'reports/contractors?year=2025', csvPath = '/api/pantry/reports/contractors/2025/1099-misc.csv'
  const filing = await active.view(taxReport)
  const csv = await active.send(csvPath, undefined, { cookie: active.owner })
  assert.equal(csv.status, 200)
  assert.equal(filing.miscForms[0].amount, 65000)
  const taxPath = 'year-end/2026/tax-trial-balance'
  const review = await active.view(taxPath)
  const expense = review.rows.find(row => row.id === acct['6500'])
  await active.command('tax-trial-balance.save', {
    year: 2026, entityRevision: review.entityRevision, accountId: expense.id,
    accountRevision: expense.accountRevision, revision: expense.revision, taxCode: '212',
  })
  const expectedTax = await active.view(taxPath)
  assert.equal(expected.bytes, binary.toString('hex'))
  assert.equal(expected.report.balanced, true)
  assert.equal(expected.ledger.accounts.flatMap(account => account.rows).length, rowsBeforeAddressInvoice + 5)
  await saveHostedArchive(active.db, archive, await active.bucket('PANTRY_DOCUMENTS'))
  const preview = await active.command('erasure.preview', { kind: 'contact', id: lead.id })
  await active.command('erasure.execute', {
    kind: 'contact', id: lead.id, fingerprint: preview.fingerprint,
    requester: 'Synthetic requester', channel: 'in-person', reason: 'Remove obsolete enquiry', confirm: 'ERASE',
  })
  assert.equal((await active.view('questions')).agent.cards.find(row => row.id === card.id).email, null, 'erasure removes affected cardholder consent')
  await saveHostedArchive(active.db, journal, await active.bucket('PANTRY_DOCUMENTS'))
  await active.close(); active = undefined

  active = await harness({ bindings: { SESSION_SECRET: 'synthetic-restore-destination-key-0123456789' } })
  await recordHostedMigrations(active.db)
  assert.deepEqual((await active.view('billable-expenses?customerId=' + customer.id)).expenses, [])
  await active.command('bill.mark-line-billable', { id: bill.lines[0].id, customerId: customer.id }, active.owner, 409)
  const pdfPath = '/api/pantry/documents/' + filed.document_id
  assert.deepEqual((await active.view(calendarPath)).periods, [])
  assert.equal((await active.send(pdfPath, undefined, { cookie: active.owner })).status, 404)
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
  assert.deepEqual(await expenseRows(active.db), expectedExpenses, 'every expense and invoice-line column restored')
  const waiting = (await active.view('billable-expenses?customerId=' + customer.id)).expenses
  assert.deepEqual(waiting.map(row => [row.id, row.charge_cents, row.project_name]), [[bankExpense.id, 2563, project.name]])
  await active.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-10-01', lines: [{
    billableExpenseId: billExpense.id, expenseRevision: billExpense.revision, accountId: acct['4000'], taxCode: 'exempt',
  }] }, active.owner, 409)
  assert.deepEqual(await restoredSale(active, sale.id), salesEvidence, 'native restore retains every receipt and deposit field and the issued PDF bytes')
  const restoredCards = (await active.view('questions')).agent.cards
  assert.deepEqual(restoredCards.find(row => row.id === card.id), { ...assignment, active: 0 })
  assert.deepEqual(await active.view(taxReport), filing)
  assert.equal((await active.send(csvPath, undefined, { cookie: active.owner })).value, csv.value)
  await active.command('contractor.step-up', {})
  const confirmLink = new URL(active.mail.at(-1).text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  assert.equal((await active.send('/auth/confirm', { token: confirmLink.searchParams.get('token') }, { cookie: active.owner })).status, 303)
  const fullTin = await active.send(csvPath + '?fullTin=true', undefined, { cookie: active.owner })
  assert.equal(fullTin.status, 409)
  assert.match(fullTin.value.error, /Re-enter the TIN from the W-9/)
  assert.deepEqual((await active.view('questions')).agent.settings, bankQuestionSchedule)
  assert.equal(await reminderAuthority(active.db), null, 'the restored schedule needs fresh email authority')
  assert.deepEqual((await active.view(calendarPath)).periods, filingPeriods)
  const originalReturn = await fetch(active.origin + pdfPath, { headers: { cookie: active.owner } })
  assert.equal(originalReturn.status, 200)
  assert.deepEqual(Buffer.from(await originalReturn.arrayBuffer()), pdf)
  assert.deepEqual(await taxRows(active), expectedRates, 'all active and historical tax code columns survive restore')
  const restoredInvoice = (await active.view('sales')).invoices.find(invoice => invoice.id === issued.id)
  assert.deepEqual(restoredInvoice.tax_address, issued.tax_address)
  assert.deepEqual(restoredInvoice.lines, issued.lines)
  assert.equal(await active.view('sales/invoices.csv'), expectedRegister)
  const restoredDraft = await active.command('invoice.save-draft', invoiceInput)
  assert.deepEqual([restoredDraft.lines[0].tax_code, restoredDraft.tax_cents], [replacement.id, 64])
  assert.deepEqual(await active.view(taxPath), expectedTax, 'restore preserves fiscal dates, mapping and account revisions')
  const restoredCustomer = (await active.view('state')).contacts.find(c => c.id === freightCustomer.id)
  assert.deepEqual([restoredCustomer.invoice_terms_override, restoredCustomer.invoice_template_id], [0, template.id])
  assert.deepEqual(await active.view(`invoice-documents/${freightInvoice.id}/preview`), retained)
  assert.equal((await active.send(publicPath)).status, 404, 'the source customer link grants no access in the restored installation')
  const occupied = await domainImage(active.db)
  await assert.rejects(hostedRestoreCommand(args, options), error => hostedRestoreFailure(error) === 'target_not_empty')
  assert.deepEqual(await domainImage(active.db), occupied, 'Occupied destination books remain unchanged')
  await active.command('receipt.cardholder-save', { cardId: card.id, revision: assignment.revision, email: assignment.email, consent: false }, active.owner, 400)
  const renewed = await active.command('receipt.cardholder-save', { cardId: card.id, revision: assignment.revision, email: assignment.email, consent: true })
  assert.equal(renewed.cards.find(row => row.id === card.id).active, 1)
  assert.notEqual(renewed.cards.find(row => row.id === card.id).revision, assignment.revision, 'fresh consent revokes the archived receipt links and reply scopes')
  await active.close(); active = undefined

  active = await harness()
  await recordHostedMigrations(active.db)
  const fresh = await domainImage(active.db)
  const fenced = cloudflareEdge(active.db,await active.bucket('PANTRY_DOCUMENTS'))
  await assert.rejects(hostedRestoreCommand([...args, '--journal', journal], { env: restoreEnvironment, fetch: fenced.fetch }), error => ['erased_row', 'erasure_epoch', 'later_journal'].includes(hostedRestoreFailure(error)))
  assert.deepEqual(await domainImage(active.db), fresh, 'A later erasure journal prevents all product-row publication')
  await active.close(); active = undefined
}
