import assert from 'node:assert/strict'
import { at, books } from './harness.mjs'

const exports = (kind, id) => [`${kind}/${id}`, `${kind}/${id}/render`, ...['json', 'csv', 'xlsx', 'pdf'].map(f => `${kind}/${id}/export.${f}`), ...(kind === 'custom-reports' ? [`${kind}/${id}/figures?row=absent&column=amount`, `${kind}/${id}/figures/export?row=absent&column=amount`] : [])]

export async function access001Journey(h) {
  const { acct } = await books(h), day = '2026-10-21'
  const salesEmail = 'synthetic-pantry-1@example.test', clerkEmail = 'synthetic-pantry-2@example.test', accountantEmail = 'synthetic-pantry-3@example.test', timeEmail = 'synthetic-pantry-4@example.test'
  const sales = await h.member(salesEmail, 'sales', { canPost: true }), clerk = await h.member(clerkEmail, 'payables-clerk', { canPost: true }), accountant = await h.member(accountantEmail, 'accountant', { canPost: true, billLimit: '5000', paymentLimit: '5000', journalLimit: '5000' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'synthetic-pantry-1' }, sales)
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'synthetic-pantry-2' }, clerk)
  await h.command('contact.save', { kind: 'vendor', name: 'synthetic-pantry-3' }, sales, 403)
  await h.command('contact.save', { kind: 'customer', name: 'synthetic-pantry-4' }, clerk, 403)
  for (const cookie of [sales, clerk]) for (const door of ['bank', 'bank/lines', 'bank/rules', 'bank/feeds', 'journal', 'connected', 'reports/trial-balance', 'package/2026-10']) await h.view(door, cookie, 403)
  const bank = await h.command('bank-account.save', { name: 'synthetic-pantry-5', institution: 'synthetic-pantry-6', accountId: acct['1000'], numberLast4: '4821', routing: '123456789', openingDate: '2026-01-01', openingBalance: '0' })
  const extraLedger = await h.command('account.save', { code: '1010', name: 'synthetic-pantry-7', type: 'asset', subtype: 'bank' })
  const hidden = await h.command('bank-account.save', { name: 'synthetic-pantry-8', institution: 'synthetic-pantry-9', accountId: extraLedger.id, numberLast4: '7932', openingDate: '2026-01-01', openingBalance: '0' })
  const statement = async (account, amount, name) => h.command('statement.import', { bankAccountId: account.id, fileName: name + '.csv', content: `Date,Description,Amount\n${day},${name},${amount}\n`, confirmLast4: account.number_last4, opening: '0', closing: amount })
  const visibleStatement = await statement(bank, '17.12', 'synthetic-pantry-23')
  const hiddenStatement = await statement(hidden, '29.34', 'synthetic-pantry-24')
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'synthetic-pantry-10', billDate: day, lines: [{ description: 'synthetic-pantry-11', accountId: acct['6200'], amount: '6000' }] }, clerk)
  assert.match((await h.command('bill.approve', { id: bill.id, revision: bill.revision }, accountant, 403)).error, /owner|limit/i)
  assert.match((await h.command('bill.record', { id: bill.id, revision: bill.revision }, accountant, 403)).error, /owner|limit/i)
  // A vendor credit follows the same limit: a larger one is the owner's to record.
  const credit = (reference, amount) => ({ vendorId: vendor.id, reference, date: '2026-09-21', amount, accountId: acct['6200'] })
  assert.match((await h.command('vendor-credit.record', credit('VC-1', '6000'), accountant, 403)).error, /owner|limit/i)
  assert.equal((await h.command('vendor-credit.record', credit('VC-2', '40'), accountant)).amount_cents, 4000)
  await h.command('bill.approve', { id: bill.id, revision: bill.revision })
  assert.equal((await h.command('bill.record', { id: bill.id, revision: bill.revision })).status, 'posted')
  const payment = { direction: 'paid', contactId: vendor.id, date: day, amount: '6000', bankAccountId: bank.id, method: 'check', allocations: [{ targetId: bill.id, amount: '6000' }] }
  await h.command('payment.record', payment, clerk, 403)
  await h.command('payment.record', payment, accountant, 403)
  await h.command('payment.record', payment)
  const journal = await h.command('journal.save-draft', { date: day, memo: 'synthetic-pantry-12', lines: [{ accountId: acct['6200'], debit: '6000' }, { accountId: acct['3000'], credit: '6000' }] })
  await h.command('journal.post', { id: journal.id, revision: journal.revision }, accountant, 403)
  await h.command('journal.post', { id: journal.id, revision: journal.revision })
  assert.equal((await h.view('sales', sales)).bills.length, 0)
  assert.equal((await h.view('sales', clerk)).invoices.length, 0)
  await salesLimits(h, { acct, customer, sales, salesEmail, day })

  const certificate = await h.command('exemption.save', { customerId: customer.id, certificateNumber: 'synthetic-pantry-26', states: ['NY'], validFrom: '2026-01-01', expiresOn: '2099-12-31', name: 'synthetic-pantry-27.txt', mediaType: 'text/plain', base64: Buffer.from('synthetic-pantry-28').toString('base64') })
  const validity = at((await h.view('exemptions', sales)).certificates, c => c.id === certificate.id)
  assert.deepEqual(validity, { id: certificate.id, customer_id: customer.id, states: ['NY'], valid_from: '2026-01-01', expires_on: '2099-12-31', active: 1 })
  await h.view(`documents/${certificate.document_id}`, sales, 403)

  // A shared definition is never authority to read a disallowed source.
  const financial = await h.command('custom-report.save', { definition: { name: 'synthetic-pantry-13', source: 'profit-and-loss', from: '2026-10-01', to: '2026-10-31', columns: ['name', 'amount'] }, sharedRoles: ['sales', 'payables-clerk', 'accountant', 'time-only'] })
  const pkg = await h.command('management-package.save', { name: 'synthetic-pantry-14', reportIds: [financial.id], sharedRoles: ['sales', 'payables-clerk', 'accountant', 'time-only'] })
  for (const cookie of [sales, clerk]) {
    assert.equal((await h.view('custom-reports', cookie)).reports.some(r => r.id === financial.id), false)
    assert.equal((await h.view('management-packages', cookie)).packages.some(r => r.id === pkg.id), false)
    for (const door of [...exports('custom-reports', financial.id), ...exports('management-packages', pkg.id)]) await h.view(door, cookie, 404)
  }
  await sharedSourceReports(h, sales, clerk)
  // Existing bank accounts, monetary writes and full-book exports all obey
  // the named person's account visibility, including a saved record's ids.
  await h.command('member.save', { email: accountantEmail, name: 'synthetic-pantry-3', role: 'accountant', canPost: true, bankAccounts: [bank.id], billLimit: '5000', paymentLimit: '5000', journalLimit: '5000' })
  let state = await h.view('state', accountant)
  assert.deepEqual(state.bankAccounts.map(b => b.id), [bank.id]); assert.ok(!state.accounts.some(a => a.id === extraLedger.id))
  assert.deepEqual((await h.view('bank', accountant)).accounts.map(b => b.id), [bank.id])
  assert.deepEqual((await h.view('bank', accountant)).statements.map(s => s.id), [visibleStatement.statement.id])
  const bankLines = await h.view('bank/lines', accountant)
  assert.ok(bankLines.lines.some(l => l.description === 'synthetic-pantry-23'))
  assert.equal(bankLines.lines.some(l => l.description === 'synthetic-pantry-24'), false)
  await h.view(`reconciliation/${hiddenStatement.statement.id}`, accountant, 403)
  await h.command('statement.correct-balances', { id: hiddenStatement.statement.id, opening: '0', closing: '29.34', reason: 'synthetic-pantry-25' }, accountant, 403)
  await h.command('payment.record', { direction: 'received', contactId: customer.id, date: day, amount: '10', bankAccountId: hidden.id, method: 'check' }, accountant, 403)
  for (const door of ['reports/trial-balance', 'reports/trial-balance/export', 'package/2026-10', ...exports('custom-reports', financial.id), ...exports('management-packages', pkg.id)]) await h.view(door, accountant, door.startsWith('custom-reports') || door.startsWith('management-packages') ? 404 : 403)
  const privacy = at((await h.view('state')).settings.rolePrivacy, r => r.role === 'accountant')
  await h.command('role-privacy.save', { role: 'accountant', revision: privacy.revision, maskTin: true, maskBank: true })
  state = await h.view('state', accountant)
  assert.notEqual(state.bankAccounts[0].number_last4, '4821'); assert.notEqual(state.bankAccounts[0].routing, '123456789')
  assert.equal((await h.view('state')).bankAccounts.find(b => b.id === bank.id).number_last4, '4821')
  await h.command('role-privacy.save', { role: 'accountant', revision: privacy.revision, maskTin: false, maskBank: false }, accountant, 403)
  await h.command('contractor.save', { contactId: vendor.id, is1099: true, legalName: 'synthetic-pantry-22', tinKind: 'ein', tin: '123456789', address: '1 Synthetic Road', city: 'Synthetic', state: 'NY', zip: '10001' })
  const maskedReader = await h.member('synthetic-pantry-5@example.test', 'bookkeeper')
  const bookPrivacy = at((await h.view('state')).settings.rolePrivacy, r => r.role === 'bookkeeper')
  await h.command('role-privacy.save', { role: 'bookkeeper', revision: bookPrivacy.revision, maskTin: true, maskBank: true })
  assert.equal(at((await h.view('reports/contractors?year=2026', maskedReader)).contractors, c => c.id === vendor.id).tax.tin, '••••')
  assert.notEqual(at((await h.view('reports/contractors?year=2026')).contractors, c => c.id === vendor.id).tax.tin, '••••')
  await h.view('reports/contractors/2025/1099-nec.csv', maskedReader, 403)
  const activity = await h.view('activity', maskedReader)
  const taxValues = value => {
    if (typeof value === 'string' && /^[\[{]/.test(value)) { try { return taxValues(JSON.parse(value)) } catch {} }
    if (!value || typeof value !== 'object') return []
    return Object.entries(value).flatMap(([key, child]) => /tin|taxpayer|tax.?id/i.test(key) ? [String(child)] : taxValues(child))
  }
  assert.equal(taxValues(activity).some(value => value.includes('6789')), false)
  assert.equal(JSON.stringify(activity).includes('123456789'), false)
  const original = await h.command('document.upload', { name: 'synthetic-pantry-27.txt', mediaType: 'text/plain', base64: Buffer.from('TIN 123456789; bank account 987654321').toString('base64') })
  await h.view(`documents/${original.id}`, maskedReader, 403)
  await h.view('package/2026-10', maskedReader, 403)
  // An address means the same however its letters are written.
  for (const door of [`%64ocuments/${original.id}`, 'packag%65/2026-10', 'reports/contractors/2025/109%39-nec.csv']) await h.view(door, maskedReader, 403)
  await h.view(`%64ocuments/${original.id}`)
  // A masked role writes, prints and sets up checks without the account number, and files that carry a number stay with unmasked roles.
  const layout = { name: 'synthetic-pantry-50', account: '998877665544', columns: ['account', 'number', 'amount', 'date', 'status'].map(field => ({ field, header: field })), header: true, delimiter: ',', dateFormat: 'YYYY-MM-DD', amountFormat: 'decimal', issueCode: 'I', voidCode: 'V' }
  const setup = await h.command('check.settings', { bankAccountId: bank.id, nextNumber: 501, stock: 'voucher', positivePay: layout })
  const batch = await h.command('check.issue', { bankAccountId: bank.id, revision: setup.revision, date: day, items: [{ kind: 'expense', contactId: vendor.id, amount: '12.34', accountId: acct['6200'], description: 'synthetic-pantry-51' }] }, maskedReader)
  const positivePay = await h.command('check.export-positive-pay', { batchId: batch.id }), file = positivePay.url.replace('/api/pantry/', '')
  assert.match(await h.view(file), /998877665544/)
  await h.view(file, maskedReader, 403)
  await h.command('check.export-positive-pay', { batchId: batch.id }, maskedReader, 403)
  assert.equal(/998877665544|4821/.test(JSON.stringify(await h.view('checks', maskedReader))), false)
  const printed = await h.view(`checks/batches/${batch.id}/print`, maskedReader)
  assert.match(printed, /\$12\.34/); assert.equal(printed.includes('4821'), false)
  assert.match(await h.view(`checks/batches/${batch.id}/print`), /…4821/)
  const profile = async cookie => at((await h.view('checks', cookie)).profiles, p => p.bank_account_id === bank.id)
  const shown = await profile(maskedReader)
  await h.command('check.settings', { bankAccountId: bank.id, revision: shown.revision, nextNumber: 601, stock: 'voucher', positivePay: shown.positive_pay }, maskedReader)
  assert.equal((await profile()).positive_pay.account, layout.account); assert.equal((await profile()).next_number, 601)
  const review = 'reports/contractors/export?year=2026&from=2026-01-01&to=2026-12-31&format=csv'
  await h.view(review, maskedReader, 403)
  assert.match(await h.view(review), /•6789/)

  const time = await h.member(timeEmail, 'time-only', { journalLimit: '5000' })
  const service = await h.command('item.save', { name: 'synthetic-pantry-15', kind: 'service', rate: '125', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const project = await h.command('time-project.save', { customerId: customer.id, name: 'synthetic-pantry-16' })
  const entry = { customerId: customer.id, projectId: project.id, itemId: service.id, date: day, hours: '4', note: 'synthetic-pantry-17' }
  const recorded = await h.command('time.save', entry, time)
  assert.equal(recorded.minutes, 240)
  assert.equal(recorded.person_email, timeEmail)
  const timeMetadata = await h.view('state', time)
  assert.equal(JSON.stringify(timeMetadata).includes('rate_cents'), false)
  assert.equal(Object.hasOwn(timeMetadata.actor, 'policy'), false)
  assert.equal(/journalLimit|journal_limit|billLimit|paymentLimit/.test(JSON.stringify(timeMetadata)), false)
  const timeState = await h.view('time', time)
  assert.deepEqual(timeState.services, [{ id: service.id, name: service.name }])
  assert.equal(timeState.entries.length, 1)
  await h.command('time.save', { ...entry, rate: '1' }, time, 403)
  await h.command('time.save', { ...entry, personEmail: salesEmail }, time, 403)
  await h.command('time-project.save', { customerId: customer.id, name: 'synthetic-pantry-18' }, time, 403)
  await h.command('invoice.save-draft', {}, time, 403)
  // Every current financial screen's data door rejects before looking up its
  // records; a guessed record id gives no existence or amounts to this role.
  for (const door of ['dashboard', 'sales', 'bank', 'bank/lines', 'bank/rules', 'bank/feeds', 'journal', 'review', 'close-board', 'close/2026-10', 'recurring-journals', 'year-end/2026', 'continuous-checks', 'proposals', 'questions', 'questions/record', 'move-in', 'self-approved', 'activity', 'exemptions', 'sales-tax/nexus', 'documents', 'checks', 'budgets', 'recognition', 'connected', 'stripe/clearing', 'invoicing', 'invoice-documents', 'integrations', 'webhooks', 'erasure', `customers/${customer.id}`, `vendors/${vendor.id}/history`, 'reports/trial-balance', 'reports/detail', `reports/record/invoice/${bill.id}`, 'custom-reports', 'management-packages', ...exports('custom-reports', financial.id), ...exports('management-packages', pkg.id)]) await h.view(door, time, 403)
  const invoice = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: day, lines: [] })
  const timed = at(invoice.lines, l => l.item_id === service.id)
  assert.equal(timed.quantity_milli, 4000); assert.equal(timed.amount_cents, 50000); assert.match(timed.description, /synthetic-pantry-16/)
  assert.equal((await h.view('time', time)).entries[0].invoiced, 1)
  await h.command('time.save', { ...entry, id: recorded.id, revision: recorded.revision }, time, 409)
  const next = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: day, lines: [{ description: 'synthetic-pantry-19', rate: '1', accountId: acct['4000'], taxCode: 'exempt' }] })
  assert.equal(next.lines.some(l => l.item_id === service.id), false)
  await h.command('member.save', { email: timeEmail, name: 'synthetic-pantry-4', role: 'time-only', timePeople: [salesEmail] })
  const delegated = await h.command('time.save', { ...entry, personEmail: salesEmail, hours: '1' }, time)
  assert.equal(delegated.person_email, salesEmail)
  await h.command('member.save', { email: timeEmail, name: 'synthetic-pantry-4', role: 'time-only', timePeople: [] })
  await h.command('time.save', { ...entry, personEmail: salesEmail }, time, 403)
  assert.equal((await h.view('time', time)).entries.some(e => e.id === delegated.id), false)
}

