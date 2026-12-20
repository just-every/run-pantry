// Each conformance phase has a fresh bank, statements and an independent
// close month. Set up only through the disposable owner's native doors.
export default async function prepare({ request, cookie, origin }) {
  async function api(path, body) {
    const response = await request(origin + '/api/pantry/' + path, {
      method: body ? 'POST' : 'GET', headers: { origin, cookie, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    if (!response.ok) throw new Error(path + ' failed with ' + response.status)
    return response.json()
  }
  const command = (name, body) => api('command/' + name, body)
  await command('notification.preferences', { billApproval: false, paymentReceived: false })
  if (!(await api('state')).accounts.length) {
    await command('entity.save', { legalName: 'Fixture LLC', entityType: 'single-member-llc', state: 'NY',
      fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2024-01-01' })
    await command('chart.start', {})
  }
  const { accounts } = await api('state')
  const acct = Object.fromEntries(accounts.map(a => [a.code, a.id]))
  const index = accounts.filter(a => a.subtype === 'bank').length
  const account = await command('account.save', { code: String(1100 + index), name: 'Checking ' + index, type: 'asset', subtype: 'bank' })
  const bank = await command('bank-account.save', { name: 'Checking ' + index, accountId: account.id,
    institution: 'Test Bank', numberLast4: '1234', openingDate: '2026-08-31', openingBalance: '0' })
  const customer = await command('contact.save', { name: 'Customer ' + index, kind: 'customer' })
  const issue = async creditFor => {
    const draft = await command('invoice.save-draft', {
      customerId: customer.id, issueDate: '2026-10-01', ...(creditFor ? { kind: 'credit', creditFor } : {}),
      lines: [{ description: 'Design', quantity: '1', rate: '10', accountId: acct['4000'], taxCode: 'exempt' }],
    })
    await command('invoice.approve', { id: draft.id, revision: draft.revision })
    return command('invoice.issue', { id: draft.id })
  }
  const paid = await issue()
  await command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-10-01', amount: '10',
    bankAccountId: bank.id, allocations: [{ targetId: paid.id, amount: '10' }] })
  const credit = await issue(paid.id), sale = await issue()
  const period = new Date(Date.UTC(2024, index, 1)).toISOString().slice(0, 7)
  return { values: { books: { bank: bank.id, fee: acct['6400'], expense: acct['6200'], sale: sale.id, credit: credit.id, period } } }
}
