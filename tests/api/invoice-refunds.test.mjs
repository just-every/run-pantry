import { runJourneys } from '../related-journeys.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPortability } from '@runeditrun/rer/modules/portability'
import { fileRecords, importArchive } from '@runeditrun/rer/modules/portability/files'
import { migrationReplay } from '@runeditrun/rer/modules/portability/migration-history'
import { appliedMigrations } from '@runeditrun/rer/portability-migrations'
import { unstable_splitSqlQuery } from 'wrangler'
import policy from '../../src/pantry/archive-policy.mjs'
import { at, books, harness } from './harness.mjs'
import { recordHostedMigrations, saveHostedArchive } from './hosted-restore-journey.mjs'

async function setup(t) {
  const h = await harness()
  t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Test Bank', numberLast4: '4821',
    accountId: acct['1000'], openingDate: '2026-09-01', openingBalance: '0' })
  const cash = await h.command('account.save', { code: '1010', name: 'Cash on hand', type: 'asset' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const tax = await h.command('tax-code.save', { name: 'California 10%', rate: '10', state: 'CA', accountId: acct['2200'] })
  const item = (description, quantity, rate, taxCode = tax.id) => ({ description, quantity, rate, accountId: acct['4000'], taxCode })
  const issue = async (lines, extra = {}) => {
    const draft = await h.command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-01', dueDate: '2026-09-30', lines, ...extra })
    await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
    return h.command('invoice.issue', { id: draft.id })
  }
  const pay = (invoice, amount) => h.command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-05',
    amount, bankAccountId: bank.id, allocations: [{ targetId: invoice.id, amount }] })
  const selection = (invoice, quantity) => ({ invoiceId: invoice.id, date: '2026-10-01', cashAccountId: cash.id,
    lines: [{ lineId: invoice.lines[0].id, quantity }] })
  return { h, bank, customer, item, issue, pay, selection, tax }
}

test("SALES-002 approves, reconciles and restores itemized cash refunds", t => runJourneys(t, [
  ['SALES-002 records an approved itemized cash refund without changing the paid invoice or aging', salesRecordsAnApprovedItemizedCashRefundWithout],
  ['SALES-002 checks native bank scope, payment ceilings and the live credit limit at atomic self-approval', salesChecksNativeBankScopePaymentCeilingsAnd],
  ['SALES-002 reserves quantities atomically and caps fractional refunds at discounted net and tax', salesReservesQuantitiesAtomicallyAndCapsFractionalRefunds],
  ['SALES-002 keeps the original taxable base when a discount changes only the refund price', salesKeepsTheOriginalTaxableBaseWhenA],
  ['SALES-002 restores every saved receipt field and journal into a separate installation', salesRestoresEverySavedReceiptFieldAndJournal],
]))

