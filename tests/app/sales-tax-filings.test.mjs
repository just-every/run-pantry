import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { worker, TOKEN } from './worker.mjs'

test('SALESTAX-002 schedule a state deadline and attach a return and remittance from the filing calendar', async t => {
  const app = await worker(); t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const owner = await browser.newContext({ viewport: { width: 390, height: 844 } })
  await owner.request.post(`${app.origin}/auth/bootstrap`, { headers: { origin: app.origin }, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })
  await owner.request.post(`${app.origin}/setup`, { headers: { origin: app.origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  const view = async path => (await owner.request.get(`${app.origin}/api/pantry/${path}`)).json()
  const command = async (op, data) => {
    const response = await owner.request.post(`${app.origin}/api/pantry/command/${op}`, { headers: { origin: app.origin }, data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }

  const { today } = await view('sales-tax/calendar'), year = Number(today.slice(0, 4)) - 1
  const from = `${year}-10-01`, to = `${year}-10-31`, dueDate = `${year}-11-20`
  await command('entity.save', { legalName: 'Rivera Design Studio LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: `${year}-01-01` })
  await command('chart.start', {})
  const acct = Object.fromEntries((await view('state')).accounts.map(a => [a.code, a.id]))
  const tax = await command('tax-code.save', { name: 'New York', state: 'NY', rate: '8', accountId: acct['2200'] })
  await command('tax-code.save', { name: 'New Jersey', state: 'NJ', rate: '6.625', accountId: acct['2200'] })
  await command('sales-tax.save-deadline', { state: 'NJ', from, to, dueDate, basis: 'accrual' })
  const customer = await command('contact.save', { kind: 'customer', name: 'Cedar Studio', termsDays: 30 })
  const invoice = await command('invoice.save-draft', { customerId: customer.id, issueDate: from, lines: [{ description: 'Design', quantity: '1', rate: '100', accountId: acct['4000'], taxCode: tax.id }] })
  await command('invoice.approve', { id: invoice.id, revision: invoice.revision })
  await command('invoice.issue', { id: invoice.id })
  const remit = await command('journal.save-draft', { date: dueDate, memo: 'New York October remittance', lines: [{ accountId: acct['2200'], debit: '8' }, { accountId: acct['1000'], credit: '8' }] })
  await command('journal.post', { id: remit.id, revision: remit.revision })

  const page = await owner.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${app.origin}/app/books?tab=sales-tax`)
  await page.getByRole('link', { name: 'Filing calendar' }).click()
  const calendar = page.getByRole('region', { name: 'Sales tax filing calendar' })
  await calendar.getByRole('button', { name: 'Add filing deadline' }).click()
  await calendar.getByLabel('State', { exact: true }).selectOption('NY')
  await calendar.getByLabel('Period start').fill(from)
  await calendar.getByLabel('Period end').fill(to)
  await calendar.getByLabel('Due date').fill(dueDate)
  await calendar.getByLabel('Filing basis').selectOption('accrual')
  const deadlineSaved = page.waitForResponse(r => r.url().endsWith('/command/sales-tax.save-deadline'))
  await calendar.getByRole('button', { name: 'Save deadline' }).click()
  const deadlineResponse = await deadlineSaved
  assert.equal(deadlineResponse.status(), 200, await deadlineResponse.text())
  const ny = calendar.getByRole('row').filter({ has: page.getByText('NY', { exact: true }) })
  const nj = calendar.getByRole('row').filter({ has: page.getByText('NJ', { exact: true }) })
  await expect(ny).toContainText('$8.00')
  await ny.getByRole('button', { name: 'Record return' }).click()
  await calendar.getByLabel('Date filed').fill(dueDate)
  const pdf = await readFile(new URL('../../fixtures/xero-api/files/br-0826.pdf', import.meta.url))
  await calendar.getByLabel('Filed return PDF').setInputFiles({ name: 'ny-return.pdf', mimeType: 'application/pdf', buffer: pdf })
  await calendar.getByLabel('Posted remittance').selectOption(remit.id)
  const returnSaved = page.waitForResponse(r => r.url().endsWith('/command/sales-tax.record-return'))
  await calendar.getByRole('button', { name: 'Record filed return' }).click()
  const returnResponse = await returnSaved
  assert.equal(returnResponse.status(), 200, await returnResponse.text())
  await expect(ny).toContainText('Filed')
  await expect(nj).toContainText('Overdue')
  const document = await owner.request.get(new URL(await ny.getByRole('link', { name: 'ny-return.pdf' }).getAttribute('href'), app.origin).href)
  assert.equal(document.status(), 200)
  assert.deepEqual(await document.body(), pdf)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await ny.getByRole('link', { name: /Remittance entry/ }).click()
  await expect(page.getByText('New York October remittance', { exact: false }).first()).toBeVisible()
  assert.deepEqual(errors, [])
})
