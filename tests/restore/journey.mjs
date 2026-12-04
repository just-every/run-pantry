// Backup and restore exactly as /docs/backup tells a person to, through `rer` on fresh
// clones of the committed checkout: export, restore into a fresh install (import before
// setup), start over in the same folder, and a restore refused because books are there.
// Set PANTRY_RER_HOME to run the rer processes under another HOME.
import '../browser-home.mjs'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from '@playwright/test'
import { fileRecords } from '@runeditrun/rer/modules/portability/files'
import { books } from '../app/books.mjs'
import {dimensionsForRestore,assertDimensionsRestored} from './dimensions.mjs'
import { estimatesForRestore, assertEstimatesRestored } from './estimates.mjs'
import { captureForRestore, assertCaptureRestored } from './capture.mjs'
import { archivesForRestore, assertArchivesRestored } from './archives.mjs'

const source = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const entry = join(source, 'node_modules/@runeditrun/rer/global/rer.mjs')
const env = { ...process.env, ...(process.env.PANTRY_RER_HOME ? { HOME: process.env.PANTRY_RER_HOME } : {}), WRANGLER_SEND_METRICS: 'false' }
const roots = [], running = new Set()

async function fresh() {
  const root = await mkdtemp(join(tmpdir(), 'pantry-restore-'))
  roots.push(root)
  await promisify(execFile)('git', ['clone', '--no-hardlinks', '--quiet', source, root])
  return root
}

async function freePort() {
  const s = createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const { port } = s.address()
  await new Promise(r => s.close(r))
  return port
}

