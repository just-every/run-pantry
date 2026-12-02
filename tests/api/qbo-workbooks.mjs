import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const filenames = {
  accounts: 'account-list', customers: 'customer-contact-list', vendors: 'vendor-contact-list',
  trialBalance: 'trial-balance', openInvoices: 'open-invoices', unpaidBills: 'unpaid-bills', generalLedger: 'general-ledger',
}

export async function qboWorkbooks() {
  const files = {}
  for (const [kind, filename] of Object.entries(filenames)) {
    const name = filename + '.xlsx'
    files[kind] = { name, base64: (await readFile(new URL(`../../fixtures/quickbooks-online-workbooks/${name}`, import.meta.url))).toString('base64') }
  }
  return { source: 'quickbooks-online', files, banks: [{ account: 'Pacific Checking', institution: 'Example Community Bank', last4: '0249', statementBalance: '324561.78' }] }
}

export const entity = { legalName: 'Brújula Field Services LLC', entityType: 'single-member-llc', state: 'CA', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-09-01' }
export const counts = { accounts: 24, customers: 128, vendors: 34, bankAccounts: 1, trialBalance: 6, openInvoices: 42, unpaidBills: 25, historyLines: 360 }
export const memo = 'Réfection — “North pier”, 計測 & calibration\n' + 'Inspection of anchor tolerances and equipment under a separate service order. '.repeat(30)

export async function checkBook(view) {
  const state = await view('state'), sales = await view('sales'), moveIn = await view('move-in')
  assert.deepEqual({
    accounts: state.accounts.length, customers: state.contacts.filter(c => c.kind === 'customer').length,
    vendors: state.contacts.filter(c => c.kind === 'vendor').length, bankAccounts: state.bankAccounts.length,
    openInvoices: sales.invoices.length, unpaidBills: sales.bills.length, historyLines: moveIn.history,
  }, Object.fromEntries(Object.entries(counts).filter(([key]) => key !== 'trialBalance')))
  const journal = await view('journal'), opening = journal.entries.find(e => e.source_kind === 'opening')
  assert.equal(opening.lines.length, counts.trialBalance)
  const customer = state.contacts.find(x => x.name === 'Élan Navigation 船舶')
  const vendor = state.contacts.find(x => x.name === 'Álamo Pump & Calibration')
  const retired = state.accounts.find(x => x.code === '1600')
  const invoice = sales.invoices.find(x => x.number === '000041')
  const bill = sales.bills.find(x => x.reference === 'SUP-011' && x.vendor_id === vendor.id)
  assert.deepEqual([customer.kind, customer.name, customer.email, customer.phone, customer.billing_address, customer.service_address, customer.active],
    ['customer', 'Élan Navigation 船舶', 'Billing@elan.example.com', '+1 415-555-0106', '9 Marine View\nOakland, CA 94607', 'Shipyard Gate 4, Oakland, CA', 1])
  assert.deepEqual([vendor.kind, vendor.name, vendor.email, vendor.phone, vendor.address, vendor.active],
    ['vendor', 'Álamo Pump & Calibration', 'receipts@alamo.example.com', '+1 206-555-0135', '12 Bay Street\nSeattle, WA 98101', 1])
  assert.deepEqual([retired.name, retired.type, retired.subtype, retired.description, retired.active],
    ['Legacy instruments (deleted)', 'asset', 'other', 'Archived before cutover', 0])
  assert.deepEqual([invoice.customer_id, invoice.issue_date, invoice.due_date, invoice.total_cents, invoice.open_cents, invoice.memo, invoice.status],
    [customer.id, '2026-08-01', '2026-08-31', 82016, 82016, 'Opening item from QuickBooks Online; original amount $1,000.46\n\n' + memo, 'issued'])
  assert.deepEqual([bill.vendor_name, bill.bill_date, bill.due_date, bill.total_cents, bill.open_cents, bill.status],
    ['Álamo Pump & Calibration', '2026-08-01', '2026-08-31', 19001, 19001, 'posted'])
  assert.equal(sales.bills.filter(b => b.reference === 'SUP-011').length, 2, 'a second vendor can use the same bill number')
  assert.equal(state.contacts.filter(c => c.email === customer.email).length, 2, 'shared email does not merge customers')
  assert.equal(state.contacts.filter(c => c.name.endsWith('(deleted)') && c.active === 0).length, 2)
  assert.equal(sales.deliveries.length, 0)
  assert.ok(sales.invoices.every(i => !i.link_token && !i.sent_at))
  assert.deepEqual(state.settings.members, [])
  const allHistory = []
  let after = 0
  do {
    const page = await view(`move-in/history?after=${after}`)
    allHistory.push(...page.lines)
    after = page.next
  } while (after !== null)
  assert.equal(allHistory.length, counts.historyLines)
  assert.deepEqual(allHistory.slice(0, 1).map(l => [l.account, l.txn_date, l.txn_type, l.num, l.name, l.memo, l.split, l.amount_cents]),
    [['Pacific Checking', '2026-01-01', 'Deposit', 'DEP-0000', customer.name, memo, 'Field services', 10000]])
  return { state, invoice, sales, moveIn, opening }
}

export async function qboWorkbookJourney(h, t) {
  const pkg = await qboWorkbooks()
  await h.command('entity.save', entity)
  assert.equal((await h.send('/api/pantry/command/move-in.preview', pkg)).status, 401)
  assert.equal((await h.send('/api/pantry/command/move-in.preview', pkg, { cookie: h.owner, headers: { origin: 'https://different.example.com' } })).status, 403)
  const preview = await h.command('move-in.preview', pkg)
  assert.deepEqual(preview.refused, [])
  assert.ok(preview.checks.every(c => c.ok), JSON.stringify(preview.checks))
  assert.deepEqual(preview.inputCounts, { ...counts, trialBalance: 7 })
  for (const [entity, accepted] of Object.entries(counts)) assert.equal(preview.counts[entity].accepted, accepted, entity)
  assert.deepEqual(preview.notImported.filter(x => x.dataset).map(x => [x.what, x.dataset, x.row]), [
    ['Report fields', 'customers', 5], ['Zero balance row', 'trialBalance', 11],
    ['Workbook links', 'openInvoices', 6], ['Invoice report memo', 'openInvoices', 6], ['Prior settlement', 'openInvoices', 6],
  ])
  assert.ok(preview.notImported.some(x => x.what === 'Staff access' && x.count === 0))
  assert.equal((await h.view('state')).contacts.length, 0)
  const duplicate = structuredClone(pkg)
  duplicate.files.openInvoices = { name: 'duplicates.csv', content: 'Customer,Date,Num,Open balance,Amount\nÉlan Navigation 船舶,08/01/2026,DUP,10,10\nÉlan Navigation — West,08/02/2026,DUP,10,10\n' }
  const rejected = await h.command('move-in.preview', duplicate)
  assert.match(rejected.refused[0].reason, /Duplicate transaction number/)
  assert.match(rejected.refused[0].sourceId, /DUP/)
  await h.command('move-in.commit', { ...duplicate, fingerprint: rejected.fingerprint }, undefined, 409)
  const reviewed = { ...pkg, fingerprint: preview.fingerprint }
  const start = performance.now()
  let result, requests = 0
  do {
    result = await h.command('move-in.commit', reviewed)
    assert.ok(++requests <= 30)
  } while (['queued', 'applying'].includes(result.job.state))
  t.diagnostic(`QuickBooks workbook staging: ${Math.round(performance.now() - start)} ms in ${requests} request(s)`)
  assert.equal(result.job.state, 'completed')
  const before = await checkBook(h.view)
  assert.deepEqual(before.moveIn.reports[0].cameIn, counts)
  const { results: originals } = await h.db.prepare(`SELECT o.name, o.sha256, c.bytes FROM ik_originals o
    JOIN ik_d1_original_chunks c USING (job_id, kind, original_key) WHERE o.job_id=? ORDER BY o.name, c.ordinal`).bind(result.job.id).all()
  for (const file of Object.values(pkg.files)) {
    const chunks = originals.filter(o => o.name === file.name)
    assert.equal(chunks.map(c => c.bytes).join(''), file.base64, file.name)
    assert.equal(chunks[0].sha256, createHash('sha256').update(Buffer.from(file.base64, 'base64')).digest('hex'))
  }
  const replay = await h.command('move-in.commit', reviewed)
  assert.equal(replay.job.id, result.job.id)
  assert.equal(replay.replayed, true)
  assert.deepEqual(await checkBook(h.view), before)
  assert.equal((await h.db.prepare("SELECT count(*) AS n FROM pt_audit WHERE action='move-in.import'").first()).n, 1)
  const cutover = before.moveIn.cutovers[0]
  await h.command('move-in.accept', { id: cutover.id, revision: cutover.revision })
  assert.equal((await h.command('move-in.commit', reviewed)).job.id, result.job.id, 'replay also works after sign-off')
  const [ar, ap] = await Promise.all([h.view('reports/receivables?to=2026-08-31'), h.view('reports/payables?to=2026-08-31')])
  assert.deepEqual([ar.itemsTotal, ar.agrees, ap.itemsTotal, ap.agrees], [889470, true, 484925, true])
  const { document } = await h.view(`invoice-documents/${before.invoice.id}/preview`)
  assert.deepEqual(document.facts, [['Billed to', 'Élan Navigation 船舶'], ['Issued', '2026-08-01'], ['Due', '2026-08-31']])
  assert.deepEqual(document.totals, [['Total', '$820.16'], ['Amount due', '$820.16']])
  assert.equal(document.notes[0], 'Opening item from QuickBooks Online; original amount $1,000.46')
  // The import does not publish old customer URLs. A local test link exercises
  // the same retained document through the signed-out customer route.
  const localLink = 'synthetic-pantry-workbook-view-0'
  await h.db.prepare('UPDATE pt_invoices SET link_token=? WHERE id=?').bind(localLink, before.invoice.id).run()
  const publicPage = await h.send(`/i/${localLink}`)
  assert.equal(publicPage.status, 200)
  for (const text of ['000041', 'Élan Navigation 船舶', '$820.16', '$1,000.46']) assert.ok(publicPage.value.includes(text), text)
  assert.ok(!publicPage.value.includes('North pier'), 'the source report memo remains in the owner books')
  assert.equal(h.mail.length, 0)
}
