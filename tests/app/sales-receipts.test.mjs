import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { worker, TOKEN } from './worker.mjs'

test('SALES-001 records cash and check sales, prints receipts and matches their deposit once', async t => {
  const app = await worker()
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const owner = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const headers = { origin: app.origin }
  await owner.request.post(`${app.origin}/auth/bootstrap`, { headers, data: { token: TOKEN, displayName: 'Olivia Owner' }, maxRedirects: 0 })
  await owner.request.post(`${app.origin}/setup`, { headers, form: { confirm: 'yes' }, maxRedirects: 0 })
  const command = async (op, data, status = 200) => {
    const r = await owner.request.post(`${app.origin}/api/pantry/command/${op}`, { headers, data })
    assert.equal(r.status(), status, await r.text())
    return r.json()
  }
  const view = async path => {
    const r = await owner.request.get(`${app.origin}/api/pantry/${path}`)
    assert.equal(r.status(), 200, await r.text())
    return r.json()
  }

  await command('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await command('chart.start', {})
  const acct = Object.fromEntries((await view('state')).accounts.map(a => [a.code, a.id]))
  const bank = await command('bank-account.save', { name: 'Checking', institution: 'Community Bank', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-01-01', openingBalance: '0' })
  const customer = await command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const goodsIncome = await command('account.save', { code: '4100', name: 'Product revenue', type: 'income' })
  const tax = await command('tax-code.save', { name: 'New York City', rate: '8.875', accountId: acct['2200'] })
  const service = await command('item.save', { name: 'Design session', kind: 'service', rate: '50.00', accountId: acct['4000'], taxCategory: 'taxable', taxCode: tax.id })
  const goods = await command('item.save', { name: 'Workbooks', kind: 'non-inventory', rate: '30.00', accountId: goodsIncome.id, taxCategory: 'non-taxable' })

  const page = await owner.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  await page.goto(`${app.origin}/app/sales`)
  await page.getByRole('combobox', { name: 'Show' }).selectOption('Sales receipts')
  await page.waitForURL('**/app/sales?tab=receipts')
  await page.getByLabel('Sale date').fill('2026-10-04')
  await page.getByLabel('Item 1').selectOption(service.id)
  await page.getByLabel('Quantity 1').fill('2')
  const cashRequest = page.waitForRequest(r => r.url().endsWith('/sales-receipt.record') && r.method() === 'POST')
  await page.getByRole('button', { name: 'Record sales receipt' }).click()
  await page.getByText('Recorded SR-00001.').waitFor()
  const replay = (await cashRequest).postDataJSON()
  assert.equal((await command('sales-receipt.record', replay)).number, 'SR-00001')
  await command('sales-receipt.record', { ...replay, date: '2026-10-05' }, 409)

  await page.getByLabel('Sale date').fill('2026-10-05')
  await page.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  await page.getByLabel('Payment method').selectOption('check')
  await page.getByLabel('Check number').fill('0057')
  await page.getByLabel('Item 1').selectOption(service.id)
  await page.getByRole('button', { name: 'Add item' }).click()
  await page.getByLabel('Item 2').selectOption(goods.id)
  await page.getByLabel('Quantity 2').fill('1.5')
  await page.getByRole('button', { name: 'Record sales receipt' }).click()
  await page.getByText('Recorded SR-00002.').waitFor()
  const receipts = await view('sales-receipts')
  const [check, cash] = receipts.receipts
  assert.deepEqual(receipts.receipts.map(r => [r.number, r.method, r.total_cents, r.status]), [
    ['SR-00002', 'check', 9944, 'undeposited'], ['SR-00001', 'cash', 10888, 'undeposited'],
  ])
  const pdfHref = await page.getByRole('link', { name: 'Print receipt SR-00002 (PDF)' }).getAttribute('href')
  const pdf = await owner.request.get(app.origin + pdfHref)
  assert.equal(pdf.status(), 200)
  assert.equal(pdf.headers()['content-type'], 'application/pdf')
  const pdfText = (await pdf.body()).toString('latin1')
  for (const expected of ['%PDF-', 'SR-00002', 'Cedar Studio', 'Design session', 'Workbooks', 'Sales tax', '$4.44', '$99.44', '0057']) {
    assert.ok(pdfText.includes(expected), expected)
  }
  assert.equal((await fetch(app.origin + pdfHref)).status, 401, 'a receipt PDF requires a native session')
  assert.equal((await fetch(`${app.origin}/api/pantry/command/sales-receipt.record`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(replay),
  })).status, 401)

  const clearing = (await view('state')).accounts.find(a => a.name === 'Payments to deposit')
  const postings = e => e.lines.map(l => [l.account_id, l.debit_cents, l.credit_cents])
  const before = (await view('journal')).entries
  const sale = id => before.find(e => e.source_id === id)
  assert.deepEqual(postings(sale(cash.id)), [[clearing.id, 10888, 0], [acct['4000'], 0, 10000], [acct['2200'], 0, 888]])
  assert.deepEqual(postings(sale(check.id)), [[clearing.id, 9944, 0], [acct['4000'], 0, 5000], [acct['2200'], 0, 444], [goodsIncome.id, 0, 4500]])
  assert.equal((await view('sales')).invoices.length, 0)
  const aging = await view('reports/receivables?to=2026-10-31')
  assert.equal(aging.itemsTotal, 0)
  assert.ok(aging.agrees)
  for (const basis of ['accrual', 'cash']) {
    const range = `from=2026-10-01&to=2026-10-31&basis=${basis}`
    const itemSales = await view(`reports/sales-by-item?${range}`)
    assert.deepEqual(Object.fromEntries(itemSales.rows.map(r => [r.id, r.amount])), { [service.id]: 15000, [goods.id]: 4500 })
    const customerSales = await view(`reports/sales-by-customer?${range}`)
    assert.deepEqual(Object.fromEntries(customerSales.rows.map(r => [r.id, r.amount])), { [customer.id]: 9500, unassigned: 10000 })
    const taxReport = await view(`reports/sales-tax?${range}`)
    assert.deepEqual(taxReport.totals, { taxable: 15000, charged: 1332, collected: 1332, owed: 1332 })
    assert.ok(taxReport.ledger.ties)
    for (const line of [['code', tax.id, 'owed'], ['account', acct['2200'], 'fromSales']]) {
      const detail = await view(`reports/detail?report=sales-tax&line=${encodeURIComponent(JSON.stringify(line))}&${range}`)
      assert.equal(detail.figure, 1332)
      assert.ok(detail.ties)
      assert.equal(detail.rows.length, 2)
      assert.ok(detail.rows.every(row => row.record.kind === 'entry' && row.record.id === row.entry.id))
    }
  }

  await command('sales-receipt.deposit', { date: '2026-10-04', bankAccountId: bank.id, receiptIds: [cash.id, check.id] }, 409)
  await page.getByRole('checkbox', { name: /SR-00001/ }).check()
  await page.getByRole('checkbox', { name: /SR-00002/ }).check()
  await page.getByText('Selected total $208.32').waitFor()
  await page.getByLabel('Deposit date').fill('2026-10-06')
  await page.getByLabel('Deposit to bank account').selectOption(bank.id)
  await page.getByRole('button', { name: 'Record bank deposit' }).click()
  const depositRow = page.getByRole('row', { name: /SR-00001, SR-00002/ })
  await depositRow.getByRole('button', { name: 'Find bank line' }).waitFor()
  await command('sales-receipt.deposit', { date: '2026-10-06', bankAccountId: bank.id, receiptIds: [cash.id, check.id] }, 409)
  await command('journal.reverse', { id: sale(cash.id).id, date: '2026-10-06' }, 409)
  const deposit = (await view('sales-receipts')).deposits[0]
  const afterDeposit = (await view('journal')).entries
  assert.equal(afterDeposit.length, before.length + 1)
  assert.deepEqual(postings(afterDeposit.find(e => e.source_id === deposit.id)), [[acct['1000'], 20832, 0], [clearing.id, 0, 20832]])
  await command('statement.import', {
    bankAccountId: bank.id, fileName: 'october.csv', content: 'Posting Date,Description,Amount\n10/07/2026,COUNTER DEPOSIT,208.32\n',
    opening: '0', closing: '208.32', start: '2026-10-01', end: '2026-10-31', confirmLast4: '4821',
  })
  const bankLine = (await view('bank/lines')).lines.find(l => l.description === 'COUNTER DEPOSIT')
  await depositRow.getByRole('button', { name: 'Find bank line' }).click()
  await page.getByLabel('Bank deposit line').selectOption(bankLine.id)
  await page.getByRole('button', { name: 'Match deposit', exact: true }).click()
  await depositRow.getByText('Matched', { exact: true }).waitFor()
  const matched = (await view('sales-receipts')).deposits[0]
  assert.equal((await view('bank/lines')).lines.find(l => l.id === bankLine.id).match_id, matched.match_id)
  await command('match.approve', { bankLineIds: [bankLine.id], journalLineIds: [deposit.posting_id] }, 409)
  assert.equal((await view('journal')).entries.length, afterDeposit.length, 'matching neither reposts income nor creates another deposit')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.deepEqual(errors, [])
})
