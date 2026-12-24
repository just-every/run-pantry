import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from '@playwright/test'
import { books } from './books.mjs'
import { worker, TOKEN } from './worker.mjs'

test('INVOICE-007 mark both expenses in the books and invoice them with recorded hours', async t => {
  const app = await worker(); t.after(() => app.close())
  const browser = await chromium.launch({ headless: true }); t.after(() => browser.close())
  const context = await browser.newContext()
  const { origin } = app
  const request = context.request
  const boot = await request.post(origin + '/auth/bootstrap', { headers: { origin }, data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })
  assert.equal(boot.status(), 303)
  await request.post(origin + '/setup', { headers: { origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  await books(request, origin)
  const read = async path => {
    const r = await request.get(origin + '/api/pantry/' + path)
    assert.equal(r.status(), 200, await r.text())
    return r.json()
  }
  const command = async (op, data) => {
    const r = await request.post(origin + '/api/pantry/command/' + op, { headers: { origin }, data })
    assert.equal(r.status(), 200, await r.text())
    return r.json()
  }
  const state = await read('state')
  const customer = state.contacts.find(c => c.name === 'Cedar Studio')
  const vendor = state.contacts.find(c => c.name === 'Acme Contractors')
  const expenseAccount = state.accounts.find(a => a.code === '6000').id
  const incomeAccount = state.accounts.find(a => a.code === '4000').id
  // The Time page says what is missing before the first hour can be typed, and where to add it.
  const page = await context.newPage()
  await page.goto(origin + '/app/time')
  await page.getByLabel('Customer', { exact: true }).first().selectOption(customer.id)
  for (const words of ['To type a colleague’s hours, add them under People and permissions first.', 'This customer has no project yet. Add one below.', 'There is no service yet. Add one with its rate under Products & services.']) await page.getByText(words).waitFor()

  const project = await command('time-project.save', { customerId: customer.id, name: 'Brand refresh' })
  const service = await command('item.save', { name: 'Brand design', kind: 'service', rate: '100',
    accountId: incomeAccount, taxCategory: 'non-taxable' })
  await command('bill.save', { vendorId: vendor.id, reference: 'MATERIALS', billDate: '2026-09-18', post: true,
    lines: [{ description: 'Design materials', accountId: expenseAccount, amount: '400' }] })
  const bankLine = (await read('bank/lines')).lines.find(l => l.description.includes('ADOBE'))
  await command('match.approve', { bankLineIds: [bankLine.id], create: [{ type: 'fee', amount: '59.99', accountId: expenseAccount }] })

  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click()
  await page.goto(origin + '/app/sales?tab=bills')
  await page.getByRole('row').filter({ has: page.getByText('MATERIALS', { exact: true }) }).click()
  await click('Mark billable')
  await page.getByLabel('Bill to customer', { exact: true }).selectOption(customer.id)
  await page.getByLabel('Markup (%)', { exact: true }).fill('10')
  await click('Save billable expense')
  await page.getByText('Waiting for invoice · $440.00', { exact: true }).waitFor()

  await page.goto(origin + '/app/bank?tab=transactions')
  const bankRow = page.getByRole('row').filter({ hasText: 'ADOBE' })
  await click('Mark billable', bankRow)
  await bankRow.getByLabel('Bill to project', { exact: true }).selectOption(project.id)
  await bankRow.getByLabel('Invoice description', { exact: true }).fill('Design software')
  await click('Save billable expense', bankRow)
  await bankRow.getByText('Waiting for invoice · $59.99', { exact: true }).waitFor()

  await page.goto(origin + '/app/time')
  await page.getByLabel('Work date', { exact: true }).fill('2026-09-20')
  await page.getByLabel('Customer', { exact: true }).first().selectOption(customer.id)
  await page.getByLabel('Project', { exact: true }).selectOption(project.id)
  await page.getByLabel('Service item', { exact: true }).selectOption(service.id)
  await page.getByLabel('Hours', { exact: true }).fill('6.5')
  await click('Record hours')
  await page.getByRole('row').filter({ hasText: 'Brand design' }).getByText('Waiting for invoice', { exact: true }).waitFor()

  await page.goto(origin + '/app/sales')
  await click('Create invoice')
  await page.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  await page.getByLabel('Issue date', { exact: true }).fill('2026-09-25')
  const materialRow = page.getByRole('row').filter({ has: page.getByText('Design materials', { exact: true }) })
  await materialRow.getByText('$440.00', { exact: true }).waitFor()
  await click('Add expense', materialRow)
  const softwareRow = page.getByRole('row').filter({ has: page.getByText('Design software', { exact: true }) })
  await softwareRow.getByText('Brand refresh', { exact: true }).waitFor()
  await click('Add expense', softwareRow)
  for (const i of [1, 2]) {
    await page.getByLabel(`Line ${i} income account`, { exact: true }).selectOption(incomeAccount)
    await page.getByLabel(`Line ${i} sales tax code`, { exact: true }).selectOption('exempt')
  }
  await click('Save draft')
  await page.getByRole('row').filter({ hasText: 'Design materials' }).getByText('$440.00', { exact: true }).waitFor()
  const draft = (await read('sales')).invoices.find(i => i.status === 'draft')
  assert.deepEqual(draft.lines.map(l => l.amount_cents), [44000, 5999, 65000])
  assert.ok(draft.lines.slice(0, 2).every(l => l.billable_expense_id))
  assert.deepEqual([draft.lines[2].item_id, draft.lines[2].quantity_milli], [service.id, 6500])
  assert.equal((await read('time')).entries.find(entry => entry.item_id === service.id).invoiced, 1)
  assert.deepEqual((await read('billable-expenses?customerId=' + customer.id)).expenses, [])
  assert.deepEqual(errors, [])
})
