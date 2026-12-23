import { runJourneys } from '../related-journeys.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { read, utils, write } from 'xlsx'
import { at, books, fixture, harness } from './harness.mjs'
import { fakeXero, xeroExports } from './xero.mjs'
import { australianXero } from './move-in-australia.mjs'
import { movedInCashTax } from './move-in-cash-tax.mjs'
import { spreadsheetPackage, spreadsheetWorkbook } from '../app/move-in-journey.mjs'

const FILES = { accounts: 'account-list.csv', customers: 'customer-contact-list.csv', vendors: 'vendor-contact-list.csv', trialBalance: 'trial-balance.csv', openInvoices: 'open-invoices.csv', unpaidBills: 'unpaid-bills.csv', generalLedger: 'general-ledger.csv' }
async function cutoverPackage(overrides = {}) {
  const files = {}
  for (const [key, name] of Object.entries(FILES)) files[key] = { name, content: overrides[key] ?? await fixture(`quickbooks-online/${name}`) }
  return { files, banks: [{ account: 'Operating Checking', institution: 'Chase', last4: '4821', statementBalance: overrides.balance ?? '24813.52' }] }
}
function reportWorkbook(file, formula = false) {
  const book = read(file.content, { type: 'string', raw: true })
  if (formula) book.Sheets[book.SheetNames[0]].B5 = { t: 'n', f: '1+1', v: 2 }
  return { name: file.name.replace('.csv', '.xlsx'), base64: write(book, { type: 'base64', bookType: 'xlsx' }) }
}

const count = async (h, table) => Number((await h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first()).n)

test("PAN-16 / MIGRATE-004 reviews and imports QuickBooks books and bank rules", t => runJourneys(t, [
  ['PAN-16 a QuickBooks Online cutover is previewed, imported as staged records, undone or signed off by the accountant', panAQuickbooksOnlineCutoverIsPreviewedImported],
  ['MIGRATE-004 previews QuickBooks bank rules, imports once disabled, and files only after owner enablement', migratePreviewsQuickbooksBankRulesImportsOnceDisabled],
]))