async function salesRecordsAnApprovedItemizedCashRefundWithout(t) {
  const { h, bank, customer, item, issue, pay, selection } = await setup(t)
  const invoice = await issue([item('Studio lamps', '2', '100'), item('Shade', '1', '30', 'exempt')])
  const unpaid = await issue([item('Another order', '1', '30', 'exempt')])
  const approver = await h.member('approver@example.test', 'accountant', { canPost: true })
  const preparer = await h.member('preparer@example.test', 'bookkeeper', { canPost: true })
  const request = selection(invoice, '1')
  assert.equal((await h.send('/api/pantry/command/invoice-refund.prepare', request)).status, 401)
  await h.command('invoice-refund.prepare', request, preparer, 409)
  await pay(invoice, '250')
  const aging = () => h.view('reports/receivables?to=2026-10-31')
  const before = await aging()
  assert.equal(before.itemsTotal, unpaid.total_cents)

  const draft = await h.command('invoice-refund.prepare', request, preparer)
  assert.equal(draft.journal_id, null)
  await h.command('invoice-refund.post', { id: draft.id, revision: draft.revision }, approver, 409)
  await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision }, preparer, 403)
  const approved = await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision }, approver)
  assert.equal(approved.journal_id, null)
  const returns = await Promise.all([1, 2].map(() => h.command('invoice-refund.post', { id: approved.id, revision: approved.revision }, approver)))
  const [receipt, retry] = returns
  assert.deepEqual(retry, receipt, 'a retried posting issues one receipt and one journal')
  assert.equal(receipt.number, 'RR-0001')
  assert.equal(receipt.method, 'cash')
  assert.equal(receipt.customer_name, 'Cedar Studio')
  assert.equal(receipt.invoice_number, invoice.number)
  assert.equal(receipt.amount_cents, 11000)
  assert.deepEqual(receipt.lines.map(l => [l.description, l.quantityMilli, l.netCents, l.taxCents]), [['Studio lamps', 1000, 10000, 1000]])

  const { entries } = await h.view('journal')
  const journal = at(entries, e => e.id === receipt.journal_id)
  assert.equal(entries.filter(e => e.source_id === receipt.id).length, 1)
  assert.deepEqual([journal.status, journal.entry_date], ['posted', '2026-10-01'])
  assert.deepEqual(journal.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]), [
    ['4000', 10000, 0], ['2200', 1000, 0], ['1010', 0, 11000],
  ])
  await h.command('journal.reverse', { id: journal.id, date: '2026-10-01' }, h.owner, 409)
  assert.deepEqual(await aging(), before)
  const sales = await h.view('sales')
  assert.deepEqual(at(sales.invoiceRefunds, r => r.id === receipt.id), receipt)
  const paid = at(sales.invoices, i => i.id === invoice.id)
  assert.deepEqual([paid.status, paid.open_cents, paid.total_cents, paid.revision], ['issued', 0, 25000, invoice.revision])
  const excess = await h.command('invoice-refund.prepare', selection(invoice, '1.001'), preparer, 409)
  assert.match(excess.error, /exceeds the remaining quantity/)

  for (const basis of ['cash', 'accrual']) {
    const period = { from: '2026-10-01', to: '2026-10-31', basis }
    const taxReport = await h.view('reports/sales-tax?' + new URLSearchParams(period))
    assert.deepEqual(taxReport.totals, { taxable: -10000, charged: -1000, collected: -1000, owed: -1000 })
    const liability = at(taxReport.ledger.accounts, account => account.code === '2200')
    assert.deepEqual([liability.opening, liability.fromSales, liability.other, liability.closing, liability.ties], [2000, -1000, 0, 1000, true])
    for (const line of [['total', 'owed'], ['account', liability.id, 'fromSales']]) {
      const detail = await h.view('reports/detail?' + new URLSearchParams({ ...period, report: 'sales-tax', line: JSON.stringify(line) }))
      assert.deepEqual([detail.figure, detail.ties, detail.rows.length], [-1000, true, 1])
      assert.equal(detail.rows[0].date, '2026-10-01')
      if (line[0] === 'total') assert.match(detail.rows[0].description, /RR-0001/)
      else assert.equal(detail.rows[0].entry.id, receipt.journal_id)
    }
  }

  const credit = await issue([item('Another credit', '1', '200', 'exempt')], { kind: 'credit', creditFor: invoice.id, customerId: customer.id })
  const cashCredit = { sourceKind: 'credit', sourceId: credit.id, date: '2026-10-02', bankAccountId: bank.id, method: 'recorded', reason: 'Customer credit' }
  await h.command('customer-refund.prepare', { ...cashCredit, amount: '140.01' }, h.owner, 409)
  const creditDraft = await h.command('customer-refund.prepare', { ...cashCredit, amount: '140' })
  await h.command('customer-refund.approve', { id: creditDraft.id, revision: creditDraft.revision })
}

