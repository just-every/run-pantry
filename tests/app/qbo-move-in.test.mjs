import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { entity, qboWorkbooks } from '../api/qbo-workbooks.mjs'
import { worker, TOKEN } from './worker.mjs'

test('QuickBooks workbook review tracks the selected files and bank balance before staging', async t => {
  const app = await worker()
  t.after(() => app.close())
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage(), request = page.request
  const headers = { origin: app.origin }
  assert.equal((await request.post(app.origin + '/auth/bootstrap', { headers, data: { token: TOKEN, displayName: 'Review Owner' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await request.post(app.origin + '/setup', { headers, form: { confirm: 'yes' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await request.post(app.origin + '/api/pantry/command/entity.save', { headers, data: entity })).status(), 200)
  await page.goto(app.origin + '/app/move-in')
  const pkg = await qboWorkbooks(), bank = pkg.banks[0]
  for (const [key, file] of Object.entries(pkg.files)) {
    await page.locator('#quickbooks-online-' + key).setInputFiles({ name: file.name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(file.base64, 'base64') })
  }
  await page.getByLabel('QuickBooks account name').fill(bank.account)
  await page.getByLabel('Bank', { exact: true }).fill(bank.institution)
  await page.getByLabel('Last four digits').fill(bank.last4)
  const balance = page.getByLabel('Reconciled statement balance')
  await balance.fill(bank.statementBalance)
  const preview = page.getByRole('button', { name: 'Preview (dry run)' })
  const commit = page.getByRole('button', { name: 'Import as staged records' })
  await preview.click()
  await commit.waitFor()
  assert.ok(await commit.isEnabled())
  await balance.fill('1.23')
  assert.ok(!await commit.isVisible() || !await commit.isEnabled(), 'the previous review cannot stage after an input changes')
  await preview.click()
  await commit.waitFor()
  assert.ok(await commit.isDisabled())
  await balance.fill(bank.statementBalance)
  await preview.click()
  await commit.waitFor()
  await commit.click()
  await page.getByText('360 history lines kept read-only for reference.').waitFor({ timeout: 120000 })
  await page.getByRole('button', { name: 'Next history page' }).click()
  await page.getByRole('button', { name: 'Previous history page' }).waitFor()
  const receipt = await (await request.get(app.origin + '/api/pantry/move-in')).json()
  assert.equal(receipt.jobs.length, 1)
  assert.equal(receipt.reports[0].cameIn.openInvoices, 42)
})