async function panAQuickbooksOnlineCutoverIsPreviewedImported(t) {
  await (await import('./qbo-journey.mjs')).qboApiJourney(t)
  const h = await harness(); t.after(() => h.close())
  await h.command('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-09-01' })
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const pkg = await cutoverPackage()
  const csv = await h.command('move-in.preview', pkg, bea)
  const trialBalance = pkg.files.trialBalance
  pkg.files.trialBalance = reportWorkbook(trialBalance, true)
  const formula = await h.command('move-in.preview', pkg, bea, 400)
  assert.match(JSON.stringify(formula), /row 5: Formula cell/)
  pkg.files.trialBalance = reportWorkbook(trialBalance)
  await h.command('move-in.commit', { ...pkg, fingerprint: csv.fingerprint }, bea, 409)
  // Dry run: counts, tie-outs and missing documents, and nothing written.
  const preview = await h.command('move-in.preview', pkg, bea)
  assert.equal(preview.cutoverDate, '2026-08-31')
  assert.deepEqual(Object.fromEntries(Object.entries(preview.counts).map(([k, v]) => [k, v.accepted])), { accounts: 17, customers: 3, vendors: 3, bankAccounts: 1, trialBalance: 13, openInvoices: 2, unpaidBills: 2, historyLines: 6 })
  assert.ok(preview.checks.every(c => c.ok), JSON.stringify(preview.checks.filter(c => !c.ok)))
  assert.equal(preview.refused.length, 0); assert.match(preview.missingDocuments, /4 open invoices and bills/)
  assert.equal(await count(h, 'pt_accounts') + await count(h, 'ik_jobs'), 0)
  // Tie-outs that fail and rows that cannot map stop the import.
  const off = await h.command('move-in.preview', await cutoverPackage({ balance: '24800.00' }), bea)
  assert.equal(at(off.checks, c => c.key === 'bank:Operating Checking').ok, false)
  await h.command('move-in.commit', { ...(await cutoverPackage({ balance: '24800.00' })), fingerprint: off.fingerprint }, bea, 409)
  const broken = (await fixture('quickbooks-online/trial-balance.csv')).replace('Professional Fees,508.79,', 'Legal Fees,508.79,')
  const refused = await h.command('move-in.preview', await cutoverPackage({ trialBalance: broken }), bea)
  assert.deepEqual(refused.refused.map(r => [r.kind, r.reason]), [['trial-balance', 'Trial balance account "Legal Fees" is not in the Account List']])
  assert.equal(at(refused.checks, c => c.key === 'tb').ok, false)
  // A preview that no longer matches the files is not imported.
  await h.command('move-in.commit', { ...pkg, fingerprint: refused.fingerprint }, bea, 409)
  // Commit: staged records, the opening balances as a draft, the history kept read-only.
  const { job } = await h.command('move-in.commit', { ...pkg, fingerprint: (await h.command('move-in.preview', pkg, ann)).fingerprint }, ann)
  assert.equal(job.state, 'completed')
  assert.deepEqual([await count(h, 'pt_accounts'), await count(h, 'pt_contacts'), await count(h, 'pt_bank_accounts'), await count(h, 'pt_invoices'), await count(h, 'pt_bills'), await count(h, 'pt_history_lines')], [17, 6, 1, 2, 2, 6])
  assert.equal((await h.view('reports/trial-balance?to=2026-08-31&basis=accrual')).rows.length, 0, 'nothing posts before sign-off')
  const original = await h.db.prepare('SELECT original_key, sha256 FROM ik_originals WHERE job_id = ? AND name = ?').bind(job.id, pkg.files.trialBalance.name).first()
  const uploaded = Buffer.from(pkg.files.trialBalance.base64, 'base64')
  const chunks = await h.db.prepare("SELECT bytes FROM ik_d1_original_chunks WHERE job_id = ? AND kind = 'artifact' AND original_key = ? ORDER BY ordinal").bind(job.id, original.original_key).all()
  assert.equal(chunks.results.map(chunk => chunk.bytes).join(''), pkg.files.trialBalance.base64)
  assert.equal(original.sha256, createHash('sha256').update(uploaded).digest('hex'))
  // The accountant who imported the opening balances does not sign them off.
  const first = at((await h.view('move-in')).cutovers, c => c.status === 'staged')
  await h.command('move-in.accept', { id: first.id, revision: first.revision }, ann, 403)
  // Undo removes every staged record.
  await h.command('move-in.undo', { jobId: job.id }, bea, 403)
  await h.command('move-in.undo', { jobId: job.id }, ann)
  assert.deepEqual([await count(h, 'pt_accounts'), await count(h, 'pt_contacts'), await count(h, 'pt_journal_entries'), await count(h, 'pt_history_lines'), await count(h, 'pt_cutovers')], [0, 0, 0, 0, 0])
  // Import again and sign off: the opening balances post and tie out.
  const again = await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint }, bea)
  const status = await h.view('move-in')
  const staged = at(status.cutovers, c => c.status === 'staged')
  await h.command('move-in.accept', { id: staged.id, revision: staged.revision }, bea, 403)
  await h.command('move-in.accept', { id: staged.id, revision: staged.revision }, ann)
  const tb = await h.view('reports/trial-balance?to=2026-08-31&basis=accrual')
  assert.deepEqual([tb.debit, tb.credit, tb.balanced], [7066063, 7066063, true])
  const ar = await h.view('reports/receivables?to=2026-08-31'), ap = await h.view('reports/payables?to=2026-08-31')
  assert.deepEqual([ar.itemsTotal, ar.agrees, ap.itemsTotal, ap.agrees], [625000, true, 194000, true])
  assert.equal(at(ar.items, i => i.ref === '1039').open, 385000, 'an imported open item carries its open balance, not its original amount')
  const approvals = (await h.view('activity')).approvals.filter(a => a.subject_kind === 'cutover')
  assert.deepEqual(approvals.map(a => a.actor_email), ['ann@example.test'])
  // Once signed off, the import is corrected by entries, never undone.
  await h.command('move-in.undo', { jobId: again.job.id }, ann, 409)
  // The first bank statement after cutover reconciles from the imported balance.
  const checking = at((await h.view('state')).bankAccounts, b => b.name === 'Operating Checking')
  const st = await h.command('statement.import', { bankAccountId: checking.id, fileName: 'operating-checking-2026-09.csv', content: await fixture('bank/operating-checking-2026-09.csv'), opening: '24813.52', closing: '27797.02', start: '2026-09-01', end: '2026-09-30', confirmLast4: '4821' })
  const r = await h.view(`reconciliation/${st.statement.id}`)
  assert.ok(!r.blockers.some(b => b.kind === 'baseline' || b.kind === 'opening'), JSON.stringify(r.blockers))
  // ERASURE-001 withdraws the original import copies as well as a transaction-free lead.
  const importedState=await h.view('state'),importedSales=await h.view('sales')
  const lead=importedState.contacts.find(c=>c.kind==='customer'&&!importedSales.invoices.some(i=>i.customer_id===c.id))
  assert.ok(lead?.email)
  const privacy=await h.command('erasure.preview',{kind:'contact',id:lead.id})
  await h.command('erasure.execute',{kind:'contact',id:lead.id,fingerprint:privacy.fingerprint,requester:'Imported lead',channel:'email',reason:'Remove obsolete contact',confirm:'ERASE'})
  assert.ok(!(await h.view('state')).contacts.some(c=>c.id===lead.id))
  assert.deepEqual(await h.view('reports/trial-balance?to=2026-08-31&basis=accrual'),tb)
  assert.ok(!JSON.stringify((await h.db.prepare('SELECT plan_json FROM ik_jobs').all()).results).includes(lead.email),'the archive cannot carry an erased source email through a saved import plan')
}