/** One rer command; returns its exit code and output. */
async function rer(root, args) {
  const started = performance.now()
  const child = spawn(process.execPath, [entry, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { log += c })
  const code = await new Promise((ok, fail) => { child.once('error', fail); child.once('close', ok) })
  console.log(`Restore command ${args[0]}: ${((performance.now() - started) / 1000).toFixed(2)}s (exit ${code})`)
  return { code, log }
}
const ok = async (root, args) => { const r = await rer(root, args); assert.equal(r.code, 0, `rer ${args[0]}:\n${r.log.slice(-4000)}`); return r.log }

/** `rer dev` in the foreground until it prints its sign-in link. */
async function dev(root, port) {
  const started = performance.now()
  const child = spawn(process.execPath, [entry, 'dev', '--port', String(port), '--foreground'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', c => { output += c })
  const deadline = Date.now() + 10 * 60 * 1000
  const openLine = /^RER_OPEN (https?:\/\/\S+)\r?\n/m
  while (!openLine.test(output) && Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`dev exited: ${output.slice(-4000)}`)
    await new Promise(r => setTimeout(r, 250))
  }
  const link = output.match(openLine)?.[1]
  assert.ok(link, 'dev printed its sign-in link')
  console.log(`Restore dev ready: ${((performance.now() - started) / 1000).toFixed(2)}s`)
  const server = { origin: new URL(link).origin, link, async stop() {
    running.delete(server)
    if (child.exitCode !== null) return
    const exited = new Promise(r => child.once('exit', r))
    process.kill(child.pid, 'SIGTERM')
    await exited
  } }
  running.add(server)
  return server
}

/** Open the sign-in link, finish first-run setup if it is asked for, and return the signed-in context. */
async function signIn(browser, server) {
  const context = await browser.newContext()
  const page = await context.newPage()
  // The link's page keeps this checkout's dev key as a cookie, then opens the app.
  await page.goto(server.link)
  await page.waitForURL(u => new URL(u).pathname !== '/__dev/key')
  await page.goto(`${server.origin}/app`)
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup' }).click()
    await page.waitForURL(u => new URL(u).pathname !== '/setup')
  }
  await page.close()
  return context
}

/** The books as a person sees them, and one document's bytes. */
async function snapshot(context, origin, docName) {
  const get = async path => (await context.request.get(`${origin}/api/pantry/${path}`)).json()
  const state = await get('state'), sales = await get('sales'), documents = (await get('documents')).documents
  const reports = (await get('custom-reports')).reports, packages = (await get('management-packages')).packages
  const definitions = rows => rows.map(({ id, name, definition, shared_roles, created_by }) => ({ id, name, definition, shared_roles, created_by })).sort((a, b) => a.id.localeCompare(b.id))
  const doc = documents.find(d => d.name === docName)
  const payroll = (await get('close/2026-09')).payrollTieOut
  assert.ok(payroll.evidence?.documentId, 'quarter has a retained payroll source')
  const payrollSource = await context.request.get(`${origin}/api/pantry/documents/${payroll.evidence.documentId}`)
  assert.equal(payrollSource.status(), 200)
  return {
    view: {
      business: state.settings.entity.legal_name, accounts: state.accounts.map(a => [a.code, a.name, a.subtype]),
      contacts: state.contacts.map(c => [c.name, c.terms_days, c.invoice_terms_override, c.invoice_template_id]).sort(),
      invoices: sales.invoices.map(i => [i.number, i.total_cents, i.open_cents, i.due_date]),
      invoiceFields: sales.invoices.map(i => [i.number, i.document_template_id, i.document_template_revision, JSON.parse(i.document_template), JSON.parse(i.document_values)]),
      bills: sales.bills.map(b => [b.reference, b.open_cents, b.lifecycle, b.scheduled_date, b.scheduled_note]),
      invoiceRegister: await (await context.request.get(`${origin}/api/pantry/sales/invoices.csv`)).text(),
      customerInvoiceDefaults: state.contacts.filter(c => c.kind === 'customer').map(c => [c.id, c.invoice_template_id, c.invoice_terms_override, c.terms_days]),
      invoiceTemplates: await get('invoice-documents'),
      invoiceDocuments: await Promise.all(sales.invoices.filter(i => i.status === 'issued').map(i => get(`invoice-documents/${i.id}/preview`))),
      recurringBills: sales.recurringBills,
      assets: await get('assets'),
      trialBalance: (await get('reports/trial-balance?to=2026-09-30')).rows.map(r => [r.code, r.net]),
      pl: (await get('reports/profit-and-loss?from=2026-09-01&to=2026-09-30&basis=cash')).netIncome,
      lines: (await get('bank/lines')).lines.map(l => [l.posted_date, l.description, l.amount_cents]).sort(),
      documents: documents.map(d => [d.name, d.sha256]).sort(),
      payroll, payrollSource: await payrollSource.body(),
      captureProvenance: (await get('receipts')).review.filter(r=>r.capture).map(r=>({id:r.id,documentId:r.document_id,capture:r.capture})).sort((a,b)=>a.id.localeCompare(b.id)),
      customReports: definitions(reports), managementPackages: definitions(packages),
      customReportValues: await Promise.all(reports.map(async r => (await get(`custom-reports/${r.id}/render`)).report)),
      bankQuestionSchedule: (await get('questions')).agent.settings,
      audit: (await get('activity')).audit.map(({ approval, ...row }) => row).sort((a, b) => a.id.localeCompare(b.id)),
      approvals: (await get('activity')).approvals.sort((a, b) => a.id.localeCompare(b.id)),
    },
    bytes: doc ? Buffer.from(await (await context.request.get(`${origin}/api/pantry/documents/${doc.id}`)).body()) : null,
  }
}

// Each partition owns fresh clones and repeats the source backup; no data or
// runtime is shared between jobs. All original restore assertions remain.
async function archivedBooks(t) {
  t.after(async () => { for (const server of [...running]) await server.stop(); for (const root of roots) await rm(root, { recursive: true, force: true }) })
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] }); t.after(() => browser.close())

  // The first install, with books and a document.
  const first = await fresh(), port = await freePort()
  await ok(first, ['setup', '--owner-email', 'owner@dev.localhost', '--port', String(port), '--non-interactive'])
  let server = await dev(first, port), context = await signIn(browser, server)
  await books(context.request, server.origin)
  const pdf = Buffer.from('%PDF-1.4 Acme invoice A-778 for $1,500.00\n')
  const bill = (await (await context.request.get(`${server.origin}/api/pantry/sales`)).json()).bills.find(b => b.reference === 'A-778')
  assert.equal((await context.request.post(`${server.origin}/api/pantry/command/document.upload`, { headers: { origin: server.origin }, data: { name: 'acme-a-778.pdf', mediaType: 'application/pdf', base64: pdf.toString('base64'), linkedKind: 'bill', linkedId: bill.id } })).status(), 200)
  const command = async (op, data) => { const r = await context.request.post(`${server.origin}/api/pantry/command/${op}`, { headers: { origin: server.origin }, data }); assert.equal(r.status(), 200, await r.text()); return r.json() }
  await command('account.save', { code: '6666', name: 'Payroll wages', type: 'expense' })
  await command('account.save', { code: '6667', name: 'Payroll taxes', type: 'expense' })
  const payrollCsv = '\uFEFF' + [
    'kind,state,account_codes,amount',
    '941-wages,,6666,425.50',
    '941-taxes,,6667,0.00',
    'suta-wages,NY,6666,425.50',
    'suta-taxes,NY,6667,0.00',
  ].join('\r\n')
  await command('payroll.evidence-upload', { period: '2026-09', fileName: 'payroll-2026-q3.csv', content: payrollCsv })
  // The fixture books are dated September 2026. The daily checks run on the real clock, so as those dates age past a
  // check's default limit a restored install flags them and its books no longer equal the saved ones: widen the limits.
  const checks = (await (await context.request.get(`${server.origin}/api/pantry/continuous-checks`)).json()).settings
  await command('continuous-check.settings', { revision: checks.revision, unreconciledDays: 365, staleQueueDays: 365, suspenseDays: 365 })
  const saved = await command('custom-report.save', { sharedRoles: ['accountant'], definition: { name: 'Restored management margin', source: 'profit-and-loss', from: '2026-09-01', to: '2026-09-30', basis: 'accrual', columns: ['name', 'amount'], layout: [
    { id: 'revenue', kind: 'section', label: 'Revenue', accountTypes: ['income'] }, { id: 'cost', kind: 'section', label: 'Costs', accountTypes: ['expense'] },
    { id: 'gross', kind: 'formula', label: 'Gross profit', expression: 'row("revenue") - row("cost")', unit: 'money' },
  ], notes: ['Definitions travel with the books.'] } })
  await command('management-package.save', { name: 'Restored management package', cover: 'Restored cover', commentary: ['Preserve the accountant review.'], reportIds: [saved.id], sharedRoles: ['accountant'] })
  // Retained documents, customer defaults and recurring drafts must travel with the books.
  const invoiceState = await (await context.request.get(`${server.origin}/api/pantry/state`)).json()
  const card = await command('bank-account.save', { name: 'Restored card', institution: 'Test bank', numberLast4: '0427',
    accountId: invoiceState.accounts.find(a => a.code === '2100').id, openingDate: '2026-08-31', openingBalance: '0' })
  const { cards } = await command('receipt.cardholder-save', { cardId: card.id, email: 'cardholder@example.test', consent: true })
  const originalCard = cards.find(row => row.id === card.id)
  const income = invoiceState.accounts.find(a => a.code === '4000').id, rent = invoiceState.accounts.find(a => a.code === '6100').id
  let customer = invoiceState.contacts.find(c => c.kind === 'customer')
  const vendor = invoiceState.contacts.find(c => c.kind === 'vendor')
  const w9Request=await command('w9.request',{contactId:vendor.id,contactRevision:vendor.revision,consent:true})
  const branded = await command('invoice-template.save', { name: 'Archived services', layout: 'banner', accentColor: '#174838', textColor: '#202234', termsDays: 45, address: '18 Cedar Street', remitTo: 'Juniper Remittance', paymentInstructions: 'Use invoice reference', footer: 'Thank you', message: 'Archived engagement', fields: [{ key: 'po', label: 'PO number', defaultValue: 'PO-RESTORE' }] })
  const settings = (await (await context.request.get(`${server.origin}/api/pantry/invoice-documents`)).json()).settings
  await command('invoice-document-settings.save', { revision: settings.revision, nextInvoice: 231, defaultTemplateId: branded.id })
  customer = await command('contact.save', { id: customer.id, revision: customer.revision, kind: 'customer', termsDays: '' })
  assert.equal(customer.invoice_terms_override, 0)
  await command('customer.invoice-template', { customerId: customer.id, revision: customer.revision, templateId: branded.id })
  const brandedDraft = await command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-09-20', customFields: { po: 'PO-RESTORE' }, lines: [{ description: 'Retained engagement', quantity: '1', rate: '100.00', accountId: income, taxCode: 'exempt' }] })
  assert.equal(brandedDraft.due_date, '2026-11-04')
  await command('invoice.approve', { id: brandedDraft.id, revision: brandedDraft.revision }); await command('invoice.issue', { id: brandedDraft.id })
  const archiveOriginals=await archivesForRestore(context,server.origin,brandedDraft.id)
  await command('bill.schedule', { id: bill.id, revision: bill.revision, date: '2026-09-24', note: 'Bank transfer outside Pantry' })
  await command('recurring-bill.save', { name: 'Archived rent', vendorId: vendor.id, startDate: '2026-06-30', endDate: '2026-08-30', every: 1, unit: 'month', termsDays: 15, lines: [{ description: 'Monthly rent', amount: '1200.00', accountId: rent }] })
  await command('recurring-bill.generate', { through: '2026-09-30' })
  const siblingInstallations = process.env.PANTRY_PROVE_SIBLINGS === '1' ? await (await import('../siblings/harness.mjs')).realSiblings(t) : undefined
  const estimates = await estimatesForRestore(context, server.origin, siblingInstallations)
  const assetContra=await command('account.save',{code:'1590',name:'Restored accumulated depreciation',type:'asset',subtype:'other'}),assetExpense=await command('account.save',{code:'6900',name:'Restored book depreciation',type:'expense',subtype:'other'})
  const assetSettings=await(await context.request.get(`${server.origin}/api/pantry/assets`)).json()
  await command('asset.settings',{revision:assetSettings.settings.revision,threshold:'2500',taxYear:2026,safeHarbor:'Not elected'})
  const assetBill=await command('bill.save',{vendorId:vendor.id,reference:'synthetic-pantry-9401',billDate:'2026-09-01',post:true,evidenceWaived:'Accountant-reviewed asset source',lines:[{description:'Restored vehicle',accountId:rent,amount:'7200.00'}]})
  const sourceAsset=(await(await context.request.get(`${server.origin}/api/pantry/assets`)).json()).proposals.find(p=>p.bill_id===assetBill.id)
  const asset=await command('asset.capitalize',{name:'Restored vehicle',billLineId:sourceAsset.id,billRevision:sourceAsset.bill_revision,cost:'7200',placedDate:'2026-09-01',months:12,method:'straight-line',residual:'0',assetAccountId:invoiceState.accounts.find(a=>a.code==='1500').id,accumulatedAccountId:assetContra.id,expenseAccountId:assetExpense.id,confirm:true})
  await command('asset.prepare-depreciation',{id:asset.id,revision:asset.revision})
  await command('asset.tax-election',{id:asset.id,year:2026,section179:'7200',bonus:'0',method:'none',schedule:[],note:'Retained accountant-selected election; no tax posting'})
  const captured = await captureForRestore(context, server.origin)
  // Configure real installation-local credentials through the same public
  // settings doors. No model call is made. A held Stripe key, when injected
  // for the local acceptance run, is authenticated by Stripe itself.
  const modelKey='synthetic-pantry-9001', rotatedModelKey='synthetic-pantry-9002'
  await command('reader.save',{provider:'anthropic',key:modelKey})
  await command('reader.save',{provider:'anthropic',key:rotatedModelKey})
  const archivedAgent=await command('agent.create',{name:'Archive-local agent'})
  const archivedIntegration=await command('integration.create',{name:'Archive-local API',scopes:['invoices:read']})
  if(process.env.PANTRY_STRIPE_KEY)await command('stripe.connect',{secretKey:process.env.PANTRY_STRIPE_KEY})
  const lead = await command('contact.save', { kind: 'customer', name: 'Synthetic Pantry Lead', email: 'synthetic-pantry-lead@example.test', internalNotes: 'Synthetic lead private note' })
  const latestCustomer = (await (await context.request.get(`${server.origin}/api/pantry/state`)).json()).contacts.find(c => c.id === customer.id)
  await command('contact.save', { id: customer.id, revision: latestCustomer.revision, kind: 'customer', email: 'synthetic-pantry-customer@example.test', phone: 'synthetic-pantry-phone', billingAddress: 'Synthetic Pantry Address', internalNotes: 'Synthetic Pantry private note', contacts: [{ name: 'Synthetic Pantry Billing', email: 'synthetic-pantry-billing@example.test', roles: ['billing'] }] })
  const collections = await command('collections.prepare', {})
  const collection = collections.cases.find(c => c.invoice_id === brandedDraft.id)
  const dates = [7, 14, 21].map(days => new Date(Date.parse(collections.today) + days * 86400000).toISOString().slice(0, 10))
  const installment = await command('collections.installments.preview', { id: brandedDraft.id, revision: collection.revision, dates })
  await command('collections.installments.approve', { id: brandedDraft.id, revision: installment.revision })
  // Erasure refuses unresolved balances. Settle through the same payment door
  // a person uses before capturing the pre-erasure backup and book totals.
  const salesBeforeBackup = await (await context.request.get(`${server.origin}/api/pantry/sales`)).json()
  for (const invoice of salesBeforeBackup.invoices.filter(i => i.customer_id === customer.id && i.kind === 'invoice' && i.open_cents > 0)) {
    const amount = (invoice.open_cents / 100).toFixed(2)
    await command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-09-30', amount, bankAccountId: invoiceState.bankAccounts[0].id, allocations: [{ targetId: invoice.id, amount }] })
  }
  const paidCollections = await (await context.request.get(`${server.origin}/api/pantry/collections`)).json()
  const savedProposal = paidCollections.cases.find(c => c.invoice_id === brandedDraft.id).installmentPlan.proposal
  assert.equal(savedProposal.needsReview, true, 'the paid invoice retains its approved installment history')
  const webhook=await command('webhook.create',{destination:'https://receiver.example.test/pantry',events:['created']})
  await command('contact.save',{kind:'customer',name:'Synthetic Pantry webhook enquiry',email:'synthetic-pantry-webhook@example.test'})
  const dimensionEvidence=await dimensionsForRestore(context,server.origin)
  await command('tax-reminders.preference',{enabled:true})
  const reminderVendor=await command('contact.save',{kind:'vendor',name:'Synthetic reminder vendor',email:'synthetic-pantry-restore@example.test'})
  const reminderBatch=await command('tax-reminders.prepare',{kind:'w9-request',contactIds:[reminderVendor.id]})
  await command('tax-reminders.vendor-stop',{contactId:reminderVendor.id})
  const mailBefore = await (await context.request.get(`${server.origin}/api/pantry/autopay/${customer.id}`)).json()
  const mailStop = await command('autopay.policy', { customerId: customer.id, mailControl: { recipient: mailBefore.noticeRecipients[0].recipient, revision: null, timeZone: 'UTC', suppression: 'complained', reason: 'synthetic-pantry-909 observed complaint' } })
  const { agent } = await (await context.request.get(`${server.origin}/api/pantry/questions`)).json()
  await command('books-agent.save', { ...agent.settings, emailOn: true, followUpOn: true, followUpDays: 2, escalateDays: 6 })
  const before = await snapshot(context, server.origin, 'acme-a-778.pdf')
  assert.deepEqual(before.bytes, pdf)
  assert.deepEqual(before.view.payrollSource, Buffer.from(payrollCsv))
  assert.equal(before.view.payroll.totals[0].differenceCents, -42550)
  await context.close(); await server.stop()
  // The hosted backup uses Cloudflare's SQL snapshot, then the same archive
  // policy as local export. Exercise its public command, not a fabricated file.
  const sql = join(first, 'exports/hosted.sql')
  await mkdir(join(first, 'exports'), {recursive:true})
  await promisify(execFile)(join(first, 'node_modules/.bin/wrangler'), ['d1','execute','foundation','--local','--command',"INSERT OR IGNORE INTO rer_portability_state(id,source_identity) VALUES(1,'"+(await import('node:crypto')).randomUUID()+"')"], {cwd:first,env,maxBuffer:16*1024*1024})
  await promisify(execFile)(join(first, 'node_modules/.bin/wrangler'), ['d1','export','foundation','--local','--output',sql], {cwd:first,env,maxBuffer:16*1024*1024})
  const converted = await promisify(execFile)(process.execPath, [join(first,'scripts/hosted-archive.mjs'),'--input-sql',sql,'--output',join(first,'exports/pantry-books.rer'),'--local-documents',first], {cwd:first,env,maxBuffer:16*1024*1024})
  const exported=converted.stdout
  assert.equal(JSON.parse(exported).format,'pantry-hosted-backup/1')
  assert.equal((await stat(join(first,'exports/pantry-books.rer'))).mode & 0o777,0o600)
  const duplicate = await promisify(execFile)(process.execPath, [join(first,'scripts/hosted-archive.mjs'),'--input-sql',sql,'--output',join(first,'exports/pantry-books.rer'),'--local-documents',first], {cwd:first,env}).then(()=>null,e=>e)
  assert.equal(duplicate?.code,2,'a scheduled backup cannot overwrite an existing archive')
  assert.match(duplicate.stderr,/output_exists/)
  const unsafe=join(first,'exports/unsupported.sql'),unpublished=join(first,'exports/unsupported.rer')
  await writeFile(unsafe,"ATTACH DATABASE 'synthetic-pantry-1' AS other;")
  const unsafeResult=await promisify(execFile)(process.execPath,[join(first,'scripts/hosted-archive.mjs'),'--input-sql',unsafe,'--output',unpublished,'--local-documents',first],{cwd:first,env}).then(()=>null,e=>e)
  assert.equal(unsafeResult?.code,2,'the dump reader refuses a general SQLite shell operation')
  await assert.rejects(stat(unpublished),{code:'ENOENT'},'a refused SQL dump publishes no archive')

  const credentials=[modelKey,rotatedModelKey,archivedAgent.token,archivedIntegration.token,process.env.PANTRY_STRIPE_KEY].filter(Boolean)
  for(const credential of credentials)assert.ok(!exported.includes(credential),'export diagnostics exclude credentials')
  const archivedSubscriptions=[], archivedCards=[]
  let archivedBooksAgent
  let manifest
  for await(const record of fileRecords(join(first,'exports/pantry-books.rer')))if(record.kind==='part')for(const item of record.items)if(item.kind==='row') {
    assert.ok(!['pt_webhook_secrets','pt_webhook_events','pt_webhook_deliveries','pt_webhook_attempts','pt_reader','pt_stripe','pt_gusto','pt_gusto_states','pt_xero_connection','pt_receipt_inbox'].includes(item.table),'credential-only rows and pending deliveries are absent from the archive')
    assert.ok(!JSON.stringify(item.row).includes(webhook.secret),'plaintext signing secret is absent')
    for(const credential of credentials)assert.ok(!JSON.stringify(item.row).includes(credential),'every archived row excludes credentials')
    if(item.table==='pt_feed_items')assert.deepEqual([item.row.access_token,item.row.status],['','disconnected'])
    if(item.table==='pt_agents')assert.equal(item.row.active,0)
    if(item.table==='pt_tax_reminder_preferences')assert.equal(item.row.enabled,0,'restored reminders require new owner consent')
    if(item.table==='pt_receipt_cardholders')archivedCards.push(item.row)
    if(item.table==='pt_tax_reminder_batches')assert.notEqual(item.row.status,'draft','restored batches cannot retain pending approval')
    if(item.table==='pt_w9_requests')assert.equal(item.row.token_hash,null,'restored W-9 requests cannot reuse private links')
    if(item.table==='pt_estimates'||item.table==='pt_invoices')assert.equal(item.row.link_token,null,'customer document links stay in the source installation')
    if(item.table==='pt_integrations')assert.equal(item.row.revoked_at,'restored')
    if(item.table==='pt_webhook_subscriptions')archivedSubscriptions.push(item.row)
    if(item.table==='pt_books_agent')archivedBooksAgent=item.row
  }
  assert.deepEqual([archivedBooksAgent.follow_up_on, archivedBooksAgent.follow_up_days, archivedBooksAgent.escalate_days], [1, 2, 6])
  assert.equal(archivedBooksAgent.follow_up_mail_owner_id, null, 'backup preserves the question schedule and clears authority to email reminders')
  for await(const record of fileRecords(join(first,'exports/pantry-books.rer')))if(record.kind==='manifest')manifest=record
  for(const name of ['pt_reader','pt_stripe','pt_gusto','pt_xero_connection','pt_receipt_inbox'])assert.ok(manifest.excludedTables.includes(name),'the actual CLI archive excludes provider credential tables')
  assert.equal(archivedSubscriptions.find(row=>row.id===webhook.id).enabled,0)
  assert.deepEqual(archivedCards, [{ bank_account_id: card.id, email: originalCard.email, consented_by: originalCard.consented_by,
    consented_at: originalCard.consented_at, revision: originalCard.revision, active: 0 }])


  return { browser, first, port, before, pdf, w9Request, reminderBatch, reminderVendor, customer, mailStop, captured, archiveOriginals, estimates, dimensionEvidence, archivedIntegration, archivedAgent, webhook, lead, originalCard, savedProposal }
}

