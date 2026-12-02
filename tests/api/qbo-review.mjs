import assert from 'node:assert/strict'
import { workbookFiles } from '../xlsx.mjs'
import { archiveZipFixture } from './archive-journey.mjs'
import { harness } from './harness.mjs'
import { entity, qboWorkbooks } from './qbo-workbooks.mjs'

export async function reviewReports(t, cutoverPackage) {
  const h = await harness()
  t.after(() => h.close())
  await h.command('entity.save', { ...entity, legalName: 'Juniper Lane Design LLC' })
  const original = await cutoverPackage()
  const copy = () => structuredClone(original)
  const replace = (pkg, file, from, to) => {
    assert.ok(pkg.files[file].content.includes(from))
    pkg.files[file].content = pkg.files[file].content.replaceAll(from, to)
  }
  const preview = pkg => h.command('move-in.preview', pkg)
  const blocked = async (pkg, p) => {
    const res = await h.send('/api/pantry/command/move-in.commit', { ...pkg, fingerprint: p.fingerprint }, { cookie: h.owner })
    assert.equal(res.status, 409)
    assert.equal((await h.view('move-in')).jobs.length, 0)
  }
  await t.test('a foreign-currency item cannot pass as home-currency cents', async () => {
    const pkg = copy()
    replace(pkg, 'openInvoices', 'Terms,Due date', 'Currency,Due date')
    replace(pkg, 'openInvoices', 'Net 30', 'EUR')
    const p = await preview(pkg)
    assert.equal(p.counts.openInvoices.refused, 2)
    await blocked(pkg, p)
  })
  await t.test('a nonzero bank input with no trial balance line fails its tie-out', async () => {
    const pkg = copy()
    pkg.banks.push({ ...pkg.banks[0], account: 'Savings', statementBalance: '1.00' })
    const p = await preview(pkg)
    assert.equal(p.checks.find(c => c.key === 'bank:Savings')?.ok, false)
    await blocked(pkg, p)
  })
  await t.test('duplicate bank inputs are counted and refused', async () => {
    const pkg = copy()
    pkg.banks.push({ ...pkg.banks[0] })
    const p = await preview(pkg)
    assert.deepEqual([p.inputCounts.bankAccounts, p.counts.bankAccounts.refused], [2, 1])
    await blocked(pkg, p)
  })
  await t.test('balanced detail must agree with the printed trial balance total', async () => {
    const pkg = copy()
    replace(pkg, 'trialBalance', '$70,660.63', '$70,661.63')
    const p = await preview(pkg)
    assert.ok(p.checks.some(c => !c.ok))
    await blocked(pkg, p)
  })
  await t.test('currency symbols inside digits cannot change a ledger amount', async () => {
    const pkg = copy()
    replace(pkg, 'generalLedger', '-12.00', '-1$2.00')
    const p = await preview(pkg)
    assert.equal(p.counts.historyLines.refused, 1)
    await blocked(pkg, p)
  })
  await t.test('reports labelled for two different companies cannot stage', async () => {
    const pkg = copy()
    replace(pkg, 'generalLedger', 'Juniper Lane Design LLC', 'Second Company LLC')
    const p = await preview(pkg)
    assert.ok(p.checks.some(c => !c.ok))
    await blocked(pkg, p)
  })
  await t.test('beginning balance rows have physical locations and reconcile to input', async () => {
    const p = await preview(original)
    assert.equal(p.inputCounts.historyLines, 9)
    assert.deepEqual(p.notImported.filter(l => l.dataset === 'generalLedger' && l.what === 'Beginning balance').map(l => l.row), [6, 12, 17])
  })
  await t.test('a second populated contact alias is accounted for at the original row', async () => {
    const pkg = copy()
    replace(pkg, 'customers', 'Email,Full Name', 'Email,Email Address')
    replace(pkg, 'customers', 'Avery Moss', 'other@example.test')
    pkg.files.customers.content = '\n' + pkg.files.customers.content
    const p = await preview(pkg)
    assert.ok(p.notImported.some(l => l.dataset === 'customers' && l.row === 6 && l.why.includes('email address')))
  })
  await t.test('flat reports distinguish the same reference at two vendors', async () => {
    const pkg = copy()
    pkg.files.unpaidBills.content = 'Vendor,Date,Num,Open balance,Amount,Due date\nBrightline Software,08/15/2026,AB,640,640,09/14/2026\nHarbor Office Rentals,08/26/2026,AB,1300,1300,09/25/2026'
    const p = await preview(pkg)
    assert.equal(p.counts.unpaidBills.accepted, 2)
    assert.deepEqual(p.refused, [])
    assert.ok(p.checks.every(c => c.ok))
  })
  await t.test('conflicting grouped and explicit invoice customers are refused', async () => {
    const pkg = copy()
    replace(pkg, 'openInvoices', ',Terms,', ',Customer,')
    replace(pkg, 'openInvoices', ',Net 30,', ',Cedar Studio,')
    const p = await preview(pkg)
    assert.equal(p.counts.openInvoices.refused, 1)
    await blocked(pkg, p)
  })
  await t.test('an unknown invoice total cannot be replaced with its remaining balance', async () => {
    const pkg = copy()
    replace(pkg, 'openInvoices', '"4,350.00","3,850.00"', ',"3,850.00"')
    const p = await preview(pkg)
    assert.equal(p.counts.openInvoices.refused, 1)
    await blocked(pkg, p)
  })
  await t.test('a ledger row with a missing amount is refused instead of becoming zero', async () => {
    const pkg = copy()
    replace(pkg, 'generalLedger', 'Bank Fees,-12.00,', 'Bank Fees,,')
    const p = await preview(pkg)
    assert.equal(p.counts.historyLines.refused, 1)
    await blocked(pkg, p)
  })
  await t.test('a Date-first grouped report keeps each customer heading', async () => {
    const pkg = copy()
    pkg.files.openInvoices.content = 'Date,Num,Amount,Open balance\nCedar Studio\n08/04/2026,1041,2400,2400\nTotal for Cedar Studio,,2400,2400\nNorthstar Consulting\n07/20/2026,1039,4350,3850'
    const p = await preview(pkg)
    assert.deepEqual([p.inputCounts.openInvoices, p.counts.openInvoices], [2, { accepted: 2, refused: 0 }])
    assert.ok(p.checks.every(c => c.ok))
  })
  await t.test('a recognised report title in the wrong upload slot blocks staging', async () => {
    const pkg = copy()
    replace(pkg, 'openInvoices', 'Open Invoices', 'Unpaid Bills')
    const p = await preview(pkg)
    assert.ok(p.checks.some(c => !c.ok))
    await blocked(pkg, p)
  })
  await t.test('source customer headings and explicit chart numbers survive staging', async t => {
    const pkg = copy()
    for (const file of ['customers', 'openInvoices']) replace(pkg, file, 'Northstar Consulting', 'Total for Design')
    replace(pkg, 'accounts', '1000,Operating Checking', ',Operating Checking')
    replace(pkg, 'accounts', '1010,Savings', '1000,Savings')
    const p = await preview(pkg)
    assert.deepEqual(p.refused, [])
    await h.command('move-in.commit', { ...pkg, fingerprint: p.fingerprint })
    const state = await h.view('state'), sales = await h.view('sales')
    await t.test('invoice retains the customer named Total for Design', () => {
      assert.equal(sales.invoices.find(i => i.number === '1039').customer_id, state.contacts.find(c => c.name === 'Total for Design').id)
    })
    await t.test('the staged books retain their reviewed currency until reversal', async () => {
      const revision = state.settings.entity.revision
      const res = await h.send('/api/pantry/command/entity.save', { ...entity, legalName: 'Juniper Lane Design LLC', currency: 'EUR', revision }, { cookie: h.owner })
      assert.equal(res.status, 409)
      assert.equal((await h.view('state')).settings.entity.currency, 'USD')
    })
    await t.test('number assignment reserves explicit codes throughout the chart', () => {
      assert.equal(state.accounts.find(a => a.name === 'Savings').code, '1000')
    })
  })
}

