import { runJourneys } from '../related-journeys.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { worker, TOKEN } from './worker.mjs'
import { providerWorker } from './provider-worker.mjs'
import { checkJourney } from './check-journey.mjs'

test("CHECK-001 / BILLPAY-002 prints vendor checks and releases held first payments after review", t => runJourneys(t, [
  ['CHECK-001 write, align, print and void checks with bank CSV and cleared status at 1440 and 390', checkWriteAlignPrintAndVoidChecksWith],
  ['BILLPAY-002 threshold, callback task and second-person release in Checks', billpayThresholdCallbackTaskAndSecondPersonRelease],
]))

async function checkWriteAlignPrintAndVoidChecksWith(t) {
  const app = await worker(); t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const owner = await browser.newContext(), origin = app.origin
  await owner.request.post(`${origin}/auth/bootstrap`, { headers: { origin }, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })
  await owner.request.post(`${origin}/setup`, { headers: { origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  await checkJourney({ browser, owner, origin })
  await owner.close()
}

async function billpayThresholdCallbackTaskAndSecondPersonRelease(t) {
  const mail = []
  const app = await providerWorker({ bindings: { MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-mail-key' }, async outbound(request) {
    assert.equal(new URL(request.url).hostname, 'api.resend.com')
    mail.push(await request.json())
    return Response.json({ id: `mail-${mail.length}` })
  } }); t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const { origin } = app
  const owner = await browser.newContext({ viewport: { width: 390, height: 900 } })
  assert.equal((await owner.request.post(`${origin}/auth/bootstrap`, { headers: { origin }, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })).status(), 303)
  await owner.request.post(`${origin}/setup`, { headers: { origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  const cmd = async (op, data) => {
    const r = await owner.request.post(`${origin}/api/pantry/command/${op}`, { headers: { origin }, data })
    assert.equal(r.status(), 200, await r.text())
    return r.json()
  }
  await cmd('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await cmd('chart.start', {})
  const state = await (await owner.request.get(`${origin}/api/pantry/state`)).json()
  const acct = Object.fromEntries(state.accounts.map(a => [a.code, a.id]))
  const bank = await cmd('bank-account.save', { name: 'Checking', institution: 'Community Bank', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-08-31', openingBalance: '0' })
  const vendor = await cmd('contact.save', { kind: 'vendor', name: 'Cedar Repair', phone: '212-555-0133' })
  const positivePay = { name: 'Bank layout', account: 'checking', columns: ['number', 'amount', 'date', 'status'].map(field => ({ field, header: field })),
    header: true, delimiter: ',', dateFormat: 'YYYY-MM-DD', amountFormat: 'decimal', issueCode: 'I', voidCode: 'V' }
  await cmd('check.settings', { bankAccountId: bank.id, nextNumber: 4101, stock: 'voucher', positivePay })

  const email = 'reviewer@example.test'
  await cmd('member.save', { email, name: 'Bea Reviewer', role: 'accountant', canPost: true })
  const invitation = mail.find(m => [m.to].flat().includes(email))
  assert.ok(invitation)
  const inviteUrl = new URL(invitation.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  const reviewer = await browser.newContext({ viewport: { width: 390, height: 900 } })
  assert.equal((await reviewer.request.post(`${origin}/auth/confirm`, { headers: { origin }, data: { token: inviteUrl.searchParams.get('token') }, maxRedirects: 0 })).status(), 303)

  const page = await owner.newPage()
  await page.goto(`${origin}/app/bank?tab=checks`)
  await page.getByLabel('First-payment threshold (USD)').fill('100.00')
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/check.first-payment-settings') && r.ok()),
    page.getByRole('button', { name: 'Save first-payment threshold' }).click()])
  await page.getByLabel('Write as').selectOption('expense')
  await page.getByLabel('Check date').fill('2026-09-02')
  await page.getByLabel('Payee').selectOption(vendor.id)
  await page.getByLabel('Expense account').selectOption(acct['6000'])
  await page.getByLabel('Expense amount').fill('120.00')
  await page.getByLabel('Expense description').fill('Shop repair')
  await page.getByRole('button', { name: 'Issue checks', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'No checks were issued' })).toBeVisible()
  await expect(page.getByText('212-555-0133', { exact: true })).toBeVisible()
  await expect(page.getByText('4101', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Record completed callback' }).click()
  await expect(page.getByText(/Callback recorded by Rosa Rivera/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve and issue check' })).toHaveCount(0)

  const reviewPage = await reviewer.newPage()
  await reviewPage.goto(`${origin}/app/bank?tab=checks`)
  await expect(reviewPage.getByText('Shop repair', { exact: false })).toBeVisible()
  await reviewPage.getByRole('button', { name: 'Approve and issue check' }).click()
  await expect(reviewPage.getByRole('heading', { name: 'Checks 4101–4101' })).toBeVisible()
  await expect(reviewPage.getByRole('heading', { name: 'First-payment holds' })).toHaveCount(0)
  await expect(reviewPage.getByRole('link', { name: 'Print batch' })).toBeVisible()
  assert.equal(await reviewPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
}
