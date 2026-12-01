import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { worker, TOKEN } from './worker.mjs'

const origin = 'https://billing-qualification.runeditrun.com'
const carry = {
  version: 1, origin, business_id: 'synthetic-pantry-1',
  business_url: `${origin}/business/synthetic-pantry-1`,
  name: 'Example Business Co', legal_name: 'Example Business Company LLC',
  accent: null, logo_url: null, refreshed_at: '2026-10-27T09:00:00.000Z',
}
const productionBusiness = 'https://app.runeditrun.com/business'

async function regionalInvoiceJourney(page, appOrigin, recordScreen) {
  const customerName = 'Brisbane Example Studio'
  const clickCommand = async (target, op) => {
    const result = page.waitForResponse(response => response.url().endsWith(`/api/pantry/command/${op}`) && response.request().method() === 'POST')
    await target.click()
    const response = await result
    assert.equal(response.status(), 200, `${op}: ${await response.text()}`)
    return response.json()
  }
  await page.goto(`${appOrigin}/app/books`)
  const chart = await clickCommand(page.getByRole('button', { name: 'Start with a service-business chart', exact: true }), 'chart.start')
  const income = chart.accounts.find(account => account.code === '4000').id
  await page.getByRole('tab', { name: 'Sales tax', exact: true }).click()
  await page.getByRole('row').filter({ hasText: 'GST on sales' }).waitFor()
  await recordScreen('gst-codes')

  await page.goto(`${appOrigin}/app/sales?tab=contacts`)
  const contact = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Add a customer or vendor', exact: true }) })
  await contact.getByLabel('Name', { exact: true }).fill(customerName)
  const customer = await clickCommand(contact.getByRole('button', { name: 'Add', exact: true }), 'contact.save')
  await page.waitForURL(`${appOrigin}/app/sales/customer/${customer.id}`)
  await page.goto(`${appOrigin}/app/sales?tab=invoices`)
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
  await page.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  await page.getByLabel('Issue date', { exact: true }).fill('2026-09-29')
  await page.getByLabel('Line 1 description', { exact: true }).fill('Studio hire')
  await page.getByLabel('Line 1 quantity', { exact: true }).fill('1')
  await page.getByLabel('Line 1 rate', { exact: true }).fill('100.00')
  await page.getByLabel('Line 1 income account', { exact: true }).selectOption(income)
  const tax = page.getByLabel('Line 1 gst code', { exact: true })
  await tax.selectOption({ label: 'GST on sales (10.000%)' })
  await recordScreen('invoice-editor')
  const invoice = await clickCommand(page.getByRole('button', { name: 'Save draft', exact: true }), 'invoice.save-draft')
  assert.deepEqual([invoice.tax_cents, invoice.total_cents], [1000, 11000])
  await clickCommand(page.getByRole('button', { name: 'Approve', exact: true }), 'invoice.approve')
  await page.getByRole('button', { name: 'Issue', exact: true }).waitFor()
  await recordScreen('invoice-approved')
  const issued = await clickCommand(page.getByRole('button', { name: 'Issue', exact: true }), 'invoice.issue')
  assert.ok(issued.journal_id)
  await page.getByRole('button', { name: 'Issue a credit', exact: true }).waitFor()
  await recordScreen('invoice-issued')
  const preview = await page.request.get(`${appOrigin}/api/pantry/invoice-documents/${issued.id}/preview`)
  assert.equal(preview.status(), 200)
  assert.ok((await preview.json()).document.facts.some(([label, value]) => label === 'Currency' && value === 'AUD'))
}