async function migratePreviewsQuickbooksBankRulesImportsOnceDisabled(t) {
  const h = await harness(); t.after(() => h.close())
  const { acct, state } = await books(h)
  const bank = await h.command('bank-account.save', {
    accountId: acct['1000'], name: 'Operating Checking', institution: 'Chase', numberLast4: '4821',
    openingDate: '2026-08-31', openingBalance: '100.00',
  })
  const bookkeeper = await h.member('bank-review@example.test', 'bookkeeper')
  const restricted = await h.member('bank-restricted@example.test', 'bookkeeper', { bankAccounts: [] })
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Adobe', termsDays: 30 })
  const category = code => state.accounts.find(a => a.code === code).name
  const software = category('6200'), office = category('6100')
  const conditions = value => JSON.stringify({ isAndRule: true, ruleConditions: [{ ruleType: 10, value: '-1' }, { ruleType: 6, value }] })
  const output = (...ruleActions) => JSON.stringify({ ruleActions })
  const ruleRows = [
    ['Adobe allocation', conditions('ADOBE'), output({ actionType: 8, value: { actionInfoList: [
      { categoryId: software, percentage: '60' }, { categoryId: office, percentage: '40' },
    ] } }, { actionType: 5, value: 'Adobe' }, { actionType: 'memo', value: 'Software subscription' }), 10, 'Yes'],
    ['Adobe review first', conditions('ADOBE'), output({ actionType: 0, value: office }), 2, 'No'],
    ['Internet fixed allocation', conditions('INTERNET'), output({ actionType: 'split', actionInfoList: [
      { categoryId: office, amount: '2.50' }, { categoryId: software, amount: '7.50' },
    ] }), 30, 'Yes'],
  ]
  const headers = ['Rule Name', 'Rule Conditions', 'Rule Outputs', 'Priority', 'Auto-Add']
  const workbook = (rows, columns = headers, bookType = 'biff8') => {
    const book = utils.book_new()
    utils.book_append_sheet(book, utils.aoa_to_sheet([columns, ...rows]), 'Rules')
    return { name: bookType === 'xlsx' ? 'BankRules.xlsx' : 'BankRules.xls', base64: write(book, { type: 'base64', bookType }) }
  }
  const file = workbook(ruleRows)
  const previewOp = 'move-in.qbo-rules.preview', commitOp = 'move-in.qbo-rules.commit'
  await h.command(previewOp, { file }, bookkeeper, 403)
  await h.command(previewOp, { file }, '', 401)
  await h.view('bank/rules', restricted, 403)
  const preview = await h.command(previewOp, { file })
  assert.deepEqual([preview.ready, preview.refused, preview.alreadyImported], [3, 0, 0])
  assert.deepEqual(preview.rows.map(r => [r.name, r.priority, r.mode, r.splitMode]), [
    ['Adobe review first', 2, 'suggest', 'percent'], ['Adobe allocation', 10, 'automatic', 'percent'],
    ['Internet fixed allocation', 30, 'automatic', 'amount'],
  ])
  assert.deepEqual(preview.rows[1].splits, [{ category: software, percent: '60' }, { category: office, percent: '40' }])
  assert.deepEqual([preview.rows[1].payee, preview.rows[1].memo], ['Adobe', 'Software subscription'])
  assert.deepEqual((await h.view('bank/rules')).rules, [], 'preview never writes rules')

  const safeDefault = await h.command(previewOp, {
    file: workbook([['Export without Auto-add', conditions('PAPER'), output({ actionType: 0, value: office })]], headers.slice(0, 3), 'xlsx'),
  })
  assert.deepEqual(safeDefault.rows.map(r => [r.status, r.priority, r.mode]), [['ready', 1, 'suggest']])

  const unknown = workbook([
    ['Unknown column', conditions('ADOBE'), output({ actionType: 0, value: office }), 1, 'No', 'one selected bank'],
    ['Unknown condition field', JSON.stringify({ ruleConditions: [{ ruleType: 6, value: 'ADOBE', operator: 'does not contain' }] }), output({ actionType: 0, value: office }), 2, 'No'],
    ['Unknown output field', conditions('ADOBE'), JSON.stringify({ ruleActions: [{ actionType: 0, value: office }], transactionType: 'transfer' }), 3, 'No'],
    ['Unsupported action', conditions('ADOBE'), output({ actionType: 99, actionInfoList: [{ categoryId: office, percentage: '100' }] }), 4, 'No'],
    ['Unsupported split field', conditions('ADOBE'), output({ actionType: 8, value: { actionInfoList: [{ categoryId: office, percentage: '100', classId: 'Retail' }] } }), 5, 'No'],
    ['Conflicting mode', conditions('ADOBE'), JSON.stringify({ ruleActions: [{ actionType: 0, value: office }], autoAdd: false }), 6, 'Yes'],
    ['Unknown match operator', JSON.stringify({ ruleConditions: [{ ruleType: 6, value: 'ADOBE' }, { ruleType: 'amountEquals', value: '10' }] }), output({ actionType: 0, value: office }), 7, 'No'],
  ], [...headers, 'Applies To'], 'xlsx')
  const unknownPreview = await h.command(previewOp, { file: unknown })
  assert.deepEqual([unknownPreview.ready, unknownPreview.refused], [0, 7])
  const notes = new Map(unknownPreview.rows.map(row => [row.name, row.note]))
  assert.match(notes.get('Unknown column'), /applies to/i)
  assert.match(notes.get('Unknown condition field'), /operator/)
  assert.match(notes.get('Unknown output field'), /transactionType/)
  assert.match(notes.get('Unsupported action'), /99/)
  assert.match(notes.get('Unsupported split field'), /classId/)
  assert.match(notes.get('Conflicting mode'), /Auto-add has conflicting values/)
  assert.match(notes.get('Unknown match operator'), /explicit match-all/)
  await h.command(commitOp, { file: unknown, fingerprint: unknownPreview.fingerprint }, h.owner, 409)

  const invalid = workbook([...ruleRows, ['Unknown category', conditions('EXAMPLE'), output({ actionType: 0, value: 'Missing category' }), 40, 'No']])
  const refused = await h.command(previewOp, { file: invalid })
  assert.match(refused.rows.find(r => r.status === 'refused').note, /Missing category/)
  await h.command(commitOp, { file: invalid, fingerprint: refused.fingerprint }, h.owner, 409)
  await h.command(commitOp, { file, fingerprint: refused.fingerprint }, h.owner, 409)
  const commit = { file, fingerprint: preview.fingerprint }
  await h.command(commitOp, commit, bookkeeper, 403)
  assert.deepEqual((await h.view('bank/rules')).rules, [], 'a refused import writes no rules')

  const imports = await Promise.all([h.command(commitOp, commit), h.command(commitOp, commit)])
  assert.deepEqual(imports.map(r => r.imported).sort((a, b) => a - b), [0, 3])
  const repeated = await h.command(previewOp, { file: { ...file, name: 'Saved again.xls' } })
  assert.deepEqual([repeated.ready, repeated.alreadyImported, repeated.fingerprint], [0, 3, preview.fingerprint])
  const imported = (await h.view('bank/rules')).rules
  assert.deepEqual(imported.map(r => [r.name, r.active, r.priority, r.mode, r.split_mode]), [
    ['Adobe review first', 0, 2, 'suggest', 'percent'], ['Adobe allocation', 0, 10, 'automatic', 'percent'],
    ['Internet fixed allocation', 0, 30, 'automatic', 'amount'],
  ])
  const [suggest, automatic, fixed] = imported
  assert.deepEqual([automatic.contact_id, automatic.memo], [vendor.id, 'Software subscription'])
  assert.deepEqual(fixed.splits, [{ accountId: acct['6100'], amountCents: 250 }, { accountId: acct['6200'], amountCents: 750 }])
  const source = automatic.import_source
  assert.equal(source.provider, 'quickbooks-online')
  assert.equal(source.row, 2)
  assert.equal(source.fileHash, createHash('sha256').update(Buffer.from(file.base64, 'base64')).digest('hex'))

  const statement = (day, description, amount = '10.00', closing = '90.00') => h.command('statement.import', {
    bankAccountId: bank.id, fileName: `rules-${day}.csv`, confirmLast4: '4821',
    opening: '100.00', closing, start: `2026-10-${day}`, end: `2026-10-${day}`,
    content: `Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #\nDEBIT,10/${day}/2026,${description},-${amount},DEBIT_CARD,,\n`,
  })
  const line = async day => at((await h.view('bank/lines')).lines, l => l.posted_date === `2026-10-${day}`)
  assert.equal((await statement('01', 'ADOBE BEFORE')).filedByRule, 0)
  assert.equal((await line('01')).match_id, null)

  const enable = { id: automatic.id, revision: automatic.revision }
  await h.command('bank-rule.enable', enable, bookkeeper, 403)
  await h.command('bank-rule.enable', { ...enable, revision: 'stale' }, h.owner, 409)
  const { rule: enabled } = await h.command('bank-rule.enable', enable)
  assert.notEqual(enabled.revision, automatic.revision)
  assert.equal((await line('01')).match_id, null, 'enablement itself leaves earlier lines for review')
  assert.equal((await statement('02', 'ADOBE AFTER')).filedByRule, 1)
  const filed = await line('02')
  assert.equal(filed.rule_name, automatic.name)
  const filing = at((await h.view('bank/rules')).filings, r => r.bank_line_id === filed.id)
  assert.equal(filing.rule_revision, enabled.revision)
  assert.deepEqual(filing.rule_snapshot.import_source, source)
  const entry = at((await h.view('journal')).entries, e => e.memo === 'Software subscription · by rule Adobe allocation')
  assert.deepEqual(entry.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]).sort(), [['1000', 0, 1000], ['6100', 400, 0], ['6200', 600, 0]])

  await h.command('bank-rule.enable', { id: suggest.id, revision: suggest.revision })
  assert.equal((await statement('03', 'ADOBE SUGGESTED')).filedByRule, 0)
  assert.equal((await line('03')).match_id, null)
  assert.ok((await h.view('bank/rules')).suggestedLines.some(l => l.ruleId === suggest.id && l.posted_date === '2026-10-03'))
  assert.deepEqual(await h.command(commitOp, commit), { imported: 0, alreadyImported: 3 })
  assert.deepEqual((await h.view('bank/rules')).rules.map(r => [r.id, r.active]), [[suggest.id, 1], [automatic.id, 1], [fixed.id, 0]])

  await h.command('bank-rule.enable', { id: fixed.id, revision: fixed.revision })
  assert.equal((await statement('04', 'INTERNET FIXED')).filedByRule, 1)
  const fixedEntry = at((await h.view('journal')).entries, e => e.memo.includes('by rule Internet fixed allocation'))
  assert.deepEqual(fixedEntry.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]).sort(), [['1000', 0, 1000], ['6100', 250, 0], ['6200', 750, 0]])

  await h.command('bank-rule.retire', { id: enabled.id, revision: enabled.revision })
  const retired = await h.db.prepare('SELECT revision FROM pt_bank_rules WHERE id = ?').bind(enabled.id).first()
  await h.command('bank-rule.enable', { id: enabled.id, revision: retired.revision }, h.owner, 409)
  assert.deepEqual(await h.command(commitOp, commit), { imported: 0, alreadyImported: 3 })
  assert.deepEqual((await h.view('bank/rules')).rules.map(r => r.id), [suggest.id, fixed.id])

  const smallSplit = workbook([['Four-way cents split', conditions('CENTS SPLIT'), output({
    actionType: 'split', splits: ['6100', '6200', '6300', '6400'].map(code => ({ category: code, percent: '25' })),
  }), 40, 'Yes']])
  const smallPreview = await h.command(previewOp, { file: smallSplit })
  await h.command(commitOp, { file: smallSplit, fingerprint: smallPreview.fingerprint })
  const smallRule = at((await h.view('bank/rules')).rules, rule => rule.name === 'Four-way cents split')
  await h.command('bank-rule.enable', { id: smallRule.id, revision: smallRule.revision })
  assert.equal((await statement('05', 'CENTS SPLIT', '0.02', '99.98')).filedByRule, 1)
  const smallEntry = at((await h.view('journal')).entries, e => e.memo.includes('by rule Four-way cents split'))
  assert.deepEqual(smallEntry.lines.map(l => [l.account_code, l.debit_cents, l.credit_cents]).sort(), [['1000', 0, 2], ['6100', 1, 0], ['6200', 1, 0]])

  const other = await harness(); t.after(() => other.close())
  await books(other)
  await other.command('contact.save', { kind: 'vendor', name: 'Adobe', termsDays: 30 })
  assert.equal((await other.command(previewOp, { file })).ready, 3)
  await other.command(commitOp, commit, other.owner, 409)
  await other.command('bank-rule.enable', { id: automatic.id, revision: automatic.revision }, other.owner, 404)
  assert.deepEqual((await other.view('bank/rules')).rules, [])

  const sheetOrder = ruleRows.slice(0, 2).map(row => row.slice(0, 3))
  const withoutPriority = rows => workbook(rows, headers.slice(0, 3), 'xlsx')
  const orderedFile = withoutPriority(sheetOrder)
  const orderedPreview = await other.command(previewOp, { file: orderedFile })
  await other.command(commitOp, { file: orderedFile, fingerprint: orderedPreview.fingerprint })
  const reordered = await other.command(previewOp, { file: withoutPriority(sheetOrder.toReversed()) })
  assert.deepEqual(reordered.rows.map(row => [row.name, row.priority, row.status]), [
    ['Adobe review first', 1, 'imported'], ['Adobe allocation', 2, 'imported'],
  ])
  for (const row of reordered.rows) assert.match(row.note, /priority changed/)
  assert.deepEqual((await other.view('bank/rules')).rules.map(row => [row.name, row.priority]), [
    ['Adobe allocation', 1], ['Adobe review first', 2],
  ])
}