async function sharedSourceReports(h, sales, clerk) {
  const sharedRoles = ['sales', 'payables-clerk']
  const report = (name, source) => h.command('custom-report.save', { definition: { name, source, from: '2026-10-01', to: '2026-10-31', basis: 'accrual', columns: ['name', 'amount'] }, sharedRoles })
  const salesReport = await report('synthetic-pantry-29', 'sales-by-customer'), expenseReport = await report('synthetic-pantry-30', 'expenses-by-vendor')
  const pack = (name, reportIds) => h.command('management-package.save', { name, reportIds, sharedRoles })
  const salesPackage = await pack('synthetic-pantry-31', [salesReport.id]), expensePackage = await pack('synthetic-pantry-32', [expenseReport.id]), mixedPackage = await pack('synthetic-pantry-33', [salesReport.id, expenseReport.id])
  for (const [cookie, allowed, denied, allowedPackage, deniedPackage, recordKind] of [[sales, salesReport, expenseReport, salesPackage, expensePackage, 'invoice'], [clerk, expenseReport, salesReport, expensePackage, salesPackage, 'bill']]) {
    const list = (await h.view('custom-reports', cookie)).reports, packages = (await h.view('management-packages', cookie)).packages
    assert.equal(at(list, r => r.id === allowed.id).can_edit, false)
    assert.equal(list.some(r => r.id === denied.id), false)
    assert.equal(at(packages, p => p.id === allowedPackage.id).can_edit, false)
    assert.equal(packages.some(p => [deniedPackage.id, mixedPackage.id].includes(p.id)), false)
    for (const door of [...exports('custom-reports', allowed.id).filter(p => !p.includes('/figures')), ...exports('management-packages', allowedPackage.id)]) await h.view(door, cookie)
    const rendered = await h.view(`custom-reports/${allowed.id}/render`, cookie)
    assert.equal(rendered.saved.can_edit, false)
    const row = at(rendered.report.rows, r => typeof r.values.amount === 'number' && r.values.amount > 0)
    const packaged = await h.view(`management-packages/${allowedPackage.id}/render`, cookie)
    assert.deepEqual(packaged.reports.map(r => r.report), [rendered.report])
    const query = new URLSearchParams({ row: row.id, column: 'amount' })
    const figure = await h.view(`custom-reports/${allowed.id}/figures?${query}`, cookie)
    assert.ok(figure.rows.length > 0)
    assert.equal(figure.rows.every(r => r.record.kind === recordKind && r.bank.length === 0 && r.documents.length === 0), true)
    for (const format of ['json', 'csv']) await h.view(`custom-reports/${allowed.id}/figures/export?${query}&format=${format}`, cookie)
    for (const door of [...exports('custom-reports', denied.id), ...exports('management-packages', deniedPackage.id), ...exports('management-packages', mixedPackage.id)]) await h.view(door, cookie, 404)
    await h.command('custom-report.save', { definition: allowed.definition }, cookie, 403)
    await h.command('custom-report.save', { id: allowed.id, revision: allowed.revision, definition: allowed.definition }, cookie, 403)
    await h.command('management-package.save', { name: 'synthetic-pantry-34', reportIds: [allowed.id] }, cookie, 403)
    await h.command('management-package.save', { id: allowedPackage.id, revision: allowedPackage.revision, name: allowedPackage.name, reportIds: [allowed.id] }, cookie, 403)
  }
}