export async function businessCarryJourney() {
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  try {
    const australia = ['australia', null]
    const scenarios = process.env.PANTRY_REGIONAL_SETUP_ONLY === '1' ? [australia] : [['carried', carry], ['name-only', { ...carry, legal_name: null }], ['missing', null], ['invalid', null, '{'], australia]
    for (const [scenario, business, malformed] of scenarios) {
      const regional = scenario === 'australia', widths = regional ? [1440, 390] : [1440]
      const app = await worker(business ? { RER_BUSINESS: JSON.stringify(business) } : malformed ? { RER_BUSINESS: malformed } : {})
      const contexts = []
      try {
        const owner = await browser.newContext(); contexts.push(owner)
        assert.equal((await owner.request.post(`${app.origin}/auth/bootstrap`, { headers: { origin: app.origin }, data: { token: TOKEN, displayName: 'Example Owner' }, maxRedirects: 0 })).status(), 303)
        const setup = await owner.newPage(), setupErrors = []
        setup.on('console', message => { if (/Content Security Policy|content-security-policy/i.test(message.text())) setupErrors.push(message.text()) })
        await setup.setViewportSize({ width: 1440, height: 1000 })
        await setup.goto(`${app.origin}/setup`)
        const confirmation = setup.getByRole('checkbox')
        await confirmation.check()
        assert.equal(await confirmation.isChecked(), true)
        if (process.env.PANTRY_PROOF_DIR) {
          for (const width of widths) {
            await setup.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
            await setup.screenshot({ path: `${process.env.PANTRY_PROOF_DIR}/business-${scenario}${regional ? '-' + width : ''}-confirmation.png`, fullPage: true })
          }
        }
        await setup.getByRole('button', { name: 'Finish setup', exact: true }).click()
        await setup.waitForURL(`${app.origin}/app`)
        assert.deepEqual(setupErrors, [], 'checking the confirmation renders without a CSP violation')
        await setup.close()
        const readSettings = async () => {
          const response = await owner.request.get(`${app.origin}/api/pantry/state`)
          assert.equal(response.status(), 200)
          return (await response.json()).settings
        }
        const initial = await readSettings()
        assert.equal(initial.entity, null, 'carrying a Business does not create accounting details')
        assert.deepEqual(initial.business, business ? { name: business.name, legalName: business.legal_name, origin: business.origin, url: business.business_url } : null)
        const storageState = await owner.storageState(), pages = []
        for (const width of [1440]) {
          const context = await browser.newContext({ storageState, viewport: { width, height: width === 390 ? 844 : 1000 } }); contexts.push(context)
          const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(String(error)))
          page.on('console', message => { if (/Content Security Policy|content-security-policy/i.test(message.text())) errors.push(message.text()) })
          pages.push({ page, errors, width })
          await page.goto(`${app.origin}/app/settings`)
          const summary = page.getByRole('link', { name: /^Business details/ })
          await summary.waitFor()
          if (business) assert.ok((await summary.innerText()).includes(business.name), `carried name in settings at ${width}`)
          await summary.click()
          await page.waitForURL(url => url.pathname === '/app/settings/business')
          const shared = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Your shared Business', exact: true }) })
          await shared.waitFor()
          const existing = shared.getByRole('link', { name: 'Use your existing Business', exact: true })
          assert.equal(await existing.getAttribute('href'), business ? business.origin + '/business' : productionBusiness)
          const link = business ? shared.getByRole('link', { name: business.name, exact: true }) : existing
          assert.equal(await link.getAttribute('href'), business?.business_url ?? productionBusiness)
          assert.equal(await link.getAttribute('target'), '_blank')
          assert.ok((await link.getAttribute('rel')).split(/\s+/).includes('noreferrer'))
          if (business) {
            const content = await shared.innerText()
            assert.ok(content.includes(business.name), `carried identity at ${width}`)
            assert.ok(content.includes(new URL(business.origin).host), `carried source at ${width}`)
            assert.equal(await page.locator(`a[href="${productionBusiness}"]`).count(), 0)
          }
          assert.equal(await page.getByText(/not copied into Pantry yet/).count(), 0)
          assert.equal(await page.getByLabel('Legal name', { exact: true }).inputValue(), business ? business.legal_name ?? business.name : '')
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `business setup fits ${width}`)
          if (process.env.PANTRY_PROOF_DIR) await page.screenshot({ path: `${process.env.PANTRY_PROOF_DIR}/business-${scenario}-${width}.png`, fullPage: true })
        }
        let saved
        for (const { page, errors, width } of pages) {
          const recordScreen = async stage => {
            for (const proofWidth of widths) {
              await page.setViewportSize({ width: proofWidth, height: proofWidth === 390 ? 844 : 1000 })
              assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${stage} business fits ${proofWidth}`)
              if (process.env.PANTRY_PROOF_DIR) await page.screenshot({ path: `${process.env.PANTRY_PROOF_DIR}/business-${scenario}-${proofWidth}-${stage}.png`, fullPage: true })
            }
            await page.setViewportSize({ width, height: 1000 })
          }
          for (const label of ['Business address country', 'Business address region', 'Book currency', 'Tax profile']) {
            assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), '', `${label} must be chosen`)
          }
          if (regional) await recordScreen('first-run')
          const legalName = business ? business.legal_name ?? business.name : regional ? 'Ashgrove Example Pty Ltd' : 'Example Accounting LLC'
          await page.getByLabel('Legal name', { exact: true }).fill(legalName)
          await page.getByLabel('Entity type', { exact: true }).selectOption(regional ? 'company' : 'single-member-llc')
          const currency = regional ? 'AUD' : 'USD', profile = regional ? 'au-gst' : 'us-sales-tax'
          await page.getByLabel('Book currency', { exact: true }).selectOption(currency)
          await page.getByLabel('Tax profile', { exact: true }).selectOption(profile)
          await page.getByLabel('Business address country', { exact: true }).selectOption(regional ? 'AU' : 'US')
          assert.equal(await page.getByLabel('Book currency', { exact: true }).inputValue(), currency)
          assert.equal(await page.getByLabel('Tax profile', { exact: true }).inputValue(), profile)
          await page.getByLabel('Business address region', { exact: true }).selectOption(regional ? 'QLD' : 'NY')
          await page.getByLabel('Fiscal year starts', { exact: true }).selectOption(regional ? '7' : '4')
          await page.getByLabel('Books start', { exact: true }).fill('2026-01-01')
          await page.getByLabel('Tax accounting method (declared with your accountant)', { exact: true }).selectOption('cash')
          await page.getByLabel('Book and report policies', { exact: true }).fill('Revenue recognized when invoiced; accountant reviews exceptions.')
          if (regional) await recordScreen('ready')
          const saving = page.waitForResponse(response => response.url().endsWith('/api/pantry/command/entity.save') && response.request().method() === 'POST')
          await page.getByRole('button', { name: saved ? 'Save business' : 'Set up the business', exact: true }).click()
          const response = await saving
          assert.equal(response.status(), 200)
          saved = await response.json()
          await page.getByRole('button', { name: 'Save business', exact: true }).waitFor()
          assert.deepEqual([saved.legal_name, saved.currency, saved.book_basis, saved.tax_method, saved.address_country, saved.state, saved.tax_profile, saved.fiscal_year_start], regional
            ? [legalName, 'AUD', 'accrual', 'cash', 'AU', 'QLD', 'au-gst', 7]
            : [legalName, 'USD', 'accrual', 'cash', 'US', 'NY', 'us-sales-tax', 4])
          assert.equal(saved.policies, 'Revenue recognized when invoiced; accountant reviews exceptions.')
          await page.goto(`${app.origin}/app/settings`)
          const summary = page.getByRole('link', { name: /^Business details/ })
          await summary.getByText(legalName, { exact: true }).waitFor()
          await summary.click()
          await page.getByRole('button', { name: 'Save business', exact: true }).waitFor()
          assert.equal(await page.getByLabel('Legal name', { exact: true }).inputValue(), legalName)
          assert.deepEqual((await readSettings()).entity, saved, 'saved details survive settings navigation')
          await page.reload()
          await page.getByRole('button', { name: 'Save business', exact: true }).waitFor()
          assert.equal(await page.getByLabel('Legal name', { exact: true }).inputValue(), saved.legal_name, 'saved accounting name takes precedence over carry')
          assert.deepEqual((await readSettings()).entity, saved, 'opening the carried Business does not overwrite saved details')
          if (regional) {
            assert.equal(await page.getByLabel('Business address country', { exact: true }).inputValue(), 'AU')
            assert.equal(await page.getByLabel('Business address region', { exact: true }).inputValue(), 'QLD')
            assert.equal(await page.getByLabel('Book currency', { exact: true }).inputValue(), 'AUD')
            assert.equal(await page.getByLabel('Tax profile', { exact: true }).inputValue(), 'au-gst')
            await recordScreen('saved')
            await page.getByRole('link', { name: 'Continue to setup steps' }).click()
            const checklist = (await (await owner.request.get(`${app.origin}/api/pantry/state`)).json()).overview.steps.find(step => step.key === 'business')
            assert.equal(checklist.done, true)
            await page.getByText(checklist.detail, { exact: true }).waitFor()
            await recordScreen('summary')
            await page.goto(`${app.origin}/app/settings/business`)
            await page.getByRole('button', { name: 'Save business', exact: true }).waitFor()
          }
          const correctedName = `Example Accounting ${scenario} LLC`
          await page.getByLabel('Legal name', { exact: true }).fill(correctedName)
          const updating = page.waitForResponse(response => response.url().endsWith('/api/pantry/command/entity.save') && response.request().method() === 'POST')
          await page.getByRole('button', { name: 'Save business', exact: true }).click()
          const updated = await updating
          assert.equal(updated.status(), 200)
          saved = await updated.json()
          assert.equal(saved.legal_name, correctedName)
          await page.reload()
          await page.getByRole('button', { name: 'Save business', exact: true }).waitFor()
          assert.equal(await page.getByLabel('Legal name', { exact: true }).inputValue(), correctedName, 'an owner correction stays saved over the carry suggestion')
          assert.deepEqual((await readSettings()).entity, saved)
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `saved business fits ${width}`)
          if (regional) await regionalInvoiceJourney(page, app.origin, recordScreen)
          assert.deepEqual(errors, [], `business setup has no page errors at ${width}`)
          if (process.env.PANTRY_PROOF_DIR && !regional) await page.screenshot({ path: `${process.env.PANTRY_PROOF_DIR}/business-${scenario}-saved-${width}.png`, fullPage: true })
        }
      } finally {
        for (const context of contexts.reverse()) await context.close()
        await app.close()
      }
    }
  } finally { await browser.close() }
}
