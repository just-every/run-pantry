import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { chromium } from '@playwright/test'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'

test("Northwind Freight invoice fields survive configuration, billing, search and customer delivery", t => runJourneys(t, [
  ['Northwind Freight settings reach a draft, invoice list, search, CSV and the customer page', northwindFreightSettingsReachADraftInvoiceList],
  ['Northwind Freight profile carries the load reference from draft to search, CSV and customer invoice', northwindFreightProfileCarriesTheLoadReferenceFrom],
]))

async function northwindFreightSettingsReachADraftInvoiceList(t) {
  const settings = JSON.parse(await readFile(new URL('../../examples/northwind-freight/settings.json', import.meta.url), 'utf8'))
  const app = await providerWorker({ bindings: {}, outbound: async request => { throw new Error(`Unexpected provider request: ${new URL(request.url).hostname}`) } })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const owner = await browser.newContext()
  assert.equal((await owner.request.post(`${app.origin}/auth/bootstrap`, { headers: { origin: app.origin }, data: { token: TOKEN, displayName: 'Northwind book owner' }, maxRedirects: 0 })).status(), 303)
  await owner.request.post(`${app.origin}/setup`, { headers: { origin: app.origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  const command = async (op, data) => {
    const response = await owner.request.post(`${app.origin}/api/pantry/command/${op}`, { headers: { origin: app.origin }, data })
    assert.equal(response.status(), 200, `${op} returned HTTP ${response.status()}`)
    return response.json()
  }
  const view = async path => {
    const response = await owner.request.get(`${app.origin}/api/pantry/${path}`)
    assert.equal(response.status(), 200)
    return response.json()
  }
  await command('entity.save', settings.entity)
  await command('chart.start', {})
  const income = (await view('state')).accounts.find(account => account.code === '4000').id
  const template = await command('invoice-template.save', settings.invoiceTemplate)
  const documents = await view('invoice-documents')
  await command('invoice-document-settings.save', {
    revision: documents.settings.revision, nextInvoice: Number(documents.nextNumber.slice(4)), defaultTemplateId: template.id,
  })

  const page = await owner.newPage()
  await page.goto(`${app.origin}/app/sales?tab=contacts`)
  await page.getByLabel('Name', { exact: true }).fill('Lakeview Packaging')
  await page.getByLabel('Email', { exact: true }).fill('billing@lakeview-packaging.example')
  assert.equal(await page.getByLabel('Payment terms (days)', { exact: true }).inputValue(), '')
  const [savedContact] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/command/contact.save') && response.status() === 200),
    page.getByRole('button', { name: 'Add', exact: true }).click(),
  ])
  const contact = await savedContact.json()
  assert.equal(contact.invoice_terms_override, 0)
  const negotiated = await command('contact.save', { kind: 'customer', name: 'Negotiated Shipper', termsDays: 30 })
  await page.waitForURL('**/app/sales/customer/*')
  await page.getByRole('button', { name: 'Edit contact details' }).click()
  assert.equal(await page.getByLabel('Payment terms (days)', { exact: true }).inputValue(), '')
  const [updatedContact] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/command/contact.save') && response.status() === 200),
    page.getByRole('button', { name: 'Save', exact: true }).click(),
  ])
  assert.equal((await updatedContact.json()).invoice_terms_override, 0)
  await page.getByRole('button', { name: 'Edit contact details' }).waitFor()

  const reference = 'NWF-261201-042'
  await page.goto(`${app.origin}/app/sales`)
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
  await page.getByLabel('Issue date', { exact: true }).fill('2026-12-01')
  await page.getByLabel('Customer', { exact: true }).selectOption(negotiated.id)
  assert.equal(await page.getByLabel('Due date', { exact: true }).inputValue(), '2026-12-31')
  await page.getByLabel('Customer', { exact: true }).selectOption(contact.id)
  assert.equal(await page.getByLabel('Due date', { exact: true }).inputValue(), '2026-12-16')
  await page.getByLabel('Load reference', { exact: true }).fill(reference)
  await page.getByLabel('Line 1 description', { exact: true }).fill('Dry-van haul, Columbus to Toledo')
  await page.getByLabel('Line 1 quantity', { exact: true }).fill('1')
  await page.getByLabel('Line 1 rate', { exact: true }).fill('950.00')
  await page.getByLabel('Line 1 income account', { exact: true }).selectOption(income)
  await page.getByLabel('Line 1 sales tax code', { exact: true }).selectOption('exempt')
  const [savedDraft] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/command/invoice.save-draft') && response.status() === 200),
    page.getByRole('button', { name: 'Save draft', exact: true }).click(),
  ])
  const draft = await savedDraft.json()
  await page.getByText(`Load reference: ${reference}`, { exact: true }).waitFor()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download invoice CSV' }).click()])
  const exported = await readFile(await download.path(), 'utf8')
  assert.ok(exported.includes('"custom:load_reference"') && exported.includes(`"${reference}"`))

  await page.goto(`${app.origin}/app/search`)
  await page.getByLabel('Amount, reference or words').fill(reference)
  await page.getByRole('button', { name: 'Search records' }).click()
  await page.getByRole('link', { name: draft.number, exact: true }).waitFor()

  await command('invoice.approve', { id: draft.id, revision: draft.revision })
  await command('invoice.issue', { id: draft.id })
  const sent = await command('invoice.send', { id: draft.id })
  assert.equal(sent.deliveries[0].status, 'suppressed')
  assert.ok(sent.deliveries[0].subject.includes(settings.entity.legalName))
  const customer = await browser.newPage()
  const response = await customer.goto(`${app.origin}/i/${sent.invoice.link_token}`)
  assert.equal(response.status(), 200)
  await customer.getByText(settings.invoiceTemplate.message, { exact: true }).waitFor()
  await customer.getByText(reference, { exact: true }).waitFor()
  assert.ok((await customer.title()).includes(settings.entity.legalName))
  assert.equal(await customer.locator('main').evaluate(main => getComputedStyle(main).borderTopColor), 'rgb(27, 98, 83)')
  const retained = await view(`invoice-documents/${draft.id}/preview`)
  assert.equal(retained.document.accentColor, settings.invoiceTemplate.accentColor.toLowerCase())
  assert.ok(retained.document.facts.some(([label, value]) => label === 'Terms' && value === 'Net 15 days'))
  const pdf = await customer.request.get(`${app.origin}/i/${sent.invoice.link_token}/invoice.pdf`)
  assert.equal(createHash('sha256').update(await pdf.body()).digest('hex'), retained.sha256)
}

