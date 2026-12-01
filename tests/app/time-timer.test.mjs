import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { worker, TOKEN } from './worker.mjs'

test('INVOICE-007 timer survives a reload and bills 6.5 hours at the catalog rate exactly once', async t => {
  const { origin, close } = await worker(); t.after(close)
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const owner = await browser.newContext({ timezoneId: 'UTC' })
  assert.equal((await owner.request.post(`${origin}/auth/bootstrap`, { headers: { origin }, data: { token: TOKEN, displayName: 'Olivia Owner' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await owner.request.post(`${origin}/setup`, { headers: { origin }, form: { confirm: 'yes' }, maxRedirects: 0 })).status(), 303)
  const call = async (op, data, status = 200) => {
    const response = await owner.request.post(`${origin}/api/pantry/command/${op}`, { headers: { origin }, data })
    assert.equal(response.status(), status, `${op}: ${await response.text()}`)
    return response.json()
  }
  await call('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await call('chart.start', {})
  const state = await (await owner.request.get(`${origin}/api/pantry/state`)).json()
  const income = state.accounts.find(a => a.code === '4000').id
  const customer = await call('contact.save', { kind: 'customer', name: 'Cedar Studio' })
  const project = await call('time-project.save', { customerId: customer.id, name: 'Brand refresh' })
  const service = await call('item.save', { name: 'Brand design hour', kind: 'service', rate: '125.00', accountId: income, taxCategory: 'non-taxable' })

  const page = await owner.newPage()
  // It is already tomorrow in the browser when the timer starts in New York.
  await page.clock.install({ time: new Date('2026-10-21T23:59:00Z') })
  await page.clock.pauseAt(new Date('2026-10-22T00:00:00Z'))
  await page.goto(`${origin}/app/time`)
  await page.getByRole('button', { name: 'Use timer', exact: true }).click()
  const form = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Track time', exact: true }) })
  await form.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  await form.getByLabel('Project', { exact: true }).selectOption(project.id)
  await form.getByLabel('Service item', { exact: true }).selectOption(service.id)
  await form.getByLabel('Work notes', { exact: true }).fill('Private design notes')
  await form.getByRole('button', { name: 'Start timer', exact: true }).click()
  const elapsed = page.getByRole('timer', { name: 'Elapsed time' })
  await expect(elapsed).toHaveText('00:00:00')
  await page.clock.fastForward('04:00:00')
  await page.reload()
  await expect(page.getByText(`${customer.name} · ${project.name} · ${service.name}`, { exact: true })).toBeVisible()
  await expect(elapsed).toHaveText('04:00:00')
  await page.clock.fastForward('02:30:00')
  await expect(elapsed).toHaveText('06:30:00')

  // Two concurrent requests submit the same stop. Neither answer reaches the tab.
  let stop, stopResponses
  const stopUrl = '**/command/time.save'
  await page.route(stopUrl, async route => {
    stop = route.request().postDataJSON()
    stopResponses = await Promise.all([
      route.fetch(),
      owner.request.post(`${origin}/api/pantry/command/time.save`, { headers: { origin }, data: stop }),
    ])
    await route.abort()
  })
  await page.getByRole('button', { name: 'Stop and save timer', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  for (const response of stopResponses) assert.equal(response.status(), 200, await response.text())
  const committed = await stopResponses[0].json()
  assert.deepEqual(await stopResponses[1].json(), committed)
  await page.unroute(stopUrl)
  await page.clock.fastForward('01:00:00')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Stopped timer', exact: true })).toBeVisible()
  await expect(elapsed).toHaveText('06:30:00')

  const [saved] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/command/time.save')),
    page.getByRole('button', { name: 'Save stopped timer', exact: true }).click(),
  ])
  assert.equal(saved.status(), 200, await saved.text())
  const entry = await saved.json()
  assert.deepEqual(entry, committed)
  assert.deepEqual([entry.person_email, entry.customer_id, entry.project_id, entry.item_id, entry.work_date, entry.minutes, entry.note],
    [state.actor.email, customer.id, project.id, service.id, '2026-10-21', 390, 'Private design notes'])
  const recorded = page.getByRole('row').filter({ hasText: service.name })
  await expect(recorded.getByRole('cell', { name: '6.50', exact: true })).toBeVisible()
  await expect(recorded.getByText('Waiting for invoice', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Use timer', exact: true })).toBeVisible()

  async function invoice(description) {
    await page.goto(`${origin}/app/sales`)
    await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
    await page.getByLabel('Customer', { exact: true }).selectOption(customer.id)
    await page.getByLabel('Line 1 description', { exact: true }).fill(description)
    await page.getByLabel('Line 1 rate', { exact: true }).fill('25.00')
    await page.getByLabel('Line 1 income account', { exact: true }).selectOption(income)
    await page.getByLabel('Line 1 sales tax code', { exact: true }).selectOption('exempt')
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/command/invoice.save-draft')),
      page.getByRole('button', { name: 'Save draft', exact: true }).click(),
    ])
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }

  const first = await invoice('Initial setup')
  const billed = first.lines.filter(l => l.item_id === service.id)
  assert.equal(billed.length, 1)
  assert.match(billed[0].description, /Brand design hour · Brand refresh · 2026-10-21/)
  assert.deepEqual([billed[0].quantity_milli, billed[0].unit_cents, billed[0].amount_cents], [6500, 12500, 81250])
  await expect(page.getByText(billed[0].description, { exact: true })).toBeVisible()
  await call('invoice.approve', { id: first.id, revision: first.revision })
  const issued = await call('invoice.issue', { id: first.id })
  assert.equal(issued.status, 'issued')
  assert.deepEqual(issued.lines.filter(l => l.item_id === service.id), billed)
  assert.ok(issued.lines.every(l => !l.description.includes('Private design notes')))

  assert.deepEqual(await call('time.save', stop), entry, 'retrying a completed stop returns the same entry even after invoicing')
  await call('time.save', { ...stop, elapsedMinutes: 391 }, 409)
  const second = await invoice('Follow-up setup')
  assert.notEqual(second.id, first.id)
  assert.equal(second.lines.some(l => l.item_id === service.id), false)
  await page.goto(`${origin}/app/time`)
  await expect(recorded).toHaveCount(1)
  await expect(recorded.getByText('On invoice', { exact: true })).toBeVisible()
})