test('XERO-001 Xero exports are previewed, imported, carry their attachments over, undone, and sign off to Xero\'s trial balance to the cent', t => runJourneys(t, [
  ['XERO-001 an American organisation carries its attachments over and signs off to the cent', americanXero],
  ['XERO-001 an Australian organisation\'s exports come in with their own dates', australianXero],
  ['XERO-001 open items count their tax and profit in the month they are paid', movedInCashTax],
]))

async function americanXero(t) {
  const xero = await fakeXero()
  const h = await harness({ bindings: xero.bindings, outbound: xero.outbound }); t.after(() => h.close())
  await h.command('entity.save', { legalName: 'Juniper Lane Design LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-09-01' })
  const bea = await h.member('bea@example.test', 'bookkeeper'), ann = await h.member('ann@example.test', 'accountant', { canPost: true })
  const pkg = await xeroExports()
  pkg.files.bankTransactions = reportWorkbook(pkg.files.bankTransactions)
  // Preview: what comes in, what does not and why, every tie-out; nothing written.
  const preview = await h.command('move-in.preview', pkg, bea)
  assert.equal(preview.cutoverDate, '2026-08-31')
  assert.deepEqual(Object.fromEntries(Object.entries(preview.counts).map(([k, v]) => [k, v.accepted])), { accounts: 20, customers: 4, vendors: 5, bankAccounts: 2, trialBalance: 17, openInvoices: 2, unpaidBills: 2, historyLines: 8 })
  assert.ok(preview.checks.every(c => c.ok), JSON.stringify(preview.checks.filter(c => !c.ok)))
  assert.ok(preview.checks.some(c => c.key === 'history:Checking Account'), 'the bank transactions run to the trial balance')
  assert.equal(preview.refused.length, 0)
  assert.deepEqual(Object.fromEntries(preview.notImported.map(l => [l.what, l.count])), { 'Paid invoices': 1, 'Draft invoices': 1, 'Voided invoices': 1, 'Invoices dated after the cutover date': 1, 'Tax inside open invoices': 1, 'Credit notes on invoices': 1, 'Paid bills': 2, 'Voided bills': 1, 'Contacts on no invoice or bill': 1, 'Bank transactions as ledger entries': 8, 'Sales tax reports up to the cutover date': 0, '1099 totals up to the cutover date': 0, 'Recurring invoices and bills, quotes, purchase orders and bank rules': 0, 'Who asked not to be reminded or emailed': 0, Attachments: 0 })
  assert.equal(await count(h, 'pt_accounts') + await count(h, 'ik_jobs'), 0)
  // An invoice paid in Xero after the cutover date leaves receivables short of the trial balance: no import.
  const paidLater = (await fixture('xero/sales-invoices.csv')).replace('INV-0118,Patient brochure,08/10/2026,09/09/2026,5933.45,453.45,0.00,5933.45', 'INV-0118,Patient brochure,08/10/2026,09/09/2026,5933.45,453.45,5933.45,0.00').replace(/(INV-0118,.*),Awaiting Payment/, '$1,Paid')
  const short = await h.command('move-in.preview', await xeroExports({ invoices: paidLater }), bea)
  assert.equal(at(short.checks, c => c.key === 'ar').ok, false)
  await h.command('move-in.commit', { ...(await xeroExports({ invoices: paidLater })), fingerprint: short.fingerprint }, bea, 409)
  // Commit: staged records and a draft opening entry; nothing posts yet.
  const { job } = await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint }, bea)
  assert.equal(job.state, 'completed')
  assert.deepEqual([await count(h, 'pt_accounts'), await count(h, 'pt_contacts'), await count(h, 'pt_bank_accounts'), await count(h, 'pt_invoices'), await count(h, 'pt_bills'), await count(h, 'pt_history_lines')], [20, 9, 2, 2, 2, 8])
  assert.equal((await h.view('reports/trial-balance?to=2026-08-31&basis=accrual')).rows.length, 0, 'nothing posts before sign-off')
  const report = at((await h.view('move-in')).reports, r => r.jobId === job.id)
  assert.equal(report.leftOut.find(l => l.what === 'Paid invoices').count, 1, 'the page keeps what did not come in')
  // Attachments: connect Xero (read-only scopes), come back from Xero, carry each open item's files over.
  const { url } = await h.command('move-in.xero.connect', {}, bea)
  const authorize = new URL(url)
  assert.equal(authorize.origin + authorize.pathname, 'https://login.xero.com/identity/connect/authorize')
  assert.equal(authorize.searchParams.get('redirect_uri'), `${h.origin}/api/pantry/xero/callback`)
  assert.deepEqual(authorize.searchParams.get('scope').split(' ').filter(s => s.startsWith('accounting')), ['accounting.invoices.read', 'accounting.attachments.read'])
  const beaCookie = { cookie: bea }
  const forged = await h.send(`/api/pantry/xero/callback?code=recorded-authorization-code&state=forged`, undefined, beaCookie)
  assert.match(forged.headers.get('location'), /xero_error=/)
  const back = await h.send(`/api/pantry/xero/callback?code=recorded-authorization-code&state=${authorize.searchParams.get('state')}`, undefined, beaCookie)
  assert.equal(back.headers.get('location'), '/app/move-in?xero=connected')
  let carried = await h.command('move-in.xero.carry', {}, bea)
  while (!carried.done) carried = await h.command('move-in.xero.carry', {}, bea)
  assert.equal(carried.connection.tenantName, 'Juniper Lane Design LLC', 'the organisation chosen in this sign-in, not an older connection')
  assert.deepEqual([carried.items, carried.carried, carried.tooLarge, carried.notFound.length], [4, 3, 1, 0])
  const docs = await h.db.prepare("SELECT d.name, d.sha256, d.linked_kind, i.number, b.reference FROM pt_documents d LEFT JOIN pt_invoices i ON i.id = d.linked_id LEFT JOIN pt_bills b ON b.id = d.linked_id ORDER BY d.name").all()
  const recorded = Object.fromEntries(await Promise.all(xero.files.filter(f => f._file).map(async f => [f.FileName, createHash('sha256').update(await xero.fileBytes(f._file)).digest('hex')])))
  assert.deepEqual(docs.results.map(d => [d.name, d.linked_kind, d.number ?? d.reference, d.sha256]), [
    ['BR-0826.pdf', 'bill', 'BR-0826', recorded['BR-0826.pdf']],
    ['INV-0112 signed proposal.pdf', 'invoice', 'INV-0112', recorded['INV-0112 signed proposal.pdf']],
    ['receipt.png', 'bill', 'CL-2291', recorded['receipt.png']],
  ], 'each file kept byte for byte on its own record; the other supplier\'s CL-2291 is left alone')
  assert.ok(!xero.state.calls.some(c => c.includes('8d833f4d') || c.includes('7c722e3c')), 'neither the other supplier\'s file nor the oversized one is downloaded')
  // Undo removes the staged records and the files carried onto them.
  await h.command('move-in.undo', { jobId: job.id }, ann)
  assert.deepEqual([await count(h, 'pt_accounts'), await count(h, 'pt_contacts'), await count(h, 'pt_journal_entries'), await count(h, 'pt_cutovers'), await count(h, 'pt_documents'), await count(h, 'pt_xero_attachments')], [0, 0, 0, 0, 0, 0])
  // Import again and sign off: Pantry's trial balance is Xero's, account by account, to the cent.
  await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint }, bea)
  const staged = at((await h.view('move-in')).cutovers, c => c.status === 'staged')
  assert.equal(staged.source, 'xero')
  await h.command('move-in.accept', { id: staged.id, revision: staged.revision }, ann)
  const tb = await h.view('reports/trial-balance?to=2026-08-31&basis=accrual')
  const xeroTb = (await fixture('xero/trial-balance.csv')).split(/\r?\n/).map(l => /^"?(.+) \((\d+)\)"?,("[\d,.]+"|[\d.]*),("[\d,.]+"|[\d.]*),/.exec(l)).filter(Boolean)
    .map(m => [m[2], Math.round(Number(m[3].replace(/[",]/g, '') || 0) * 100), Math.round(Number(m[4].replace(/[",]/g, '') || 0) * 100)])
  assert.deepEqual(tb.rows.map(r => [r.code, r.debitBalance, r.creditBalance]).sort(), xeroTb.sort())
  assert.deepEqual([tb.debit, tb.credit, tb.balanced], [9636058, 9636058, true])
  const ar = await h.view('reports/receivables?to=2026-08-31'), ap = await h.view('reports/payables?to=2026-08-31')
  assert.deepEqual([ar.itemsTotal, ar.agrees, ap.itemsTotal, ap.agrees], [918345, true, 231708, true])
  // Disconnecting ends Pantry's access at Xero.
  await h.command('move-in.xero.disconnect', {}, bea)
  assert.deepEqual(xero.state.revoked, [xero.token.refresh_token])
}