test('INVOICE-001 owner edits branded templates and sequence, previews real invoices, selects customer defaults and shares retained PDFs at 1440 and 390', async t => {
  const evidence = process.env.PANTRY_EVIDENCE_DIR || '/tmp/pantry-invoice-proof'
  await mkdir(evidence, { recursive: true })
  const app = await providerWorker({ bindings: {}, outbound: async request => { throw new Error(`Unexpected provider request: ${new URL(request.url).hostname}`) } })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())
  const owner = await browser.newContext(); t.after(() => owner.close())
  assert.equal((await owner.request.post(`${app.origin}/auth/bootstrap`, { headers: { origin: app.origin }, data: { token: TOKEN, displayName: 'Olivia Owner' }, maxRedirects: 0 })).status(), 303)
  await owner.request.post(`${app.origin}/setup`, { headers: { origin: app.origin }, form: { confirm: 'yes' }, maxRedirects: 0 })
  const command = async (op, data) => { const r = await owner.request.post(`${app.origin}/api/pantry/command/${op}`, { headers: { origin: app.origin }, data }); assert.equal(r.status(), 200, `${op}: ${await r.text()}`); return r.json() }
  const view = async path => { const r = await owner.request.get(`${app.origin}/api/pantry/${path}`); assert.equal(r.status(), 200, await r.text()); return r.json() }
  await command('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await command('chart.start', {})
  const state = await view('state'), income = state.accounts.find(a => a.code === '4000').id
  const storageState = await owner.storageState()
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ storageState, viewport: { width, height: width === 390 ? 844 : 1100 } })
    const page = await context.newPage(), errors = []; page.on('pageerror', e => errors.push(String(e)))
    const customer = await command('contact.save', { kind: 'customer', name: `Cedar invoice ${width}`, email: `cedar-${width}@example.test` })
    const other = await command('contact.save', { kind: 'customer', name: `Willow invoice ${width}`, email: `willow-${width}@example.test` })
    const logo = async color => Buffer.from(await page.evaluate(color => { const canvas = document.createElement('canvas'); canvas.width = 100; canvas.height = 40; const c = canvas.getContext('2d'); c.fillStyle = color; c.fillRect(0, 0, 100, 40); c.fillStyle = 'white'; c.font = 'bold 18px sans-serif'; c.fillText('JUNIPER', 6, 26); return canvas.toDataURL('image/jpeg').split(',')[1] }, color), 'base64')
    const templates = async () => { await page.goto(`${app.origin}/app/sales?tab=templates`); await page.getByRole('heading', { name: 'Invoice documents', exact: true }).waitFor() }
    await templates()
    const logoA = await logo('#174838'), logoB = await logo('#b15837')
    await page.getByLabel('Saved invoice template', { exact: true }).selectOption('standard')
    await page.getByRole('button', { name: 'Edit invoice template', exact: true }).click()
    await page.getByLabel('Template name', { exact: true }).fill(`Services ${width}`)
    await page.getByLabel('Document layout', { exact: true }).selectOption('classic')
    await page.getByLabel('Accent color', { exact: true }).fill('#174838')
    await page.getByLabel('Default invoice terms (days)', { exact: true }).fill('45')
    await page.getByLabel('Logo · JPEG, up to 100 KB', { exact: true }).setInputFiles({ name: 'services.jpg', mimeType: 'image/jpeg', buffer: logoA })
    await page.getByLabel('Business address on invoices', { exact: true }).fill('18 Cedar Street\nNew York NY 10001')
    await page.getByLabel('Remit to', { exact: true }).fill('Juniper Remittance\nPO Box 231')
    await page.getByLabel('Payment instructions', { exact: true }).fill('Bank transfer: use your invoice number as the reference.')
    await page.getByLabel('Template message', { exact: true }).fill(`Services engagement ${width}`)
    await page.getByLabel('Invoice footer', { exact: true }).fill('Thank you for supporting our studio.')
    if (await page.getByLabel('Field 1 key', { exact: true }).count() === 0) await page.getByRole('button', { name: 'Add custom field', exact: true }).click()
    await page.getByLabel('Field 1 key', { exact: true }).fill('po_number')
    await page.getByLabel('Field 1 label', { exact: true }).fill('PO number')
    await page.getByLabel('Field 1 default value', { exact: true }).fill('')
    if (await page.getByLabel('Field 2 key', { exact: true }).count() === 0) await page.getByRole('button', { name: 'Add custom field', exact: true }).click()
    await page.getByLabel('Field 2 key', { exact: true }).fill('constructor')
    await page.getByLabel('Field 2 label', { exact: true }).fill('Constructor reference')
    await page.getByLabel('Field 2 default value', { exact: true }).fill('BUILDER-42')
    await page.screenshot({ path: `/tmp/sx-pantry-r15-invoice-template-edit-${width}.png`, fullPage: true })
    await Promise.all([page.waitForResponse(r => r.url().includes('/command/invoice-template.save') && r.status() === 200), page.getByRole('button', { name: 'Save invoice template', exact: true }).click()])
    await page.getByRole('button', { name: 'Save invoice template', exact: true }).waitFor({ state: 'hidden' })
    const firstNumber = width === 1440 ? 231 : 331
    await page.getByLabel('Next invoice sequence number', { exact: true }).fill(String(firstNumber))
    await page.getByLabel('Business default invoice template', { exact: true }).selectOption('standard')
    await page.getByRole('button', { name: 'Save invoice defaults', exact: true }).click()
    await page.getByText(`Next automatic number: INV-${String(firstNumber).padStart(4, '0')}. Set the first unused number from your previous system.`, { exact: true }).waitFor()
    const makeInvoice = async (who, field, value) => {
      await page.goto(`${app.origin}/app/sales`)
      await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
      await page.getByLabel('Customer', { exact: true }).selectOption(who.id)
      if (field === 'PO number') assert.equal(await page.getByLabel('Constructor reference', { exact: true }).inputValue(), 'BUILDER-42')
      await page.getByLabel(field, { exact: true }).fill(value)
      await page.getByLabel('Issue date', { exact: true }).fill('2026-09-01')
      assert.equal(await page.getByLabel('Due date', { exact: true }).inputValue(), '2026-10-16')
      await page.getByLabel('Line 1 description', { exact: true }).fill(`Design services ${width}`)
      await page.getByLabel('Line 1 quantity', { exact: true }).fill('2')
      await page.getByLabel('Line 1 rate', { exact: true }).fill('250.00')
      await page.getByLabel('Line 1 income account', { exact: true }).selectOption(income)
      await page.getByLabel('Line 1 sales tax code', { exact: true }).selectOption('exempt')
      await page.screenshot({ path: `/tmp/sx-pantry-r15-invoice-draft-${width}-${field === 'PO number' ? 'services' : 'projects'}.png`, fullPage: true })
      await page.getByRole('button', { name: 'Save draft', exact: true }).click()
      await page.getByRole('button', { name: 'Approve', exact: true }).waitFor()
      // Whoever approves reads the wording of the template, such as a business number, beside the button.
      if (field === 'PO number') await page.getByRole('region', { name: 'On the invoice' }).getByText('Thank you for supporting our studio.', { exact: true }).waitFor()
      const draft = (await view('sales')).invoices.filter(i => i.customer_id === who.id).sort((a, b) => b.number.localeCompare(a.number))[0]
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      await page.getByRole('heading', { name: 'Template preview on this invoice', exact: true }).waitFor()
      await page.screenshot({ path: `/tmp/sx-pantry-r15-invoice-saved-edit-${width}-${field === 'PO number' ? 'services' : 'projects'}.png`, fullPage: true })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      // Hold the real sales read after saving. The old revision must never
      // reappear as approvable while that read is still in flight.
      let releaseRead, readStarted, readFinished, holding = false
      const readGate = new Promise(resolve => { releaseRead = resolve })
      const reloading = new Promise(resolve => { readStarted = resolve })
      const readDone = new Promise(resolve => { readFinished = resolve })
      const holdRead = async route => { holding = true; readStarted(); try { await readGate; await route.continue() } finally { readFinished() } }
      await page.route('**/api/pantry/sales', holdRead)
      let revised
      try {
        const [saved] = await Promise.all([page.waitForResponse(r => r.url().includes('/command/invoice.save-draft')), page.getByRole('button', { name: 'Save draft', exact: true }).click()])
        assert.equal(saved.status(), 200)
        revised = await saved.json()
        assert.equal(revised.id, draft.id); assert.notEqual(revised.revision, draft.revision)
        await reloading
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        assert.equal(await page.getByRole('button', { name: 'Approve', exact: true }).count(), 0, 'the stale draft is not exposed for approval during reload')
        assert.equal(await page.getByRole('button', { name: 'Saving…', exact: true }).count(), 1, 'the saved editor stays visible until its new revision is loaded')
        assert.equal(await page.getByRole('button', { name: 'Saving…', exact: true }).isDisabled(), true)
        assert.equal(await page.getByRole('button', { name: 'Cancel', exact: true }).isDisabled(), true, 'pending save cannot expose the stale panel through cancellation')
        await page.screenshot({ path: `${evidence}/invoice-reload-wait-${width}.png`, fullPage: true })
      } finally {
        releaseRead()
        if (holding) await readDone
        await page.unroute('**/api/pantry/sales', holdRead)
      }
      await page.getByRole('button', { name: 'Approve', exact: true }).waitFor()
      const [approved] = await Promise.all([page.waitForResponse(r => r.url().includes('/command/invoice.approve')), page.getByRole('button', { name: 'Approve', exact: true }).click()])
      assert.equal(approved.status(), 200)
      assert.equal(approved.request().postDataJSON().revision, revised.revision, 'approval names the saved revision')
      await page.getByRole('button', { name: 'Issue', exact: true }).waitFor()
      await page.screenshot({ path: `${evidence}/invoice-approved-${width}.png`, fullPage: true })
      await page.getByRole('button', { name: 'Issue', exact: true }).click()
      await page.getByRole('button', { name: 'Send invoice', exact: true }).waitFor()
      return draft
    }
    const first = await makeInvoice(customer, 'PO number', `PO-${width}`)
    assert.equal(first.number, `INV-${String(firstNumber).padStart(4, '0')}`)
    await page.getByRole('button', { name: 'Send invoice', exact: true }).click()
    await page.getByText('Not sent: local run', { exact: true }).first().waitFor()
    const sent = (await view('sales')).invoices.find(i => i.id === first.id)
    const retained = await view(`invoice-documents/${first.id}/preview`)
    const anonymous = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1100 } }), hosted = await anonymous.newPage()
    await hosted.goto(`${app.origin}/i/${sent.link_token}`)
    await hosted.getByText(`PO-${width}`, { exact: true }).waitFor()
    assert.equal(await hosted.locator('iframe[title="Issued invoice PDF"]').count(), 1)
    const download = await anonymous.request.get(`${app.origin}/i/${sent.link_token}/invoice.pdf`), bytes = await download.body()
    await writeFile(`/tmp/sx-pantry-r15-invoice-services-${width}.pdf`, bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), retained.sha256)
    assert.deepEqual(bytes, Buffer.from(retained.pdfBase64, 'base64'))
    assert.equal(await hosted.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await hosted.screenshot({ path: `/tmp/sx-pantry-r15-invoice-hosted-${width}.png`, fullPage: true })
    await anonymous.close()
    await templates()
    await page.getByRole('button', { name: 'New invoice template', exact: true }).click()
    await page.getByLabel('Template name', { exact: true }).fill(`Projects ${width}`)
    await page.getByLabel('Document layout', { exact: true }).selectOption('banner')
    await page.getByLabel('Accent color', { exact: true }).fill('#b15837')
    await page.getByLabel('Default invoice terms (days)', { exact: true }).fill('45')
    await page.getByLabel('Logo · JPEG, up to 100 KB', { exact: true }).setInputFiles({ name: 'projects.jpg', mimeType: 'image/jpeg', buffer: logoB })
    await page.getByLabel('Template message', { exact: true }).fill('Milestones for your project.')
    await page.getByRole('button', { name: 'Add custom field', exact: true }).click()
    await page.getByLabel('Field 1 key', { exact: true }).fill('project')
    await page.getByLabel('Field 1 label', { exact: true }).fill('Project reference')
    await page.getByLabel('Field 1 default value', { exact: true }).fill(`PROJECT-${width}`)
    await Promise.all([page.waitForResponse(r => r.url().includes('/command/invoice-template.save') && r.status() === 200), page.getByRole('button', { name: 'Save invoice template', exact: true }).click()])
    await page.getByRole('button', { name: 'Save invoice template', exact: true }).waitFor({ state: 'hidden' })
    const project = (await view('invoice-documents')).templates.find(t => t.name === `Projects ${width}`)
    await page.getByLabel('Invoice for template preview', { exact: true }).selectOption(first.id)
    await page.getByRole('heading', { name: 'Template preview on this invoice', exact: true }).waitFor()
    await page.getByText(`PROJECT-${width}`, { exact: true }).waitFor()
    assert.equal(await page.getByText(`PO-${width}`, { exact: true }).count(), 0)
    await page.screenshot({ path: `/tmp/sx-pantry-r15-invoice-project-preview-${width}.png`, fullPage: true })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.getByLabel('Customer for template default', { exact: true }).selectOption(customer.id)
    await page.getByLabel('Customer default invoice template', { exact: true }).selectOption(project.id)
    await Promise.all([page.waitForResponse(r => r.url().includes('/command/customer.invoice-template') && r.status() === 200), page.getByRole('button', { name: 'Save customer invoice template', exact: true }).click()])
    // Public read proves the saved default before starting the next invoice.
    const savedCustomer = (await view('state')).contacts.find(c => c.id === customer.id)
    assert.equal(savedCustomer.invoice_template_id, project.id)
    const second = await makeInvoice(customer, 'Project reference', `PROJECT-${width}`)
    assert.equal(second.document_template_id, project.id)
    const secondDoc = await view(`invoice-documents/${second.id}/preview`)
    assert.equal(secondDoc.document.logo.base64, logoB.toString('base64'))
    assert.equal(secondDoc.document.layout, 'banner')
    await writeFile(`/tmp/sx-pantry-r15-invoice-projects-${width}.pdf`, Buffer.from(secondDoc.pdfBase64, 'base64'))
    const otherDraft = await command('invoice.save-draft', { customerId: other.id, issueDate: '2026-09-01', customFields: { po_number: 'OTHER-PO' }, lines: [{ description: 'Other service', quantity: '1', rate: '100.00', accountId: income, taxCode: 'exempt' }] })
    assert.equal(otherDraft.document_template_id, 'standard')
    assert.equal((await view(`invoice-documents/${first.id}/preview`)).sha256, retained.sha256)
    assert.deepEqual(errors, [], `no page errors at ${width}`)
    await context.close()
  }
})