async function salesLimits(h, { acct, customer, sales, salesEmail, day }) {
  await h.command('issuing-limit.save', { id: 'role:sales', issuing: '2500', credit: '200' })
  const limit = async () => (await h.view('state', sales)).settings.issuingLimits.effective
  const draft = (amount, extra = {}, cookie = sales) => h.command('invoice.save-draft', { customerId: customer.id, issueDate: day, lines: [{ description: 'synthetic-pantry-20', rate: amount, quantity: '1', accountId: acct['4000'], taxCode: 'exempt' }], ...extra }, cookie)
  const self = async (d, status = 200, revision) => h.command('invoice.approve-issue', { id: d.id, revision: d.revision, limitRevision: revision ?? (await limit()).revision }, sales, status)
  const own = await draft('1800'), issued = await self(own)
  const detail = JSON.parse(issued.self_approval)
  assert.deepEqual([detail.person, detail.source, detail.limit], [salesEmail, 'role', 250000])
  await self(await draft('3200'), 403)
  const target = await draft('1000', {}, h.owner)
  await h.command('invoice.approve', { id: target.id, revision: target.revision }); await h.command('invoice.issue', { id: target.id })
  assert.equal((await self(await draft('150', { kind: 'credit', creditFor: target.id }))).status, 'issued')
  await self(await draft('400', { kind: 'credit', creditFor: target.id }), 403)
  const correction = await draft('50', { kind: 'credit', creditFor: own.id }); await self(correction, 403)
  const otherCorrection = await draft('25', { kind: 'credit', creditFor: own.id }, h.owner)
  await h.command('invoice.approve', { id: otherCorrection.id, revision: otherCorrection.revision }, sales, 403)
  await h.command('invoice.save-draft', { id: own.id, revision: own.revision, customerId: customer.id, issueDate: day, lines: [{ description: 'synthetic-pantry-21', rate: '1', accountId: acct['4000'], taxCode: 'exempt' }] }, sales, 409)
  const pending = await draft('900'), previous = await limit()
  await h.command('issuing-limit.save', { id: 'role:sales', issuing: '', credit: '', revision: previous.revision })
  await self(pending, 409, previous.revision)
  const current = await limit(); await self(pending, 403, current.revision)
  await h.command('issuing-limit.save', { id: 'role:sales', issuing: '2500', credit: '200', revision: current.revision })
}