async function salesChecksNativeBankScopePaymentCeilingsAnd(t) {
  const { h, bank, customer, item, issue, pay, selection } = await setup(t)
  const invoice = await issue([item('Private order', '2', '100', 'exempt')])
  await pay(invoice, '200')
  const preparer = await h.member('refund-crew@example.test', 'bookkeeper', { canPost: true, paymentLimit: '125' })
  const scoped = await h.member('scoped@example.test', 'accountant', { canPost: true, bankAccounts: [bank.id] })
  const capped = await h.member('capped@example.test', 'accountant', { canPost: true, paymentLimit: '75' })
  const request = selection(invoice, '1')
  await h.command('invoice-refund.prepare', request, scoped, 403)
  const draft = await h.command('invoice-refund.prepare', request, preparer)
  const version = { id: draft.id, revision: draft.revision }
  assert.deepEqual((await h.view('sales', scoped)).invoiceRefunds, [])
  await h.command('invoice-refund.approve', version, scoped, 403)
  await h.command('invoice-refund.approve', version, capped, 403)
  const limitId = 'role:bookkeeper'
  const setLimit = (credit, revision) => h.command('issuing-limit.save', { id: limitId, credit, revision })
  const limit = async () => (await h.view('state', preparer)).settings.issuingLimits.effective.revision
  await setLimit('150')
  const staleLimit = await limit()
  await h.command('invoice-refund.approve', { ...version, limitRevision: staleLimit }, preparer, 403)
  await setLimit('80', staleLimit)
  await h.command('invoice-refund.post', { ...version, limitRevision: staleLimit }, preparer, 409)
  await h.command('invoice-refund.post', { ...version, limitRevision: await limit() }, preparer, 403)
  assert.equal(at((await h.view('sales')).invoiceRefunds, r => r.id === draft.id).status, 'draft')
  await setLimit('150', await limit())
  const expectedLimit = await limit()
  const recorded = await h.command('invoice-refund.post', { ...version, limitRevision: expectedLimit }, preparer)
  assert.deepEqual([recorded.status, recorded.approved_by, recorded.number], ['recorded', 'refund-crew@example.test', 'RR-0001'])
  const evidence = await h.db.prepare("SELECT at, approval_id, detail FROM pt_audit WHERE action = 'invoice-refund.post' AND subject_id = ?").bind(recorded.id).first()
  assert.ok(evidence.approval_id)
  assert.equal(JSON.parse(evidence.detail).selfApproval.limitRevision, expectedLimit)
  const daily = await h.view(`self-approved?day=${evidence.at.slice(0, 10)}&person=refund-crew%40example.test`)
  assert.equal(at(daily.documents, r => r.id === recorded.id).number, 'RR-0001')

  const next = await h.command('invoice-refund.prepare', request, preparer)
  const preview = await h.command('erasure.preview', { kind: 'contact', id: customer.id })
  assert.equal(at(preview.blockers, b => b.id === next.id).kind, 'invoice-refund')
}

async function salesReservesQuantitiesAtomicallyAndCapsFractionalRefunds(t) {
  const { h, tax, item, issue, pay, selection } = await setup(t)
  const discount = await h.command('account.save', { code: '4950', name: 'Sales discounts', type: 'income' })
  await h.command('discount-settings.save', { discountAccountId: discount.id })
  await h.command('tax-code.early-treatment', { id: tax.id, revision: tax.revision, treatment: 'reduce' })
  const invoice = await issue([item('Measured material', '3', '10.01')], { earlyPayment: { percent: '10', days: 10 } })
  await pay(invoice, '29.73')
  const post = refund => h.command('invoice-refund.post', { id: refund.id, revision: refund.revision })
  const first = await h.command('invoice-refund.prepare', selection(invoice, '0.5'))
  const approved = await h.command('invoice-refund.approve', { id: first.id, revision: first.revision })
  const one = await post(approved)
  assert.deepEqual(one.lines.map(l => [l.netCents, l.taxCents, l.taxableCents]), [[451, 45, 451]])
  const drafts = await Promise.all([1, 2].map(() => h.command('invoice-refund.prepare', selection(invoice, '2.5'))))
  const approvals = await Promise.all(drafts.map(d => h.send('/api/pantry/command/invoice-refund.approve', { id: d.id, revision: d.revision }, { cookie: h.owner })))
  assert.deepEqual(approvals.map(r => r.status).sort(), [200, 409])
  const two = await post(approvals.find(r => r.status === 200).value)
  assert.equal(two.number, 'RR-0002')
  assert.deepEqual(two.lines.map(l => [l.netCents, l.taxCents, l.taxableCents]), [[2252, 225, 2252]])
  assert.equal(one.amount_cents + two.amount_cents, 2973)
  await h.command('invoice-refund.prepare', selection(invoice, '0.001'), h.owner, 409)
}