function formattedCell(file, ref, number, format) {
  const files = workbookFiles(Buffer.from(file.base64, 'base64'))
  files.set('xl/styles.xml', files.get('xl/styles.xml')
    .replace('<numFmts count="1">', `<numFmts count="2"><numFmt numFmtId="165" formatCode="${format}"/>`)
    .replace('<cellXfs count="2">', '<cellXfs count="3">')
    .replace('</cellXfs>', '<xf numFmtId="165" xfId="0" applyNumberFormat="1"/></cellXfs>'))
  const path = 'xl/worksheets/sheet1.xml', sheet = files.get(path)
  const cell = new RegExp(`<c r="${ref}"[^>]*>[\\s\\S]*?</c>`)
  assert.ok(cell.test(sheet))
  files.set(path, sheet.replace(cell, `<c r="${ref}" s="2"><v>${number}</v></c>`))
  return { ...file, base64: archiveZipFixture([...files]).toString('base64') }
}

export async function reviewReversal(t) {
  const h = await harness()
  t.after(() => h.close())
  await h.command('entity.save', entity)
  const pkg = await qboWorkbooks()
  await t.test('a workbook cell displaying euros cannot become a USD invoice', async () => {
    const foreign = structuredClone(pkg)
    foreign.files.openInvoices = formattedCell(foreign.files.openInvoices, 'F6', '1000.46', '€#,##0.00')
    const preview = await h.command('move-in.preview', foreign)
    assert.equal(preview.counts.openInvoices.refused, 1)
    assert.ok(preview.refused.some(r => r.row === 6 && r.file === foreign.files.openInvoices.name))
    await h.command('move-in.commit', { ...foreign, fingerprint: preview.fingerprint }, undefined, 409)
  })
  await t.test('an explicitly Canadian-dollar Excel format cannot become a USD amount', async () => {
    const foreign = structuredClone(pkg)
    foreign.files.openInvoices = formattedCell(foreign.files.openInvoices, 'F6', '1000.46', '[$CA$-1009]#,##0.00')
    const p = await h.command('move-in.preview', foreign)
    assert.equal(p.counts.openInvoices.refused, 1)
  })
  pkg.files.openInvoices = formattedCell(pkg.files.openInvoices, 'D6', '41', '000000')
  const bookkeeper = await h.member('bookkeeper@example.test', 'bookkeeper')
  const restricted = await h.member('limited@example.test', 'bookkeeper', { bankAccounts: [] })
  const messagesBeforeImport = h.mail.length
  await h.view('move-in/history', restricted, 403)
  await h.command('move-in.preview', pkg, restricted, 403)
  const p = await h.command('move-in.preview', pkg, bookkeeper)
  const reviewed = { ...pkg, fingerprint: p.fingerprint }
  const stage = () => h.command('move-in.commit', reviewed, bookkeeper)
  let { job } = await stage()
  assert.ok(job.checkpoint > 0 && job.checkpoint < job.total)
  const reverse = async (id, terminal) => {
    for (let i = 0; i < 40; i++) {
      const { job } = await h.command('move-in.undo', { jobId: id })
      if (job.state === terminal) return
    }
    assert.fail('reversal failed to complete')
  }
  await h.command('move-in.undo', { jobId: job.id }, bookkeeper, 403)
  await t.test('interrupted import can release the books', async () => {
    await reverse(job.id, 'rolled_back')
    assert.equal((await h.view('state')).accounts.length, 0)
  })
  await t.test('undo continues across requests until all workbook rows are gone', async t => {
    do { ({ job } = await stage()) } while (['queued', 'applying'].includes(job.state))
    assert.equal(job.state, 'completed')
    assert.equal(h.mail.length, messagesBeforeImport)
    assert.ok((await h.view('move-in/history', bookkeeper)).lines.length > 0)
    await t.test('the formatted Excel invoice reference survives staging', async () => {
      const numbers = (await h.view('sales')).invoices.map(i => i.number)
      assert.ok(numbers.includes('000041'))
      assert.ok(!numbers.includes('41'))
    })
    await reverse(job.id, 'undone')
    const state = await h.view('state'), status = await h.view('move-in')
    assert.deepEqual([state.accounts.length, state.contacts.length, status.history, status.cutovers.length, status.reports.length], [0, 0, 0, 0, 0])
  })
}

export async function reviewConcurrentCommit(t, cutoverPackage) {
  const h = await harness()
  t.after(() => h.close())
  await h.command('entity.save', { ...entity, legalName: 'Juniper Lane Design LLC' })
  const pkg = await cutoverPackage()
  const { fingerprint } = await h.command('move-in.preview', pkg)
  const submit = () => h.send('/api/pantry/command/move-in.commit', { ...pkg, fingerprint }, { cookie: h.owner })
  const results = await Promise.all([submit(), submit()])
  assert.deepEqual(results.map(r => r.status), [200, 200])
  assert.equal(results[0].value.job.id, results[1].value.job.id)
  const status = await h.view('move-in')
  assert.deepEqual([status.jobs.length, status.reports.length, (await h.view('sales')).invoices.length], [1, 1, 2])
}
