import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { currencyScenario } from '../api/currency-journey.mjs'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'

test('CURRENCY-001 an owner confirms a euro bill and an accountant approves both entries from Tools', async t => {
  const mail = []
  const { origin, close } = await providerWorker({
    bindings: { MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-currency-mail' },
    async outbound(request) {
      assert.equal(new URL(request.url).hostname, 'api.resend.com')
      mail.push(await request.json())
      return Response.json({ id: 'fixture-accountant-invitation' })
    },
  })
  t.after(close)
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const owner = await browser.newContext()
  const bootstrap = await owner.request.post(`${origin}/auth/bootstrap`, { headers: { origin }, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })
  assert.equal(bootstrap.status(), 303)
  await owner.request.post(`${origin}/setup`, { headers: { origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  const h = {
    async command(op, data) {
      const r = await owner.request.post(`${origin}/api/pantry/command/${op}`, { headers: { origin }, data })
      assert.equal(r.status(), 200, `${op} ${await r.text()}`)
      return r.json()
    },
    async view(path) {
      const r = await owner.request.get(`${origin}/api/pantry/${path}`)
      assert.equal(r.status(), 200, await r.text())
      return r.json()
    },
  }
  const { bill, rates } = await currencyScenario(h)
  const account = await h.command('account.save', { code: '6900', name: 'Unrealized exchange gain or loss', type: 'expense' })
  const setup = await owner.newPage()
  await setup.goto(`${origin}/app/currency`)
  await setup.getByLabel('Recorded bill', { exact: true }).selectOption(bill.id)
  await setup.getByLabel('Issue-date rate', { exact: true }).selectOption(rates[2].id)
  await setup.getByLabel('Original foreign total', { exact: true }).fill('1000.00')
  await setup.getByRole('checkbox', { name: /I confirm the original amount/ }).check()
  await setup.getByRole('button', { name: 'Confirm foreign amount worksheet' }).click()
  await expect(setup.getByRole('heading', { name: `EUR 1000.00 · ${bill.reference}` })).toBeVisible()

  const email = 'closing-accountant@example.test'
  await h.command('member.save', { email, name: 'Jordan Kim', role: 'accountant', canPost: true })
  const invite = mail.find(m => [m.to].flat().includes(email))
  const token = new URL(invite.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0]).searchParams.get('token')
  const accountant = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  assert.equal((await accountant.request.post(`${origin}/auth/confirm`, { headers: { origin }, data: { token }, maxRedirects: 0 })).status(), 303)
  const page = await accountant.newPage()
  await page.goto(`${origin}/app/tools`)
  await page.getByRole('link', { name: /Foreign amount worksheets/ }).click()
  await expect(page.getByRole('heading', { name: 'Foreign amount worksheets', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retain dated rate' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Retain rate comparison' })).toHaveCount(0)
  await page.getByLabel('Comparison date', { exact: true }).fill('2026-09-30')
  await page.getByLabel('New dated rate', { exact: true }).selectOption(rates[3].id)
  await page.getByRole('button', { name: 'Preview rate comparison' }).click()
  await expect(page.getByRole('status').filter({ hasText: '$20.00 loss' })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Retained rate comparisons' })).toHaveCount(0)
  await page.getByLabel('Saved month-end rate', { exact: true }).selectOption(rates[3].id)
  await page.getByLabel('Unrealized exchange gain or loss account', { exact: true }).selectOption(account.id)
  await page.getByRole('button', { name: 'Review revaluation' }).click()
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await expect(page.getByRole('status').filter({ hasText: 'Waiting for approval' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Revaluation review' }).getByText('$20.00 loss', { exact: true })).toBeVisible()
    await expect(page.getByRole('table', { name: 'Revaluation journal' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Reversal journal · Oct 1, 2026' })).toBeVisible()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }
  await page.getByRole('button', { name: 'Approve revaluation and reversal' }).click()
  const posted = page.getByRole('table', { name: 'Approved revaluations' })
  await expect(posted.getByRole('link', { name: /Posted journal/ })).toBeVisible()
  const reversal = posted.getByRole('link', { name: /Posted reversal/ })
  await expect(reversal).toBeVisible()
  await reversal.click()
  await expect(page.getByText(`FX revaluation reversal · Bill ${bill.reference}`).first()).toBeVisible()
  await expect(page.getByText('The entry this reverses', { exact: false })).toBeVisible()
  await expect(page.getByText('Bill used for the exchange revaluation', { exact: false })).toBeVisible()
})
