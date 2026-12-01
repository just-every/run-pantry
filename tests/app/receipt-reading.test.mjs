import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium, expect } from '@playwright/test'
import { books } from './books.mjs'
import { selectablePdf } from './capture-fixtures.mjs'
import { worker, TOKEN } from './worker.mjs'

async function highlighted(figure, field, text, needsConfirmation = false) {
  const region = figure.locator(`.receipt-pdf-highlight[data-field="${field}"]`)
  await expect(region).toBeVisible()
  assert.equal(await region.evaluate(node => node.classList.contains('needs-confirmation')), needsConfirmation)
  await expect(figure.getByRole('listitem').filter({ hasText: text })).toContainText(needsConfirmation ? 'Low confidence' : 'High confidence')
  assert.ok(await region.evaluate(node => {
    const canvas = node.parentElement.querySelector('canvas')
    const marked = node.getBoundingClientRect(), sheet = canvas.getBoundingClientRect()
    const dx = canvas.width / sheet.width, dy = canvas.height / sheet.height
    const pixels = canvas.getContext('2d').getImageData((marked.left - sheet.left) * dx, (marked.top - sheet.top) * dy, marked.width * dx, marked.height * dy).data
    return pixels.some((pixel, i) => i % 4 === 0 && pixel < 120 && pixels[i + 3] === 255)
  }), `${field} highlight overlaps printed content on the rendered PDF`)
}

