import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'

test('AGENT-002 the owner saves and disables a bank follow-up schedule and opens the escalation from Overview at 1440 and 390', async t => {
  const app = await providerWorker({ clock: true }); t.after(() => app.close())
  const { origin } = app
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const owner = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  assert.equal((await owner.request.post(origin + '/auth/bootstrap', { headers: { origin }, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await owner.request.post(origin + '/setup', { headers: { origin }, form: { confirm: 'yes' }, maxRedirects: 0 })).status(), 303)
  const command = async (op, data) => {
    const response = await owner.request.post(origin + '/api/pantry/command/' + op, { headers: { origin }, data })
    assert.equal(response.status(), 200, `${op}: ${await response.text()}`)
    return response.json()
  }
  const day = 86_400_000, date = new Date(Date.now() - 14 * day).toISOString().slice(0, 10)
  const openingDate = new Date(Date.parse(date) - day).toISOString().slice(0, 10)
  await command('entity.save', { legalName: 'Rivera Design Studio LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: openingDate, policies: '' })
  await command('chart.start', {})
  const state = await (await owner.request.get(origin + '/api/pantry/state')).json()
  const bank = await command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: state.accounts.find(a => a.code === '1000').id, numberLast4: '4821', openingDate, openingBalance: '0' })
  await command('statement.import', {
    bankAccountId: bank.id, fileName: 'unknown-deposit.csv', opening: '0', closing: '2150', start: date, end: date, confirmLast4: '4821',
    content: `Posting Date,Description,Amount\n${date},HENDERSON DEPOSIT,2150.00\n`,
  })

  const page = await owner.newPage(), errors = []
  page.on('pageerror', error => errors.push(String(error)))
  await page.goto(origin + '/app/questions')
  // An unexplained deposit is waiting, so before the first check the page may not say that all is explained.
  await expect(page.getByText(/has not checked your books yet/)).toBeVisible()
  await expect(page.getByText('All answered', { exact: true })).toHaveCount(0)
  const settings = page.getByRole('heading', { name: 'How Pantry asks', exact: true }).locator('..').locator('..')
  const enabled = page.getByRole('checkbox', { name: 'Follow up on unanswered bank questions' })
  await expect(enabled).not.toBeChecked()
  await enabled.check()
  await page.getByLabel('Remind the assignee after (days)').fill('1')
  await page.getByLabel('Escalate to me in Overview after (days)').fill('2')
  await settings.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Check the books now' }).click()
  await expect(page.getByRole('heading', { name: /\$2,150\.00 deposit on/ })).toBeVisible()
  await app.cron(Date.now() + 3 * day)

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(origin + '/app')
    await expect(page.getByText('Escalated to you', { exact: true })).toBeVisible()
    const question = page.getByRole('link', { name: /\$2,150\.00 deposit on/ })
    await expect(question).toHaveAttribute('href', /^\/app\/questions\?q=/)
    await question.click()
    await expect(page.getByText('Opened this conversation.')).toBeVisible()
    await expect(page.getByText(/Follow-up for owner@example\.test in Pantry/)).toBeVisible()
    await expect(page.getByText('Escalated to the owner in Overview.', { exact: true })).toBeVisible()
    await expect(page.getByLabel('Remind the assignee after (days)')).toHaveValue('1')
    await expect(page.getByLabel('Escalate to me in Overview after (days)')).toHaveValue('2')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  await enabled.uncheck()
  await settings.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(enabled).not.toBeChecked()
  await expect(page.getByLabel('Remind the assignee after (days)')).toHaveValue('1')
  await expect(page.getByLabel('Escalate to me in Overview after (days)')).toHaveValue('2')
  assert.deepEqual(errors, [])
})
