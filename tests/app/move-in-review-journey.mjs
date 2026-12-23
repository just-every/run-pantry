// A company from another product moves in on the spreadsheet page. Its last bank
// statement does not show a card payment of the day before, and one customer
// asked for no reminders. Both are typed at review, as on the other ways in.
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { tables } from '../api/move-in-tables.mjs'
import { worker, TOKEN } from './worker.mjs'

const lists = { accounts: 'Chart of accounts', customers: 'Customers', vendors: 'Vendors', openInvoices: 'Open invoices', unpaidBills: 'Open bills', trialBalance: 'Opening trial balance' }

export async function moveInReviewJourney(t) {
  const app = await worker(); t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }), request = page.context().request, headers = { origin: app.origin }
  assert.equal((await request.post(app.origin + '/auth/bootstrap', { headers, data: { token: TOKEN, displayName: 'Synthetic Pantry Owner' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await request.post(app.origin + '/setup', { headers, form: { confirm: 'yes' }, maxRedirects: 0 })).status(), 303)
  const saved = await request.post(app.origin + '/api/pantry/command/entity.save', { headers, data: { legalName: 'Synthetic Pantry', entityType: 'other', currency: 'GBP', fiscalYearStart: 4, taxMethod: 'accrual', booksStart: '2026-11-01' } })
  assert.equal(saved.status(), 200, await saved.text())

  await page.goto(app.origin + '/app/move-in')
  await page.getByRole('tab', { name: 'Spreadsheet', exact: true }).click()
  await page.getByLabel('Spreadsheet cutover date').fill('2026-10-31')
  for (const [key, label] of Object.entries(lists)) {
    await page.getByLabel(label + ' spreadsheet', { exact: true }).setInputFiles({ name: key + '.csv', mimeType: 'text/csv', buffer: Buffer.from(tables[key]) })
    await page.getByText(new RegExp(`data rows · ${key}\\.csv$`)).waitFor()
  }
  for (const [label, value] of [['Account name 1', 'Current account'], ['Bank 1', 'Synthetic Bank'], ['Last four digits 1', '3302'], ['Reconciled statement balance 1', '8405.40'], ['Statement date 1', '2026-10-31'],
    ['Not on that statement yet 1', '2026-10-30, Membership, -190.00'], ['Customers who asked for no reminders', 'Quiet Friend LLP']]) await page.getByLabel(label, { exact: true }).fill(value)
  await page.getByRole('button', { name: 'Preview spreadsheets', exact: true }).click()
  await page.getByText('All match', { exact: true }).waitFor()
  await page.getByRole('heading', { name: 'Refused spreadsheet rows (0)', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.getByRole('button', { name: 'Import spreadsheet records as staged', exact: true }).click()
  // The person who signs reads the balances they sign, on a phone too.
  const opening = page.getByRole('heading', { name: /^Opening balances on / }).locator('../..')
  await opening.waitFor({ timeout: 30000 })
  const words = await opening.innerText()
  for (const part of ['Opening balances on Oct 31, 2026', '£8,215.40', 'Statement of Oct 31, 2026: £8,405.40, and −£190.00 not on it yet']) assert.ok(words.includes(part), words)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.getByRole('button', { name: 'Accountant sign-off', exact: true }).click()
  await page.getByText('Signed off', { exact: true }).waitFor()

  const state = await (await request.get(app.origin + '/api/pantry/state')).json()
  assert.deepEqual(state.contacts.filter(c => c.reminder_days === '[]').map(c => c.name), ['Quiet Friend LLP'])
}