export async function finishSpreadsheet(h, result, cookie = h.owner) {
  let job = result.job
  for (let requests = 0; job.state !== 'completed' && requests < 100; requests++) job = (await h.command('move-in.continue', { jobId: job.id }, cookie)).job
  assert.equal(job.state, 'completed', JSON.stringify(job)); return job
}
async function undoSpreadsheet(h, jobId, cookie) {
  let result = await h.command('move-in.undo', { jobId }, cookie)
  for (let requests = 0; result.job.state !== 'undone' && requests < 100; requests++) result = await h.command('move-in.undo', { jobId }, cookie)
  assert.equal(result.job.state, 'undone')
}

test("MIGRATE-007 / DIM-001 maps, reviews and stages spreadsheet opening books", t => runJourneys(t, [
  ['MIGRATE-007 spreadsheet import of lists and open items', migrateSpreadsheetImportOfListsAndOpenItems],
  ['DIM-001 staged spreadsheet opening dimensions validate, sign off and split without losing account tie-outs', dimensionOpening],
]))

async function migrateSpreadsheetImportOfListsAndOpenItems(t) {
  const h = await harness(); t.after(() => h.close())
  await h.command('entity.save', { legalName: 'Synthetic Pantry', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-09-01' })
  const bea = await h.member('spreadsheet-bookkeeper@example.test', 'bookkeeper'), ann = await h.member('spreadsheet-accountant@example.test', 'accountant', { canPost: true })
  const pkg = await spreadsheetPackage()
  const mappings = { customers: { externalId: 'client_key', name: 'Client label', email: 'Mail box', termsDays: 'Days credit' }, vendors: { externalId: 'Vendor key', name: 'Trading name', email: 'Email address' } }
  for (const [dataset, columns] of Object.entries(mappings)) {
    const inspect = await h.command('move-in.spreadsheet.inspect', { dataset, file: pkg.files[dataset] }, bea)
    assert.ok(inspect.headers.includes(columns.name)); assert.ok(inspect.rows >= 10)
    await h.command('move-in.spreadsheet.mapping', { dataset, columns }, bea)
    assert.deepEqual((await h.view('move-in')).spreadsheetMappings[dataset], columns)
  }
  // Mappings can be edited and are used on the next upload without being sent.
  await h.command('move-in.spreadsheet.mapping', { dataset: 'customers', columns: { ...mappings.customers, email: '' } }, bea)
  assert.equal((await h.view('move-in')).spreadsheetMappings.customers.email, '')
  await h.command('move-in.spreadsheet.mapping', { dataset: 'customers', columns: mappings.customers }, bea)
  for (const dataset of Object.keys(pkg.files)) {
    const template = await h.command('move-in.spreadsheet.template', { dataset }, bea)
    const inspect = await h.command('move-in.spreadsheet.inspect', { dataset, file: { name: template.name, content: template.content } }, bea)
    assert.equal(inspect.rows, 1); assert.ok(inspect.headers.length >= 3)
  }
  const formulaPreview = await h.command('move-in.preview', { source: 'spreadsheet', cutoverDate: pkg.cutoverDate, files: { vendors: { name: 'formula-vendors.xlsx', base64: await spreadsheetWorkbook([['Vendor key', 'Trading name', 'Email address'], ['synthetic-pantry-1', 'Formula vendor', 'vendor@example.test']], { B2: 'UPPER("Formula vendor")' }) } } }, bea)
  assert.equal(formulaPreview.rows.length, 1)
  assert.match(formulaPreview.refused[0].reason, /Formula cell/)
  await h.command('move-in.spreadsheet.inspect', { dataset: 'vendors', file: { name: 'broken.xlsx', base64: Buffer.from('broken').toString('base64') } }, bea, 400)
  await h.send('/api/pantry/command/move-in.spreadsheet.mapping', { dataset: 'customers', columns: mappings.customers }).then(r => assert.equal(r.status, 401))
  const preview = await h.command('move-in.preview', pkg, bea)
  assert.deepEqual([preview.counts.customers.accepted, preview.counts.vendors.accepted, preview.counts.accounts.accepted, preview.counts.openInvoices.accepted, preview.counts.unpaidBills.accepted, preview.counts.items.accepted], [200, 10, 40, 25, 10, 1])
  assert.equal(preview.refused.length, 3)
  assert.ok(preview.refused.some(r => /Duplicate name/.test(r.reason)))
  assert.ok(preview.refused.some(r => /Unknown account/.test(r.reason)))
  assert.ok(preview.refused.some(r => /Missing tax decision/.test(r.reason)))
  assert.equal(preview.rows.length, 292, 'every source data row is previewed, including refused rows')
  assert.ok(preview.checks.every(c => c.ok), JSON.stringify(preview.checks))
  assert.equal((await h.view('state')).contacts.length, 0, 'preview changes no native records')
  await h.command('move-in.spreadsheet.mapping', { dataset: 'customers', columns: { ...mappings.customers, email: '' } }, bea)
  await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint, leaveRefusedOut: true }, bea, 409)
  await h.command('move-in.spreadsheet.mapping', { dataset: 'customers', columns: mappings.customers }, bea)
  const off = structuredClone(pkg); off.files.trialBalance.content = off.files.trialBalance.content.replace('1500.00', '1499.00')
  const offPreview = await h.command('move-in.preview', off, bea)
  assert.ok(offPreview.refused.some(r => /Unbalanced opening/.test(r.reason)))
  await h.command('move-in.commit', { ...off, fingerprint: offPreview.fingerprint, leaveRefusedOut: true }, bea, 409)
  await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint }, bea, 409)
  const first = await finishSpreadsheet(h, await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint, leaveRefusedOut: true }, bea), bea)
  const sourceHash = createHash('sha256').update(Buffer.from(pkg.files.vendors.base64, 'base64')).digest('hex')
  assert.equal((await h.db.prepare('SELECT sha256 FROM ik_originals WHERE job_id = ? AND name = ?').bind(first.id, 'vendors.xlsx').first()).sha256, sourceHash)
  const imported = await h.view('state'), sales = await h.view('sales')
  assert.deepEqual([imported.contacts.length, imported.accounts.length, sales.invoices.length, sales.bills.length], [210, 40, 25, 10])
  assert.equal((await h.view('reports/trial-balance?to=2026-08-31&basis=accrual')).rows.length, 0)
  const customer = at(imported.contacts, c => c.name === 'Customer 0')
  await undoSpreadsheet(h, first.id, ann)
  assert.deepEqual([(await h.view('state')).contacts.length, (await h.view('state')).accounts.length, (await h.view('sales')).invoices.length], [0, 0, 0])
  assert.deepEqual((await h.view('move-in')).spreadsheetMappings.customers, mappings.customers, 'undo keeps the reusable mapping')
  pkg.files.customers.content = pkg.files.customers.content.replace('customer0@example.test', 'changed@example.test')
  const secondPreview = await h.command('move-in.preview', pkg, bea)
  await finishSpreadsheet(h, await h.command('move-in.commit', { ...pkg, fingerprint: secondPreview.fingerprint, leaveRefusedOut: true }, bea), bea)
  const again = await h.view('state')
  assert.equal(again.contacts.length, 210)
  assert.equal(at(again.contacts, c => c.id === customer.id).email, 'changed@example.test')
  pkg.files.customers.content = pkg.files.customers.content.replace('changed@example.test', 'full-update@example.test')
  const fullUpdate = await h.command('move-in.preview', pkg, bea)
  await finishSpreadsheet(h, await h.command('move-in.commit', { ...pkg, fingerprint: fullUpdate.fingerprint, leaveRefusedOut: true }, bea), bea)
  assert.deepEqual([(await h.view('state')).contacts.length, (await h.view('state')).accounts.length, (await h.view('sales')).invoices.length, (await h.view('sales')).bills.length], [210, 40, 25, 10])
  assert.equal(at((await h.view('state')).contacts, c => c.id === customer.id).email, 'full-update@example.test')
  // A further re-import while staged updates the existing external identity,
  // including a rename, instead of producing another native contact.
  const rename = { ...pkg, files: { customers: { ...pkg.files.customers, content: pkg.files.customers.content.split('\r\n').slice(0, 2).join('\r\n').replace('Customer 0', 'Renamed customer').replace('full-update@example.test', 'updated@example.test') } } }
  const update = await h.command('move-in.preview', rename, bea)
  assert.equal(update.rows[0].status, 'update')
  const renamedJob = await finishSpreadsheet(h, await h.command('move-in.commit', { ...rename, fingerprint: update.fingerprint }, bea), bea)
  const updated = await h.view('state')
  assert.equal(updated.contacts.length, 210)
  assert.deepEqual([at(updated.contacts, c => c.id === customer.id).name, at(updated.contacts, c => c.id === customer.id).email], ['Renamed customer', 'updated@example.test'])
  // Name matching also works when a list has no external-id column.
  const nameOnly = { ...rename, mappings: { customers: { name: 'Client label', email: 'Mail box' } } }
  nameOnly.files.customers = { ...rename.files.customers, content: rename.files.customers.content.replace('updated@example.test', 'by-name@example.test') }
  const named = await h.command('move-in.preview', nameOnly, bea)
  const namedJob = await finishSpreadsheet(h, await h.command('move-in.commit', { ...nameOnly, fingerprint: named.fingerprint }, bea), bea)
  assert.equal((await h.view('state')).contacts.length, 210)
  assert.equal(at((await h.view('state')).contacts, c => c.id === customer.id).email, 'by-name@example.test')
  await undoSpreadsheet(h, namedJob.id, ann)
  assert.equal(at((await h.view('state')).contacts, c => c.id === customer.id).email, 'updated@example.test', 'undo of an update restores its before-image')
  assert.equal((await h.view('state')).contacts.length, 210)
  const staged = at((await h.view('move-in')).cutovers, c => c.status === 'staged')
  await h.command('move-in.accept', { id: staged.id, revision: staged.revision }, bea, 403)
  await h.command('move-in.accept', { id: staged.id, revision: staged.revision }, ann)
  const tb = await h.view('reports/trial-balance?to=2026-08-31&basis=accrual'), ar = await h.view('reports/receivables?to=2026-08-31'), ap = await h.view('reports/payables?to=2026-08-31')
  assert.deepEqual([tb.balanced, tb.debit, tb.credit, ar.itemsTotal, ar.agrees, ap.itemsTotal, ap.agrees], [true, 250000, 250000, 250000, true, 100000, true])
  await h.command('move-in.undo', { jobId: renamedJob.id }, ann, 409)
}