async function salesKeepsTheOriginalTaxableBaseWhenA(t) {
  const { h, item, issue, pay, selection } = await setup(t)
  const discount = await h.command('account.save', { code: '4950', name: 'Sales discounts', type: 'income' })
  await h.command('discount-settings.save', { discountAccountId: discount.id })
  const invoice = await issue([item('Studio lamps', '2', '100')], {
    discounts: [{ type: 'amount', value: '20', afterTax: true }],
  })
  await pay(invoice, '200')
  const draft = await h.command('invoice-refund.prepare', selection(invoice, '1'))
  const approved = await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision })
  const receipt = await h.command('invoice-refund.post', { id: approved.id, revision: approved.revision })
  assert.deepEqual(receipt.lines.map(l => [l.netCents, l.taxCents, l.taxableCents]), [[9000, 1000, 10000]])
}

async function salesRestoresEverySavedReceiptFieldAndJournal(t) {
  const { h, item, issue, pay, selection } = await setup(t)
  const invoice = await issue([item('Archived lamp', '2', '100')])
  await pay(invoice, '220')
  const draft = await h.command('invoice-refund.prepare', selection(invoice, '0.5'))
  const approved = await h.command('invoice-refund.approve', { id: draft.id, revision: draft.revision })
  const receipt = await h.command('invoice-refund.post', { id: approved.id, revision: approved.revision })
  const row = await h.db.prepare('SELECT * FROM pt_invoice_refunds WHERE id = ?').bind(receipt.id).first()
  const directory = await mkdtemp(join(tmpdir(), 'pantry-refund-archive-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const archive = join(directory, 'books.rer')
  await recordHostedMigrations(h.db)
  await saveHostedArchive(h.db, archive, await h.bucket('PANTRY_DOCUMENTS'))
  const archived = []
  for await (const record of fileRecords(archive)) {
    if (record.kind !== 'part') continue
    archived.push(...record.items.filter(item => item.kind === 'row' && item.table === 'pt_invoice_refunds').map(item => item.row))
  }
  assert.deepEqual(archived, [row])

  const destination = await harness()
  t.after(() => destination.close())
  assert.equal(await destination.db.prepare('SELECT id FROM pt_invoice_refunds').first(), null)
  await destination.command('invoice-refund.post', { id: receipt.id, revision: receipt.revision }, destination.owner, 404)
  await recordHostedMigrations(destination.db)
  const plan = await appliedMigrations(process.cwd(), destination.db, 'DB', {}, unstable_splitSqlQuery)
  const service = await createPortability({ db: destination.db, policy, migrations: async () => migrationReplay(plan, policy),
    buckets: { PANTRY_DOCUMENTS: await destination.bucket('PANTRY_DOCUMENTS') } })
  const imported = await importArchive(service, archive, [])
  assert.ok(!imported.skippedTables?.includes('pt_invoice_refunds'), 'the import keeps the receipt table')
  assert.deepEqual(await destination.db.prepare('SELECT * FROM pt_invoice_refunds WHERE id = ?').bind(receipt.id).first(), row)
  assert.deepEqual((await destination.view('sales')).invoiceRefunds, [receipt])
  const journal = async h => at((await h.view('journal')).entries, e => e.id === receipt.journal_id)
  assert.deepEqual(await journal(destination), await journal(h))
}
