import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { chromium } from '@playwright/test'

const company = {
  email: 'company-contact@example.test', billingEmail: 'billing@example.test', phone: '+1 416 555 0123', address: '100 Ashgrove Test Way',
  currency: 'CAD', timeZone: 'America/Toronto',
}

export async function brandedCheckout(name) {
  const root = process.cwd(), checkout = await mkdtemp(join(tmpdir(), 'pantry-branding-'))
  try {
    // Build in an isolated checkout so the usual CI artifact and source files stay intact.
    await cp(root, checkout, { recursive: true, filter: source => {
      const top = relative(root, source).split(sep)[0]
      return !top.startsWith('.') && !['dist', 'node_modules', 'exports', 'delivery-artifact', 'rer-package'].includes(top)
    } })
    await symlink(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir')
    const path = join(checkout, 'src/branding.json')
    const branding = JSON.parse(await readFile(path, 'utf8'))
    const { email, billingEmail, phone, address, currency, timeZone } = company
    await writeFile(path, JSON.stringify({ ...branding, name, currency, timeZone, contact: { email, phone, address } }))
    const firstRun = join(checkout, 'src/first-run.json')
    const declaration = JSON.parse(await readFile(firstRun, 'utf8'))
    await writeFile(firstRun, JSON.stringify({ ...declaration, content: { name, ...company } }))
    execFileSync(process.execPath, [join(checkout, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], {
      cwd: checkout, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    })
    const client = join(checkout, 'dist/client')
    for (const file of (await readdir(client, { recursive: true })).filter(path => path.endsWith('.js'))) {
      const source = await readFile(join(client, file), 'utf8')
      assert.ok([email, billingEmail, phone, address].every(value => !source.includes(value)), `company contact data in public asset ${file}`)
    }
    return checkout
  } catch (error) {
    await rm(checkout, { recursive: true, force: true })
    throw error
  }
}

export async function brandingJourney(origin, name, token) {
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  try {
    const page = await browser.newPage()
    await page.goto(origin + '/signin')
    const signInBrand = await page.locator('main .brand [data-rer-name]').innerText()
    const bootstrap = await page.request.post(origin + '/auth/bootstrap', {
      headers: { origin }, data: { token, displayName: 'Ashgrove Owner' }, maxRedirects: 0,
    })
    assert.equal(bootstrap.status(), 303)
    const customer = await browser.newPage()
    await customer.goto(origin)
    assert.equal(await customer.locator('[data-rer-name]').innerText(), name)
    assert.equal(await customer.getByRole('heading', { name: 'Billing help' }).count(), 1)
    const billing = customer.locator('a[href^="mailto:"]')
    assert.equal(await billing.getAttribute('href'), `mailto:${company.billingEmail}`)
    assert.equal(await customer.getByRole('link', { name: 'Staff sign in' }).getAttribute('href'), '/signin')
    assert.equal((await customer.request.get(origin + '/api/pantry/state')).status(), 401)
    await page.goto(origin + '/app')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page.waitForURL(origin + '/app')
    const appBrand = await page.locator('header .brand').innerText()
    assert.deepEqual([signInBrand, appBrand, await page.title()], [name, name, name])
    await page.goto(origin + '/app/settings/business')
    assert.equal(await page.getByLabel('Legal name').inputValue(), name)
    assert.equal(await page.getByLabel('Currency', { exact: true }).inputValue(), company.currency)
    const settings = await (await page.request.get(origin + '/api/pantry/invoicing')).json()
    assert.equal(settings.sending.time_zone, company.timeZone)
    const save = await page.request.post(origin + '/api/pantry/command/sending.save', {
      headers: { origin }, data: { revision: settings.sending.revision, remindersOn: true, reminderDays: '-3,0,7', timeZone: company.timeZone, replyTo: 'private@example.test' },
    })
    assert.equal(save.status(), 200)
    await customer.reload()
    assert.equal(await billing.count(), 0)
    const body = await customer.locator('body').innerText()
    assert.ok([company.email, company.billingEmail, 'private@example.test'].every(address => !body.includes(address)))
  } finally {
    await browser.close()
  }
}
