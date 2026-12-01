import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { fakePlaid } from '../api/plaid.mjs'
import { books } from './books.mjs'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'

test('CONNECT-004 the bank connection shows the same disclosure as Settings, resumes Link, and records confirmation in Activity', async t => {
  const plaid = await fakePlaid()
  const app = await providerWorker({ bindings: plaid.bindings, outbound: plaid.outbound })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const owner = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const headers = { origin: app.origin }
  assert.equal((await owner.request.post(app.origin + '/auth/bootstrap', { headers, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await owner.request.post(app.origin + '/setup', { headers, form: { confirm: 'yes' }, maxRedirects: 0 })).status(), 303)
  await books(owner.request, app.origin)

  const page = await owner.newPage()
  const disclosure = page.getByRole('group', { name: 'Connection disclosure', exact: true })
  await page.goto(app.origin + '/app/settings/connections')
  await page.getByText('Plaid · Off', { exact: true }).click()
  const settings = await page.locator('[data-service="plaid"]').getByRole('group', { name: 'Connection disclosure' }).innerText()
  let linkLoads = 0
  await page.route('https://cdn.plaid.com/link/v2/stable/link-initialize.js', route => {
    linkLoads++
    return route.fulfill({ contentType: 'application/javascript', body: `
      window.Plaid = { create(o) { return {
        open() {
          if (!o.receivedRedirectUri) window.location.assign('/app/bank/connect?oauth_state_id=synthetic-return')
          else o.onSuccess('synthetic-public-token', { institution: { name: 'First Platypus Bank' } })
        },
        destroy() {},
      } } }
    ` })
  })
  const connectPath = app.origin + '/app/bank/connect'
  await page.evaluate(() => sessionStorage.setItem('pantry.plaid-link', JSON.stringify({
    token: 'synthetic-old-link', purpose: 'connect', confirmation: { id: 'synthetic-old-confirmation', version: 'previous-disclosure' },
  })))
  await page.goto(connectPath + '?oauth_state_id=old-return')
  await expect(page.getByRole('alert')).toContainText('confirm the current Plaid connection disclosure')
  assert.equal(linkLoads, 0)

  await page.goto(connectPath)
  await expect(disclosure).toBeVisible()
  assert.equal(await disclosure.innerText(), settings)
  const confirm = page.getByRole('checkbox', { name: /reviewed the Plaid connection disclosure and fees/ })
  const connect = page.getByRole('button', { name: 'Connect a bank or card', exact: true })
  await expect(connect).toBeDisabled()
  await confirm.check()
  await expect(connect).toBeEnabled()
  await confirm.uncheck()
  await expect(connect).toBeDisabled()
  assert.deepEqual(plaid.state.calls, [])
  assert.equal(linkLoads, 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

  await confirm.check()
  await connect.click()
  await expect(page.getByRole('heading', { name: '2 · Choose where each First Platypus Bank account goes' })).toBeVisible()
  assert.equal(linkLoads, 2)
  assert.deepEqual(plaid.state.calls.map(c => c.path), ['/link/token/create', '/item/public_token/exchange', '/accounts/get'])

  await page.goto(app.origin + '/app/activity')
  const row = page.getByRole('row').filter({ hasText: 'Confirmed the Plaid connection disclosure' })
  await expect(row).toContainText('Rosa Rivera')
  await row.getByText('Inspect history', { exact: true }).click()
  await expect(row).toContainText('sandbox')

  const item = await app.db.prepare('SELECT id FROM pt_feed_items').first()
  await app.db.prepare("UPDATE pt_feed_items SET status = 'relink', error_code = 'ITEM_LOGIN_REQUIRED' WHERE id = ?").bind(item.id).run()
  await page.goto(app.origin + '/app/bank')
  await page.getByRole('link', { name: 'Re-link', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Re-link First Platypus Bank' })).toBeVisible()
  assert.equal(await disclosure.innerText(), settings)
  const relink = page.getByRole('button', { name: 'Re-link through Plaid', exact: true })
  await expect(relink).toBeDisabled()
  assert.equal(plaid.state.calls.filter(c => c.path === '/link/token/create').length, 1)
  await confirm.check()
  await relink.click()
  await expect(page).toHaveURL(app.origin + '/app/bank')
  await expect.poll(async () => (await app.db.prepare('SELECT status FROM pt_feed_items WHERE id = ?').bind(item.id).first()).status).toBe('active')
  assert.equal(plaid.state.calls.filter(c => c.path === '/link/token/create').length, 2)
  assert.equal(plaid.state.calls.filter(c => c.path === '/item/public_token/exchange').length, 1)
})
