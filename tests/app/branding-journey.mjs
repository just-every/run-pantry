import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { chromium } from '@playwright/test'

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
    await writeFile(path, JSON.stringify({ ...branding, name }))
    execFileSync(process.execPath, [join(checkout, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], {
      cwd: checkout, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    })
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
    await page.goto(origin + '/app')
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page.waitForURL(origin + '/app')
    const appBrand = await page.locator('header .brand').innerText()
    assert.deepEqual([signInBrand, appBrand, await page.title()], [name, name, name])
  } finally {
    await browser.close()
  }
}