test('CAPTURE-003 selectable PDFs suggest receipt fields and highlight conflicting totals without a model', async t => {
  const app = await worker(); t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const owner = await browser.newContext({ viewport: { width: 1440, height: 900 } }); t.after(() => owner.close())
  const origin = app.origin, headers = { origin }
  assert.equal((await owner.request.post(`${origin}/auth/bootstrap`, { headers, data: { token: TOKEN, displayName: 'Olivia Owner' }, maxRedirects: 0 })).status(), 303)
  assert.equal((await owner.request.post(`${origin}/setup`, { headers, form: { confirm: 'yes' }, maxRedirects: 0 })).status(), 303)
  await books(owner.request, origin)
  const view = async path => {
    const response = await owner.request.get(`${origin}/api/pantry/${path}`)
    assert.equal(response.status(), 200)
    return response.json()
  }
  const originalJournal = await view('journal')
  assert.equal((await view('receipts/settings')).reader.saved, null)
  const clear = selectablePdf([[[30, 350, 'Vendor: Cedar Stationery'], [30, 320, 'Date: 10/22/2026'], [30, 275, 'Subtotal $16.75'],
    [30, 250, 'Tax $2.00'], [30, 210, 'TOTAL'], [210, 210, '$18.75']]])
  const ambiguous = selectablePdf([[[30, 350, 'Juniper Coffee'], [30, 320, 'Receipt date: 2026-10-23'], [30, 210, 'TOTAL PAID CAD 24.00']],
    [[30, 350, 'Receipt continued'], [30, 210, 'Grand Total USD 27.50']]])
  const page = await owner.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`${origin}/app/receipts`)
  await expect(page.getByText('Pantry can read PDFs with selectable text without an AI key.')).toBeVisible()
  const upload = (name, buffer) => page.getByLabel('Upload a file', { exact: true }).setInputFiles({ name, buffer, mimeType: 'application/pdf' })
  const card = name => page.locator('.receipt-card').filter({ has: page.getByRole('link', { name, exact: true }) })
  await upload('Cedar.pdf', clear)
  const cedar = card('Cedar.pdf')
  await expect(cedar.getByText('Read from PDF text', { exact: true })).toBeVisible()
  await expect(cedar.getByLabel('Vendor', { exact: true })).toHaveValue('Cedar Stationery')
  await expect(cedar.getByLabel('Date', { exact: true })).toHaveValue('2026-10-22')
  await expect(cedar.getByLabel('Total', { exact: true })).toHaveValue('18.75')
  await expect(cedar.getByText('Confirm the total.')).toHaveCount(0)
  await cedar.getByText('View highlighted PDF', { exact: true }).click()
  const cedarPage = cedar.getByRole('figure', { name: 'Highlighted PDF page 1' })
  await highlighted(cedarPage, 'vendor', 'Cedar Stationery')
  await highlighted(cedarPage, 'date', '10/22/2026')
  await highlighted(cedarPage, 'total', '$18.75')
  assert.ok(await cedarPage.locator('[data-field="total"]').evaluate(node => {
    const marked = node.getBoundingClientRect(), sheet = node.parentElement.getBoundingClientRect()
    return (marked.left - sheet.left) / sheet.width > 0.6
  }), 'the separated amount is highlighted in the value column')

  await page.setViewportSize({ width: 390, height: 844 })
  await upload('Juniper.pdf', ambiguous)
  const juniper = card('Juniper.pdf')
  await expect(juniper.getByText('Confirm the total.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(juniper.getByLabel('Vendor', { exact: true })).toHaveValue('Juniper Coffee')
  await expect(juniper.getByLabel('Date', { exact: true })).toHaveValue('2026-10-23')
  const total = juniper.getByLabel('Total', { exact: true })
  await expect(total).toHaveValue('')
  await expect(total).toHaveAttribute('required', '')
  await expect(juniper.getByText('Confirm the vendor.', { exact: true })).toBeVisible()
  await expect(juniper.getByText('Confirm the total.', { exact: true })).toBeVisible()
  await expect(juniper.getByText('Confirm the currency.', { exact: true })).toBeVisible()
  const currency = juniper.getByLabel('Currency', { exact: true })
  await expect(currency).toHaveValue('')
  await expect(currency).toHaveAttribute('required', '')
  await expect(juniper.getByLabel('Cash receipt currency', { exact: true })).toHaveValue('')
  await juniper.getByText('View highlighted PDF', { exact: true }).click()
  const first = juniper.getByRole('figure', { name: 'Highlighted PDF page 1' })
  await highlighted(first, 'vendor', 'Juniper Coffee', true)
  await highlighted(first, 'total', 'CAD 24.00', true)
  await juniper.getByLabel('Page', { exact: true }).selectOption('2')
  await highlighted(juniper.getByRole('figure', { name: 'Highlighted PDF page 2' }), 'total', 'USD 27.50', true)
  await total.fill('27.50')
  await currency.fill('USD')
  await expect(juniper.getByText('No transaction with this total yet.', { exact: false })).toBeVisible()

  const { review, attached } = await view('receipts')
  assert.equal(attached.length, 0)
  const receipt = review.find(r => r.file_name === 'Juniper.pdf')
  const confirm = (command, fields) => owner.request.post(`${origin}/api/pantry/command/receipt.${command}`, {
    headers, data: { id: receipt.id, revision: receipt.revision, vendor: 'Juniper Coffee', date: '2026-10-23', ...fields },
  })
  for (const [command, fields, expected] of [
    ['attach', { targetKind: 'bill', targetId: 'unused' }, 'total'],
    ['attach', { targetKind: 'bill', targetId: 'unused', total: '27.50' }, 'currency'],
    ['cash-draft', { total: '27.50' }, 'currency'],
  ]) {
    const refused = await confirm(command, fields)
    assert.equal(refused.status(), 400)
    assert.match((await refused.json()).error, new RegExp(`Confirm the ${expected}`))
  }
  for (const [name, bytes] of [['Cedar.pdf', clear], ['Juniper.pdf', ambiguous]]) {
    const receipt = review.find(r => r.file_name === name)
    assert.equal(receipt.read_model, null)
    const original = await owner.request.get(`${origin}/api/pantry/documents/${receipt.document_id}`)
    assert.equal(original.status(), 200)
    assert.deepEqual(await original.body(), bytes)
  }
  const stranger = await browser.newContext()
  t.after(() => stranger.close())
  for (const path of ['receipts', `documents/${receipt.document_id}`]) {
    assert.equal((await stranger.request.get(`${origin}/api/pantry/${path}`)).status(), 401)
  }
  assert.deepEqual(await view('journal'), originalJournal)
  assert.deepEqual(errors, [])
})