async function startOver(fixture) {
  const { first, port, browser, before, pdf, dimensionEvidence } = fixture
  let server, context
  // Start over in the source folder, exactly as the docs list it.
  await ok(first, ['reset', '--yes'])
  await ok(first, ['import', '--input', 'exports/pantry-books.rer', '--yes'])
  await ok(first, ['setup', '--owner-email', 'owner@dev.localhost', '--port', String(port), '--non-interactive'])
  server = await dev(first, port); context = await signIn(browser, server)
  const again = await snapshot(context, server.origin, 'acme-a-778.pdf')
  assert.deepEqual(again.view, before.view, 'starting over brings the same books back')
  assert.deepEqual(again.bytes, pdf)
  await assertDimensionsRestored(context,server.origin,dimensionEvidence)

  return {server, context}
}

export async function roundTripRestore(t) {
  await (await import('../api/hosted-restore-flow.mjs')).hostedRestoreFlow(t)
  const fixture = await archivedBooks(t)
  const { browser, first, port, before, pdf, w9Request, reminderBatch, reminderVendor, customer, mailStop, captured, archiveOriginals, estimates, dimensionEvidence, archivedIntegration, archivedAgent, webhook, lead, originalCard, savedProposal } = fixture
  let server, context
  // Restore into a fresh install, as the docs say: import first, then set up the owner.
  const second = await fresh(), port2 = await freePort()
  await mkdir(join(second, 'exports'), { recursive: true })
  await copyFile(join(first, 'exports/pantry-books.rer'), join(second, 'exports/pantry-books.rer'))
  const unverified = await ok(second, ['import', '--input', 'exports/pantry-books.rer', '--yes'])
  assert.match(unverified, /ask the source owner/i)
  assert.match(unverified, /erasure history unverified/i)
  await ok(second, ['setup', '--owner-email', 'you@dev.localhost', '--port', String(port2), '--non-interactive'])
  server = await dev(second, port2); context = await signIn(browser, server)
  const restoredCards = (await (await context.request.get(`${server.origin}/api/pantry/questions`)).json()).agent.cards
  assert.deepEqual(restoredCards.find(row => row.id === originalCard.id), { ...originalCard, active: 0 },
    'restoring keeps the cardholder and consent record without resuming mail')
  assert.equal((await context.request.get(server.origin+new URL(w9Request.url).pathname)).status(),404,'the restored public W-9 request is closed')
  const restoredReminders=await (await context.request.get(`${server.origin}/api/pantry/tax-reminders`)).json()
  assert.equal(restoredReminders.enabled,false)
  assert.equal(restoredReminders.batches.find(b=>b.id===reminderBatch.id).status,'cancelled')
  assert.equal(!!restoredReminders.vendors.find(v=>v.id===reminderVendor.id).optedOut,true)
  const restoredMail = await (await context.request.get(`${server.origin}/api/pantry/autopay/${customer.id}`)).json()
  assert.deepEqual(restoredMail.noticeRecipients, mailStop.noticeRecipients, 'recipient hours and complaint stops survive restore')
  assert.equal(restoredMail.policy, null, 'restoring a negative mail preference grants no charge authority')
  const restoredCollections = await (await context.request.get(`${server.origin}/api/pantry/collections`)).json()
  const restoredProposal = restoredCollections.cases.map(c => c.installmentPlan.proposal).find(p => p?.revision === savedProposal.revision)
  assert.deepEqual(restoredProposal, savedProposal, 'the full installment schedule and approval history survive restore')

  const restored = await snapshot(context, server.origin, 'acme-a-778.pdf')
  assert.deepEqual(restored.view, before.view, 'the fresh install holds the same books')
  assert.deepEqual(restored.bytes, pdf, 'the document comes back byte for byte')
  await assertCaptureRestored(context, server.origin, captured)
  await assertArchivesRestored(context,server.origin,archiveOriginals)
  await assertEstimatesRestored(context, server.origin, estimates)
  await assertDimensionsRestored(context,server.origin,dimensionEvidence)
  const dataFlows=await (await context.request.get(`${server.origin}/api/pantry/data-flows`)).json()
  assert.ok(dataFlows.services.filter(s=>s.id!=='mail').every(s=>!s.connected),'restored books have no live provider connection')
  assert.equal((await context.request.get(`${server.origin}/api/pantry/integration/v1/invoices`,{headers:{authorization:`Bearer ${archivedIntegration.token}`}})).status(),401)
  assert.equal((await context.request.get(`${server.origin}/api/pantry/agent/context`,{headers:{authorization:`Bearer ${archivedAgent.token}`}})).status(),401)
  const restoredWebhooks=await (await context.request.get(`${server.origin}/api/pantry/webhooks`)).json()
  const restoredSubscription=restoredWebhooks.subscriptions.find(row=>row.id===webhook.id)
  assert.equal(restoredSubscription.enabled,false);assert.deepEqual(restoredWebhooks.history,[])
  const enable=await context.request.post(`${server.origin}/api/pantry/command/webhook.set-enabled`,{headers:{origin:server.origin},data:{id:restoredSubscription.id,revision:restoredSubscription.revision,enabled:true}})
  assert.equal(enable.status(),200)
  const freshSecret=(await enable.json()).secret
  assert.ok(typeof freshSecret==='string'&&freshSecret!==webhook.secret,'restoring requires a fresh signing secret')
  assert.ok(!JSON.stringify(await (await context.request.get(`${server.origin}/api/pantry/webhooks`)).json()).includes(freshSecret))

  await context.close(); await server.stop()

  // A restore into a folder that holds books changes nothing and says what to do instead.
  const refused = await rer(second, ['import', '--input', 'exports/pantry-books.rer', '--yes'])
  assert.equal(refused.code, 4)
  assert.match(refused.log, /target_not_empty\): this folder already holds Pantry books/)
  assert.match(refused.log, /rer reset --yes; rer import --input/)

  ;({server, context} = await startOver(fixture))
  await context.close(); await server.stop()
}

