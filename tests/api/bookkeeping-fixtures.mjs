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
  // Keep the empty checklist journey independent of this supported packet.
  const routinePeriod = new Date(Date.UTC(2025, index - 1 + Math.floor((index - 1) / 11), 1)).toISOString().slice(0, 7)
  const document = await command('document.upload', { name: 'contribution-' + index + '.txt', mediaType: 'text/plain',
    base64: Buffer.from('Synthetic equipment contribution ' + index + ', 20.00').toString('base64') })
  const draft = await command('journal.save-draft', { documentId: document.id, date: routinePeriod + '-10',
    memo: 'Equipment contribution', lines: [{ accountId: acct['1500'], debit: '20' }, { accountId: acct['3000'], credit: '20' }] })
  await command('journal.post', { id: draft.id, revision: draft.revision })
  const preparer = await command('agent.create', { name: 'Packet fixture ' + index })
  const prepared = await request(origin + '/api/pantry/agent/month-close', {
    method: 'POST', headers: { origin, authorization: 'Bearer ' + preparer.token, 'content-type': 'application/json' },
    body: JSON.stringify({ period: routinePeriod }),
  })
  if (!prepared.ok) throw new Error('Packet preparation failed with ' + prepared.status)
  const { packet } = await prepared.json()
  await command('proposal.decide', { id: packet.id, revision: packet.revision, delegatePacket: true })
  await command('agent.deactivate', { id: preparer.id })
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
  return { values: { books: { bank: bank.id, fee: acct['6400'], expense: acct['6200'], income: acct['4000'], customer: customer.id,
    newCode: String(1500 + index), newBank: 'Agent savings ' + index, billReference: 'FIX-' + index,
    billFile: Buffer.from('Synthetic hosting bill ' + index + ', 8.00').toString('base64'), sale: sale.id, credit: credit.id, period, routinePeriod, packetId: packet.id } } }
}
