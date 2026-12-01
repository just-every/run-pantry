import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'

test('SALES-002 the paid invoice page issues a numbered cash refund receipt for selected items', async t => {
  const app = await providerWorker({ clock: true, bindings: {} })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-synthetic-pantry-clock': '2026-10-30T12:00:00Z' } })
  const headers = { origin: app.origin }
  const request = context.request
  assert.equal((await request.post(`${app.origin}/auth/bootstrap`, { headers, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })).status(), 303)
  await request.post(`${app.origin}/setup`, { headers, form: { confirm: 'yes' }, maxRedirects: 0 })
  const command = async (op, data) => {
    const result = await request.post(`${app.origin}/api/pantry/command/${op}`, { headers, data })
    assert.equal(result.status(), 200, `${op}: ${await result.text()}`)
    return result.json()
  }
  await command('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await command('chart.start', {})
  const { accounts } = await (await request.get(`${app.origin}/api/pantry/state`)).json()
  const acct = Object.fromEntries(accounts.map(a => [a.code, a.id]))
  const bank = await command('bank-account.save', { name: 'Checking', institution: 'Test Bank', numberLast4: '4821',
    accountId: acct['1000'], openingDate: '2026-09-01', openingBalance: '0' })
  const cash = await command('account.save', { code: '1010', name: 'Cash on hand', type: 'asset' })
  const customer = await command('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const tax = await command('tax-code.save', { name: 'New York 10%', rate: '10', accountId: acct['2200'] })
  const draft = await command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-10-01', lines: [
    { description: 'Studio lamps', quantity: '2', rate: '100', accountId: acct['4000'], taxCode: tax.id },
    { description: 'Shade', quantity: '1', rate: '30', accountId: acct['4000'], taxCode: 'exempt' },
  ] })
  await command('invoice.approve', { id: draft.id, revision: draft.revision })
  const invoice = await command('invoice.issue', { id: draft.id })
  await command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-10-05',
    amount: '250', bankAccountId: bank.id, allocations: [{ targetId: invoice.id, amount: '250' }] })

  const page = await context.newPage()
  await page.goto(`${app.origin}/app/sales?invoice=${invoice.id}`)
  const panel = page.locator('section.card').filter({ has: page.getByRole('heading', { name: `Cedar Studio — ${invoice.number}`, exact: true }) })
  await panel.getByText('Paid', { exact: true }).waitFor()
  const refunds = panel.locator('details').filter({ has: page.locator('summary', { hasText: 'Refund invoice items' }) })
  await refunds.locator('summary').click()
  await refunds.getByLabel('Refund quantity · Studio lamps (line 1)').fill('1')
  await refunds.getByLabel('Refund date', { exact: true }).fill('2026-10-30')
  await refunds.getByLabel('Cash account', { exact: true }).selectOption(cash.id)
  await refunds.getByRole('button', { name: 'Prepare item refund', exact: true }).click()
  await refunds.getByRole('button', { name: 'Approve item refund', exact: true }).click()
  await refunds.getByRole('button', { name: 'Record cash refund', exact: true }).click()
  await refunds.getByRole('heading', { name: /Refund receipt RR-0001/ }).waitFor()
  assert.deepEqual(await refunds.locator('td[data-label="Item"]').allTextContents(), ['Studio lamps'])
  assert.deepEqual(await refunds.locator('td[data-label="Net"]').allTextContents(), ['$100.00'])
  assert.deepEqual(await refunds.locator('td[data-label="Tax"]').allTextContents(), ['$10.00'])
  assert.equal(await refunds.getByLabel('Refund quantity · Studio lamps (line 1)').getAttribute('max'), '1')
  await page.reload()
  await panel.getByText('Paid', { exact: true }).waitFor()
  await refunds.locator('summary').click()
  await refunds.getByRole('heading', { name: /Refund receipt RR-0001/ }).waitFor()
  assert.match(await refunds.getByRole('link', { name: 'View refund journal entry' }).getAttribute('href'), /\/app\/reports\?record=entry%3A/)
})
