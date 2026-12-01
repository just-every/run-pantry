import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { providerWorker } from './provider-worker.mjs'
import { TOKEN } from './worker.mjs'

test('NOTIFY-001 delivers each accounting alert once to its intended inbox', async t => {
  const mail = []
  const app = await providerWorker({
    bindings: { MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-notification-test' },
    outbound: async request => {
      assert.equal(new URL(request.url).hostname, 'api.resend.com')
      mail.push(await request.json())
      return Response.json({ id: 'notification-test-mail-' + mail.length })
    },
  })
  t.after(() => app.close())
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] })
  t.after(() => browser.close())
  const owner = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const accountant = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const guest = await browser.newContext()
  const { origin } = app, headers = { origin }
  const send = (context, path, data) => context.request.post(origin + path, { headers, data, maxRedirects: 0 })
  assert.equal((await send(owner, '/auth/bootstrap', { token: TOKEN, displayName: 'Rosa Rivera' })).status(), 303)
  await owner.request.post(origin + '/setup', { headers, form: { confirm: 'yes' }, maxRedirects: 0 })

  async function command(op, body, context = owner, status = 200) {
    const response = await send(context, '/api/pantry/command/' + op, body)
    const result = await response.json()
    assert.equal(response.status(), status, result.error ? `${op}: ${result.error}` : op)
    return result
  }
  async function view(context, path = 'notifications') {
    const response = await context.request.get(origin + '/api/pantry/' + path)
    assert.equal(response.status(), 200, path)
    return response.json()
  }

  const date = '2026-10-21'
  await command('entity.save', { legalName: 'Juniper Studio LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await command('chart.start', {})
  const { accounts } = await view(owner, 'state')
  const account = code => accounts.find(a => a.code === code).id
  const bank = await command('bank-account.save', { name: 'Operating checking', institution: 'Fixture bank', accountId: account('1000'), openingDate: '2026-01-01', openingBalance: '0', numberLast4: '4821' })
  const vendor = await command('contact.save', { kind: 'vendor', name: 'Harbor Supplies' })
  const customer = await command('contact.save', { kind: 'customer', name: 'Cedar Workshop' })
  const email = 'jordan@example.test'
  const member = { email, name: 'Jordan Kim', role: 'accountant', canPost: true, billLimit: '500' }
  await command('member.save', member)
  const invite = mail.find(message => [message.to].flat().includes(email))
  assert.ok(invite, 'accountant invitation was sent to the fixture')
  const confirmation = new URL(invite.text.match(/http:\/\/[^\s]+\/auth\/confirm\?token=[^\s]+/)[0])
  assert.equal((await send(accountant, '/auth/confirm', { token: confirmation.searchParams.get('token') })).status(), 303)
  assert.equal((await guest.request.get(origin + '/api/pantry/notifications')).status(), 401)
  assert.equal((await send(guest, '/api/pantry/command/notification.preferences', { billApproval: false, paymentReceived: false })).status(), 401)
  await guest.close()

  const ownerPage = await owner.newPage(), accountantPage = await accountant.newPage()
  async function preferences(page, billApproval, paymentReceived) {
    await page.goto(origin + '/app/time')
    await page.getByRole('link', { name: 'Notifications', exact: true }).click()
    await page.getByRole('link', { name: 'Notification preferences', exact: true }).click()
    const bills = page.getByRole('checkbox', { name: 'Bills awaiting your approval' })
    const payments = page.getByRole('checkbox', { name: 'Customer payments received' })
    await expect(bills).toBeChecked()
    await expect(payments).toBeChecked()
    await bills.setChecked(billApproval)
    await payments.setChecked(paymentReceived)
    await page.getByRole('button', { name: 'Save notification preferences' }).click()
    await expect(page.getByRole('status')).toHaveText('Preferences saved.')
    await page.reload()
    await expect(bills).toBeChecked({ checked: billApproval })
    await expect(payments).toBeChecked({ checked: paymentReceived })
  }
  await preferences(ownerPage, false, true)
  await preferences(accountantPage, true, false)

  const saveBill = (reference, amount) => command('bill.save', { vendorId: vendor.id, reference, billDate: date, lines: [{ description: 'Supplies', accountId: account('6200'), amount }] })
  const submit = ({ id, revision }) => command('bill.submit', { id, revision })
  await submit(await saveBill('OWNER-LIMIT', '600'))
  const bill = await saveBill('BILL-42', '125')
  assert.deepEqual((await view(accountant)).alerts, [])
  await Promise.all([submit(bill), submit(bill)])
  const payment = { direction: 'received', contactId: customer.id, date, amount: '125', bankAccountId: bank.id, method: 'check', reference: 'RECEIPT-42' }
  await command('payment.record', payment)

  await ownerPage.getByRole('link', { name: 'Open your notification inbox' }).click()
  await accountantPage.getByRole('link', { name: 'Open your notification inbox' }).click()
  for (const [page, type, record] of [[ownerPage, 'Customer payment received', 'Cedar Workshop · RECEIPT-42'], [accountantPage, 'Bill awaiting approval', 'Harbor Supplies · BILL-42']]) {
    const inbox = page.getByRole('table', { name: 'Notification inbox' })
    await expect(inbox.getByRole('link', { name: record })).toBeVisible()
    await expect(inbox.locator('tbody tr')).toHaveCount(1)
    await expect(inbox.getByText(type)).toBeVisible()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  }

  const [ownerAlert] = (await view(owner)).alerts
  const [billAlert] = (await view(accountant)).alerts
  assert.equal(ownerAlert.kind, 'payment-received')
  assert.equal(billAlert.kind, 'bill-approval')
  await command('notification.read', { id: ownerAlert.id }, accountant)
  assert.equal((await view(owner)).alerts[0].readAt, null)
  await accountantPage.getByRole('button', { name: 'Mark as read' }).click()
  const read = accountantPage.getByRole('table', { name: 'Notification inbox' }).getByText('Read', { exact: true })
  await expect(read).toBeVisible()
  assert.ok((await view(accountant)).alerts[0].readAt)
  await accountantPage.reload()
  await expect(read).toBeVisible()
  await accountantPage.getByRole('link', { name: 'Harbor Supplies · BILL-42' }).click()
  await expect(accountantPage.getByRole('heading', { name: 'Harbor Supplies BILL-42' })).toBeVisible()
  await expect(accountantPage.getByRole('button', { name: 'Approve bill revision' })).toBeVisible()

  await ownerPage.getByRole('link', { name: 'Cedar Workshop · RECEIPT-42' }).click()
  await expect(ownerPage.getByRole('heading', { name: 'Transaction record' })).toBeVisible()
  await expect(ownerPage.getByRole('cell', { name: 'RECEIPT-42' })).toBeVisible()

  // A subscriber with bank access receives the payment, then loses access
  // to that alert and its target when the owner removes that bank from the grant.
  await command('notification.preferences', { billApproval: true, paymentReceived: true }, accountant)
  assert.deepEqual((await view(accountant)).alerts.map(a => a.id), [billAlert.id])
  await command('payment.record', { ...payment, reference: 'RECEIPT-43' })
  const withBank = (await view(accountant)).alerts.find(a => a.kind === 'payment-received')
  assert.equal(withBank.reference, 'RECEIPT-43')
  await command('member.save', { ...member, bankAccounts: [] })
  assert.deepEqual((await view(accountant)).alerts.map(a => a.id), [billAlert.id])
  assert.deepEqual((await view(accountant, withBank.href.replace('/app/', ''))).groups, [])
})
