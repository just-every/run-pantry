import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { TOKEN } from './worker.mjs'
import { providerWorker } from './provider-worker.mjs'
import { books } from '../api/harness.mjs'
import { monthCloseScenario } from '../api/month-close-journey.mjs'

async function withOwner(browser, journey) {
  const app = await providerWorker({ bindings: {}, clock: true }), owner = await browser.newContext(), origin = app.origin
  const headers = { origin, connection: 'close' }
  try {
    await owner.request.post(`${origin}/auth/bootstrap`, { headers, data: { token: TOKEN, displayName: 'Synthetic owner' }, maxRedirects: 0 })
    await owner.request.post(`${origin}/setup`, { headers, form: { confirm: 'yes' }, maxRedirects: 0 })
    const json = async (path, data) => {
      const r = data === undefined ? await owner.request.get(origin + path, { headers }) : await owner.request.post(origin + path, { headers, data })
      assert.equal(r.status(), 200, await r.text()); return r.json()
    }
    // Trigger the real scheduled handler at the scenario's accounting date.
    const h = { command: (op, data) => json('/api/pantry/command/' + op, data), view: path => json('/api/pantry/' + path), cron: app.cron }
    const prepare = async (token, period) => {
      const response = await owner.request.post(origin + '/api/pantry/agent/month-close', {
        headers: { ...headers, authorization: 'Bearer ' + token }, data: { period },
      })
      assert.equal(response.status(), 200, await response.text())
      return response.json()
    }
    await journey({ owner, origin, headers, h, prepare })
  } finally { await owner.close(); await app.close() }
}

// The existing close journey also reviews the coordinator's real proposals.
export async function monthCloseBrowser(browser) {
  await withOwner(browser, async ({ owner, origin, headers, h, prepare }) => {
    const seeded = await monthCloseScenario(h)
    const document = await h.command('document.upload', { name: 'synthetic-pantry-40.txt', mediaType: 'text/plain', base64: Buffer.from('Synthetic office allocation 17 dollars.').toString('base64') })
    await h.command('journal.save-draft', { date: '2026-09-25', memo: 'synthetic-pantry-41 supported close draft', documentId: document.id, lines: [{ accountId: seeded.acct['6000'], debit: '17.00' }, { accountId: seeded.acct['3000'], credit: '17.00' }] })
    const { token } = await h.command('agent.create', { name: 'synthetic-pantry-11' })
    const report = await prepare(token, '2026-09')
    assert.equal(report.judgments.length, 4)
    const proof = process.env.PANTRY_PROOF_DIR
    if (proof) await mkdir(proof, { recursive: true })
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ storageState: await owner.storageState(), viewport: { width, height: width === 390 ? 844 : 1000 } })
      try {
        const page = await context.newPage()
        await page.goto(origin + '/app/settings/agents')
        await page.getByText('Monthly close preparation', { exact: true }).click()
        if (width === 1440) {
          await page.getByLabel('Close agent', { exact: true }).selectOption({ label: 'synthetic-pantry-11' })
          await page.getByLabel('Close month', { exact: true }).fill('2026-09')
          await page.getByLabel('Automatic preparation', { exact: true }).selectOption('yes')
          const saved = page.waitForResponse(r => r.url().endsWith('/command/month-close.schedule'))
          await page.getByRole('button', { name: 'Save close preparation', exact: true }).click()
          assert.equal((await saved).status(), 200)
        }
        await page.getByRole('row').filter({ hasText: '2026-09' }).getByText('On', { exact: true }).waitFor()
        if (proof) await page.screenshot({ path: `${proof}/month-close-settings-${width}.png`, fullPage: true })
        await page.goto(origin + '/app/agents')
        await page.getByText('2026-09 coordinated close review', { exact: true }).waitFor()
        for (const kind of ['materiality', 'estimates', 'reclassification', 'reopening']) await page.getByText(kind + ':', { exact: false }).first().waitFor()
        assert.equal(await page.getByRole('checkbox', { name: /Allow agents with close:packet/ }).count(), 0)
        // Both the evidence and the existing approval door remain visible.
        await page.getByText('Statement balances and matched postings agree.', { exact: false }).waitFor()
        const links = page.getByRole('link', { name: 'Open cited entry', exact: true })
        assert.ok(await links.count() >= 3)
        const cited = await owner.request.get(origin + await links.first().getAttribute('href'), { headers })
        assert.equal(cited.status(), 200)
        assert.ok((await cited.json()).id)
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
        const correction = page.locator('section').filter({ has: page.getByText('Post supported draft: synthetic-pantry-41 supported close draft', { exact: true }) }).last()
        await page.getByText('Post supported draft: synthetic-pantry-41 supported close draft', { exact: true }).waitFor()
        if (width === 1440) {
          await correction.getByRole('heading', { name: /Journal entry/ }).waitFor()
          await correction.getByText('Net income before', { exact: false }).first().waitFor()
          assert.equal(await correction.getByRole('button', { name: 'Approve and post', exact: true }).isEnabled(), true)
        }
        if (proof) await page.screenshot({ path: `${proof}/month-close-agent-${width}.png`, fullPage: true })
        await page.goto(origin + '/app/close?period=2026-09')
        await page.getByRole('heading', { name: 'Period lock', exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Lock September 2026', exact: true }).isDisabled(), true)
        assert.equal((await h.view('close/2026-09')).status, 'open')
        if (proof) await page.screenshot({ path: `${proof}/month-close-unlocked-${width}.png`, fullPage: true })
      } finally { await context.close() }
    }
    assert.equal((await h.view('reconciliation/' + seeded.statement.id)).completed, null)
  })
  await withOwner(browser, packetSharing)
}