import {dimensionOpening} from './dimension-opening.mjs'
test('MIGRATE-005 reviewed archive originals retain exact bytes, source-ID mappings, unlinked placement and journal hashes',async t=>{
 await (await import('./archive-erasure.mjs')).archiveErasureJourney(t)
 const h=await harness();t.after(()=>h.close());const {archiveScenario,archiveFormatsJourney,hash}=await import('./archive-journey.mjs'),scenario=await archiveScenario(h),{invoice,bill,batch,file}=scenario
 const preview=await h.command('archive.preview',batch);assert.equal(preview.files[0].linkedId,invoice.id);assert.equal(preview.files[1].linkedId,null)
 await h.command('archive.import',{...batch,fingerprint:'stale'},undefined,409)
 let result=await h.command('archive.import',{...batch,fingerprint:preview.fingerprint});assert.equal(result.archives[0].file_count,2);assert.equal(result.unlinked.length,1);assert.equal(result.files[0].sha256,hash(batch.files[0]))
 for(const f of result.files){const response=await h.send('/api/pantry/documents/'+f.document_id,undefined,{cookie:h.owner});assert.equal(response.status,200);assert.deepEqual(Buffer.from(response.value),Buffer.from(batch.files.find(x=>x.sourceId===f.source_id).base64,'base64'))}
 assert.equal((await h.command('archive.import',{...batch,fingerprint:preview.fingerprint})).replayed,true)
 const unlinked=result.unlinked[0];await h.command('archive.place',{id:unlinked.id,revision:unlinked.revision,kind:'bill',targetId:bill.id});await h.command('archive.place',{id:unlinked.id,revision:unlinked.revision,kind:'invoice',targetId:invoice.id},undefined,409)
 assert.equal((await h.view('document-archives')).unlinked.length,0)
 for(const provider of ['quickbooks-online','freshbooks','dext','xero']){const p={provider,archiveKey:'synthetic-pantry-40',files:[file(41,{sourceSystem:'xero',transactionSourceId:'synthetic-pantry-30',kind:'invoice'})]},v=await h.command('archive.preview',p);assert.equal(v.files[0].linkedId,invoice.id);await h.command('archive.import',{...p,fingerprint:v.fingerprint})}
 const bad={...batch,archiveKey:'synthetic-pantry-50',files:[file(51,{sha256:'bad'})]};await h.command('archive.preview',bad,undefined,400)
 const viewer=await h.member('synthetic-pantry-52@example.test','viewer');await h.view('document-archives',viewer,403);await h.command('archive.preview',batch,viewer,403)
 const event=await h.db.prepare("SELECT detail FROM pt_audit WHERE action='move-in.archive' AND subject_id=?").bind(result.id).first(),detail=JSON.parse(event.detail);assert.equal(detail.count,2);assert.deepEqual(detail.files.map(f=>f.sha256).sort(),batch.files.map(hash).sort());await archiveFormatsJourney(h,scenario)
 const retained=await h.view('document-archives'),staged=(await h.view('move-in')).jobs.find(j=>j.state==='completed');await h.command('move-in.undo',{jobId:staged.id});const detached=await h.view('document-archives');assert.equal(detached.files.length,retained.files.length);assert.equal(detached.unlinked.length,retained.files.length);assert.deepEqual(detached.links,[]);for(const f of detached.files)assert.equal((await h.send('/api/pantry/documents/'+f.document_id,undefined,{cookie:h.owner})).status,200)
})
