import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { TOKEN } from './worker.mjs'
import { providerWorker } from './provider-worker.mjs'

test('INVOICE-002 the Sending panel schedules email, cancels it, and shows the worker outcome', async t => {
  const mail = []
  const app = await providerWorker({
    clock: true,
    bindings: { MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID() },
    async outbound(request) {
      assert.equal(request.url, 'https://api.resend.com/emails')
      mail.push(await request.json())
      return Response.json({ id: `invoice-test-${mail.length}` })
    },
  })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const owner = await browser.newContext({ timezoneId: 'America/Los_Angeles', viewport: { width: 390, height: 844 },
    extraHTTPHeaders: { 'x-synthetic-pantry-clock': '2026-03-07T18:00:00Z' } })
  const post = (path, body) => owner.request.post(app.origin + path, { headers: { origin: app.origin }, ...body })
  assert.equal((await post('/auth/bootstrap', { data: { token: TOKEN, displayName: 'Rosa Rivera' }, maxRedirects: 0 })).status(), 303)
  await post('/setup', { form: { confirm: 'yes' }, maxRedirects: 0 })
  async function command(op, data) {
    const response = await post('/api/pantry/command/' + op, { data })
    assert.equal(response.status(), 200, await response.text())
    return response.json()
  }
  const view = async path => (await owner.request.get(`${app.origin}/api/pantry/${path}`)).json()
  await command('entity.save', { legalName: 'Cedar Design LLC', entityType: 'single-member-llc', state: 'NY',
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01', policies: '' })
  await command('chart.start', {})
  const { sending } = await view('invoicing')
  await command('sending.save', { revision: sending.revision, reminderDays: '0', remindersOn: false, timeZone: 'America/New_York' })
  const { accounts } = await view('state')
  const customer = await command('contact.save', { kind: 'customer', name: 'Cedar Studio', email: 'billing@cedar.example' })
  const draft = await command('invoice.save-draft', { customerId: customer.id, issueDate: '2026-03-07',
    lines: [{ description: 'Design services', quantity: '1', rate: '100.00', accountId: accounts.find(a => a.code === '4000').id, taxCode: 'exempt' }] })
  await command('invoice.approve', { id: draft.id, revision: draft.revision })
  const invoice = await command('invoice.issue', { id: draft.id })

  const page = await owner.newPage()
  await page.goto(`${app.origin}/app/sales?invoice=${invoice.id}`)
  const panel = page.locator('.send-panel')
  const scheduleForm = panel.getByText('Schedule invoice email', { exact: true })
  const localTime = panel.getByText('08:00 (America/New_York)', { exact: true })
  const schedules = panel.getByRole('list').filter({ has: page.getByText('08:00 (America/New_York)', { exact: true }) })
  async function schedule() {
    await scheduleForm.click()
    await panel.getByText('Time is in America/New_York, the business time zone.', { exact: true }).waitFor()
    assert.equal(await panel.getByLabel('Scheduled recipients').inputValue(), 'billing@cedar.example')
    await panel.getByLabel('Send date and time').fill('2026-03-08T08:00')
    await panel.getByRole('button', { name: 'Schedule email', exact: true }).click()
    await schedules.getByText('Scheduled', { exact: true }).waitFor()
  }
  const before = mail.length
  await schedule()
  assert.equal(await localTime.getAttribute('datetime'), '2026-03-08T12:00:00.000Z')
  await schedules.getByRole('button', { name: 'Cancel scheduled email' }).click()
  await schedules.getByText('Cancelled', { exact: true }).waitFor()
  await schedule()
  assert.equal(mail.length, before)
  assert.equal((await app.cron(Date.parse('2026-03-08T12:00:00Z'))).outcome, 'ok')
  await page.reload()
  await schedules.getByText('Accepted by the mail provider', { exact: true }).waitFor()
  await schedules.getByText('Cancelled', { exact: true }).waitFor()
  assert.deepEqual(mail.slice(before).map(m => m.to), [['billing@cedar.example']])
})