test('ACCESS-003 owner sets limits, bookkeeper self-issues or waits, removed limits refuse, recurring prices and daily Activity at 1440 and 390', async t => {
  await (await import('./access003-journey.mjs')).access003Browser(t)
})

async function northwindFreightProfileCarriesTheLoadReferenceFrom(t) {
  const profile = JSON.parse(await readFile(new URL('../../examples/northwind-freight/profile.json', import.meta.url), 'utf8'))
  const app = await providerWorker({ bindings: {}, outbound: async () => { throw new Error('Unexpected provider request') } })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const headers = { origin: app.origin }
  const command = async (name, data) => {
    const response = await page.request.post(app.origin + '/api/pantry/command/' + name, { headers, data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const view = async path => {
    const response = await page.request.get(app.origin + '/api/pantry/' + path)
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  assert.equal((await page.request.post(app.origin + '/auth/bootstrap', { headers, data: { token: TOKEN, displayName: 'Freight Owner' }, maxRedirects: 0 })).status(), 303)
  await page.request.post(app.origin + '/setup', { headers, form: { confirm: 'yes' }, maxRedirects: 0 })
  await command('entity.save', profile.business)
  await command('chart.start', {})
  const template = await command('invoice-template.save', profile.invoiceTemplate)
  const { settings, nextNumber } = await view('invoice-documents')
  await command('invoice-document-settings.save', { revision: settings.revision, defaultTemplateId: template.id, nextInvoice: Number(nextNumber.slice(4)) })

  const customerName = 'Lake Erie Distribution'
  await page.goto(app.origin + '/app/sales?tab=contacts')
  const terms = page.getByLabel('Payment terms (days)', { exact: true })
  await terms.waitFor()
  assert.equal(await terms.inputValue(), '', 'a new customer inherits the template')
  await page.getByLabel('Name', { exact: true }).fill(customerName)
  await page.getByLabel('Email', { exact: true }).fill('ap@lake-erie-distribution.example')
  const [contactResponse] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/command/contact.save')),
    page.getByRole('button', { name: 'Add', exact: true }).click(),
  ])
  assert.equal(contactResponse.status(), 200)
  const customer = await contactResponse.json()
  assert.equal(customer.invoice_terms_override, 0)

  await page.goto(app.origin + '/app/sales')
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
  await page.getByLabel('Customer', { exact: true }).selectOption(customer.id)
  const load = 'NWF-260301-0042'
  await page.getByLabel('Load reference', { exact: true }).fill(load)
  await page.getByLabel('Issue date', { exact: true }).fill('2026-03-01')
  assert.equal(await page.getByLabel('Due date', { exact: true }).inputValue(), '2026-03-16')
  await page.getByLabel('Line 1 description').fill('Columbus, OH to Fort Wayne, IN linehaul')
  await page.getByLabel('Line 1 quantity').fill('1')
  await page.getByLabel('Line 1 rate').fill('1250.00')
  const income = (await view('state')).accounts.find(a => a.code === '4000')
  await page.getByLabel('Line 1 income account').selectOption(income.id)
  await page.getByLabel('Line 1 sales tax code').selectOption('exempt')
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await page.getByRole('row').filter({ hasText: customerName }).getByText('Load reference: ' + load, { exact: true }).waitFor()
  const csvUrl = await page.getByRole('link', { name: 'Download invoice CSV', exact: true }).getAttribute('href')
  const csv = await page.request.get(app.origin + csvUrl)
  assert.equal(csv.status(), 200)
  assert.match(await csv.text(), /"custom:load_reference"\r\n[^\r\n]*"NWF-260301-0042"\r\n/)

  await page.goto(app.origin + '/app/search')
  await page.getByLabel('Amount, reference or words').fill(load.toLowerCase())
  await page.getByRole('button', { name: 'Search records' }).click()
  await page.getByRole('row').filter({ hasText: customerName }).getByRole('link', { name: nextNumber }).waitFor()

  const draft = (await view('sales')).invoices.find(i => i.customer_id === customer.id)
  await command('invoice.approve', { id: draft.id, revision: draft.revision })
  await command('invoice.issue', { id: draft.id })
  await page.goto(app.origin + '/app/sales?invoice=' + draft.id)
  await page.getByRole('button', { name: 'Send invoice', exact: true }).click()
  const link = page.getByRole('link', { name: "Open the customer's view" })
  const external = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await external.goto(app.origin + await link.getAttribute('href'))
  await external.getByText(profile.business.legalName, { exact: true }).waitFor()
  await external.getByText(profile.invoiceTemplate.message, { exact: true }).waitFor()
  await external.getByText(load, { exact: true }).waitFor()
  assert.equal(await external.locator('main').evaluate(el => getComputedStyle(el).borderTopColor), 'rgb(17, 100, 94)')
  const pdf = await external.request.get(app.origin + await external.getByRole('link', { name: 'Download the invoice (PDF)' }).getAttribute('href'))
  assert.equal(pdf.status(), 200)
  assert.ok((await pdf.body()).includes(Buffer.from(load)), 'the retained PDF includes the reference')
}