async function packetSharing({ owner, origin, h, prepare }) {
  const seeded = await books(h)
  const period = '2026-05'
  const doc = await h.command('document.upload', { name: 'equipment.txt', mediaType: 'text/plain',
    base64: Buffer.from('Synthetic contributed equipment, 20.00').toString('base64') })
  const draft = await h.command('journal.save-draft', { date: period + '-10', memo: 'Equipment contribution', documentId: doc.id,
    lines: [{ accountId: seeded.acct['1500'], debit: '20' }, { accountId: seeded.acct['3000'], credit: '20' }] })
  await h.command('journal.post', { id: draft.id, revision: draft.revision })
  const { token } = await h.command('agent.create', { name: 'Synthetic packet preparer' })
  const { packet } = await prepare(token, period)
  assert.deepEqual(packet.payload.monthClose.routine.findings.map(f => f.kind), ['estimates', 'reopening'])
  const page = await owner.newPage()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(origin + '/app/agents')
  const card = page.locator('section').filter({ has: page.getByText(packet.summary, { exact: true }) }).last()
  const share = card.getByRole('checkbox', { name: /Allow agents with close:packet/ })
  assert.equal(await share.isChecked(), false)
  await share.check()
  const decision = page.waitForResponse(r => r.url().endsWith('/command/proposal.decide'))
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  assert.equal((await decision).status(), 200)
  const row = page.getByRole('row').filter({ hasText: packet.summary })
  await row.getByText('Close evidence', { exact: true }).click()
  await row.getByText('Routine checks and sources', { exact: true }).click()
  await row.getByText(packet.id, { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  const tasks = (await h.view('close/' + period)).tasks
  assert.ok(tasks.every(t => t.status === 'open'))
  assert.deepEqual(tasks.filter(t => t.packetEligible).map(t => t.judgment_kind), ['estimates', 'reopening'])
  await page.goto(origin + '/app/close?period=' + period)
  const shared = page.getByText('Shared with close:packet agents.', { exact: false })
  await shared.first().waitFor()
  assert.equal(await shared.count(), 2)
}

// Run directly after build:app for just the native month-close controls.
if (import.meta.main) {
  const { test } = await import('node:test')
  const { chromium } = await import('@playwright/test')
  test('AGENT-005 native packet sharing and close review', async t => {
    const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
    t.after(() => browser.close())
    await monthCloseBrowser(browser)
  })
}