export async function erasureRestore(t) {
  const fixture = await archivedBooks(t)
  const { first, before, pdf, customer, lead, browser } = fixture
  let {server, context} = await startOver(fixture)
  const command = async (op, data) => { const r = await context.request.post(`${server.origin}/api/pantry/command/${op}`, { headers: { origin: server.origin }, data }); assert.equal(r.status(), 200, await r.text()); return r.json() }
  // The same public erase operation removes a lead and redacts a posted
  // customer. Their source-bound fence and value-free receipts must travel.
  const receipts = []
  for (const id of [lead.id, customer.id]) {
    const preview = await command('erasure.preview', { kind: 'contact', id })
    receipts.push(await command('erasure.execute', { kind: 'contact', id, fingerprint: preview.fingerprint, requester: 'Synthetic Pantry request', channel: 'email', reason: 'Synthetic Pantry privacy request', confirm: 'ERASE' }))
  }
  const erasedState = (await (await context.request.get(`${server.origin}/api/pantry/state`)).json()).contacts
  assert.ok(!erasedState.some(c => c.id === lead.id), 'the transaction-free lead is gone')
  const retainedCustomer = erasedState.find(c => c.id === customer.id)
  assert.equal(retainedCustomer.name, customer.name, 'posted books retain the legal name')
  const personal = JSON.stringify([retainedCustomer.email, retainedCustomer.phone, retainedCustomer.billing_address, retainedCustomer.internal_notes, retainedCustomer.contacts_json])
  for (const value of ['synthetic-pantry-customer@example.test', 'synthetic-pantry-phone', 'Synthetic Pantry Address', 'Synthetic Pantry private note', 'synthetic-pantry-billing@example.test']) assert.ok(!personal.includes(value), 'the retained customer no longer exposes a private field')
  const afterErasure = await snapshot(context, server.origin, 'acme-a-778.pdf')
  for (const field of ['invoices', 'bills', 'trialBalance', 'pl']) assert.deepEqual(afterErasure.view[field], before.view[field], `erasure preserves ${field}`)
  assert.deepEqual(afterErasure.bytes, pdf, 'supporting posted evidence is retained')
  await context.close(); await server.stop()
  await ok(first, ['export', '--output', 'exports/pantry-after-erasure.rer'])
  const journal = []
  for await (const record of fileRecords(join(first, 'exports/pantry-after-erasure.rer'))) if (record.kind === 'part') {
    for (const item of record.items) if (item.kind === 'row' && item.table === 'pt_erasure_journal') journal.push(item.row)
  }
  for (const receipt of receipts) assert.ok(journal.some(row => row.id === receipt.id), 'the post-erasure archive carries each receipt')

  const sameStore = await rer(first, ['import', '--input', 'exports/pantry-books.rer', '--yes'])
  // rer 0.2.113 and later refuse a destination that already holds books before it judges the archive's erasure
  // epoch, and say how to keep a copy and reset; the erasure fence itself is proven by the reset install below.
  assert.equal(sameStore.code, 4)
  assert.match(sameStore.log, /restore refused \(target_not_empty\)/i)
  assert.match(sameStore.log, /rer reset --yes; rer import --input/)

  const second = await fresh(), port2 = await freePort()
  await mkdir(join(second, 'exports'), { recursive: true })
  await copyFile(join(first, 'exports/pantry-books.rer'), join(second, 'exports/pantry-books.rer'))
  await ok(second, ['import', '--input', 'exports/pantry-books.rer', '--yes'])

  // A reset has no local erasure knowledge. The owner's later source archive
  // supplies it, so even this empty destination refuses the pre-erasure backup.
  await ok(second, ['reset', '--yes'])
  await copyFile(join(first, 'exports/pantry-after-erasure.rer'), join(second, 'exports/pantry-after-erasure.rer'))
  const oldArchive = await rer(second, ['import', '--input', 'exports/pantry-books.rer', '--journal', 'exports/pantry-after-erasure.rer', '--yes'])
  assert.equal(oldArchive.code, 4)
  assert.match(oldArchive.log, /restore refused \((erasure_epoch|erased_row)\)/i)
  for (const receipt of receipts) assert.ok(oldArchive.log.includes(receipt.id), 'the refusal names known erasure receipts')
  await ok(second, ['import', '--input', 'exports/pantry-after-erasure.rer', '--journal', 'exports/pantry-after-erasure.rer', '--yes'])
  await ok(second, ['setup', '--owner-email', 'you@dev.localhost', '--port', String(port2), '--non-interactive'])
  server = await dev(second, port2); context = await signIn(browser, server)
  const anonymous = await snapshot(context, server.origin, 'acme-a-778.pdf')
  assert.deepEqual(anonymous.view, afterErasure.view, 'the post-erasure books and receipts restore without resurrecting the lead')
  assert.deepEqual(anonymous.bytes, pdf)
  const restoredContacts = (await (await context.request.get(`${server.origin}/api/pantry/state`)).json()).contacts
  assert.deepEqual(restoredContacts.find(c => c.id === customer.id), retainedCustomer, 'retained personal fields stay redacted after restore')
  await context.close(); await server.stop()
}
