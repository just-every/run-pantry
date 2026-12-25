// The chart comes in the way a company's does, by moving in. One import is
// undone and the next is left staged, so both can be read and called again.
const csv = (title, header, rows = []) => 'Fixture LLC\n' + title + '\n"As of December 31, 2023"\n' + [header, ...rows].map(r => r.join(',')).join('\n') + '\n'
const chart = [['1000', 'Checking', 'Bank', 'Checking'], ['1200', 'Accounts receivable', 'Accounts receivable (A/R)', 'Accounts Receivable (A/R)'], ['1500', 'Equipment', 'Fixed Assets', 'Machinery & Equipment'],
  ['2000', 'Accounts payable', 'Accounts payable (A/P)', 'Accounts Payable (A/P)'], ['2200', 'Sales tax payable', 'Other Current Liabilities', 'Sales Tax Payable'], ['2300', 'Customer deposits', 'Other Current Liabilities', 'Other Current Liabilities'], ['3000', "Owner's equity", 'Equity', "Owner's Equity"], ['3900', 'Retained earnings', 'Equity', 'Retained Earnings'],
  ['4000', 'Service revenue', 'Income', 'Service/Fee Income'], ['6100', 'Rent', 'Expenses', 'Rent or Lease of Buildings'], ['6200', 'Software and subscriptions', 'Expenses', 'Office/General Administrative Expenses'], ['6400', 'Bank fees', 'Expenses', 'Bank Charges']]
const files = {
  accounts: csv('Account List', ['Account #', 'Full name', 'Type', 'Detail type'], chart),
  customers: csv('Customer Contact List', ['Customer full name', 'Email'], [['Old Harbor Co', '']]), vendors: csv('Vendor Contact List', ['Vendor', 'Email']),
  trialBalance: csv('Trial Balance', ['', 'Debit', 'Credit'], [['1500 Equipment', '100.00', ''], ["3000 Owner's equity", '', '100.00']]),
  // The credit takes the invoice back to nothing, so receivables agree with the ledger while the opening is still a draft.
  openInvoices: csv('Open Invoices', ['', 'Date', 'Transaction type', 'Num', 'Due date', 'Amount', 'Open balance'], [['Old Harbor Co'], ['', '12/01/2023', 'Invoice', '1001', '12/31/2023', '40.00', '40.00'], ['', '12/15/2023', 'Credit memo', '1002', '', '-40.00', '-40.00'], ['Total for Old Harbor Co', '', '', '', '', '0.00', '0.00']]), unpaidBills: csv('Unpaid Bills', ['', 'Date', 'Transaction type', 'Num', 'Due date', 'Amount', 'Open balance']),
}
const banks = []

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
    // The move stays staged, so its month stays open: the first month of the books does not lock over an unsigned opening entry.
    await command('entity.save', { legalName: 'Fixture LLC', entityType: 'single-member-llc', state: 'NY',
      fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2023-12-01' })
    const stage = async source => {
      const move = { files: Object.fromEntries(Object.entries({ ...files, ...source }).map(([key, content]) => [key, { name: key + '.csv', content }])), banks }
      const { fingerprint } = await command('move-in.preview', move)
      return (await command('move-in.commit', { ...move, fingerprint })).job
    }
    const wrong = await stage({ vendors: files.vendors + 'Wrong vendor,\n' })
    await command('move-in.undo', { jobId: wrong.id })
    await stage()
  }
  const { accounts, contacts } = await api('state'), { jobs } = await api('move-in'), open = (await api('move-in/items')).items.find(i => i.number === '1001')
  const acct = Object.fromEntries(accounts.map(a => [a.code, a.id]))
  // The clearing account the first payout opens is not one of the phases' banks.
  const index = accounts.filter(a => a.subtype === 'bank' && a.name !== 'Shop Pay payouts').length
  // Count the phases so far. Each closes its own empty month, never a December, whose close needs year-end reviews.
  const phase = contacts.filter(c => /^Customer \d+$/.test(c.name)).length, month = n => n + Math.floor(n / 11)
  const account = await command('account.save', { code: String(1100 + index), name: 'Checking ' + index, type: 'asset', subtype: 'bank' })
  const bank = await command('bank-account.save', { name: 'Checking ' + index, accountId: account.id,
    institution: 'Test Bank', numberLast4: '1234', openingDate: '2026-08-31', openingBalance: '0' })
  // Keep the empty checklist journey, which reaches January 2025, independent of this supported packet.
  const routinePeriod = new Date(Date.UTC(2025, month(phase + 1), 1)).toISOString().slice(0, 7)
  const document = await command('document.upload', { name: 'contribution-' + index + '.txt', mediaType: 'text/plain',
    base64: Buffer.from('Synthetic equipment contribution ' + index + ', 20.00').toString('base64') })
  const draft = await command('journal.save-draft', { documentId: document.id, date: routinePeriod + '-10',
    memo: 'Equipment contribution', lines: [{ accountId: acct['1500'], debit: '20' }, { accountId: acct['3000'], credit: '20' }] })
  await command('journal.post', { id: draft.id, revision: draft.revision })
  const preparer = await command('agent.create', { name: 'Packet fixture ' + index })
  // A run of more than two minutes meets Pantry's own daily check, whose open flags keep a packet with people.
  // When that check ends between the packet and its approval, Pantry asks to prepare the month again.
  const approvePacket = async () => {
    for (const { id, revision, status } of (await api('continuous-checks')).flags) if (status === 'open')
      await command('continuous-check.dismiss', { id, revision, reason: 'Synthetic records' })
    const prepared = await request(origin + '/api/pantry/agent/month-close', {
      method: 'POST', headers: { origin, authorization: 'Bearer ' + preparer.token, 'content-type': 'application/json' },
      body: JSON.stringify({ period: routinePeriod }),
    })
    if (!prepared.ok) throw new Error('Packet preparation failed with ' + prepared.status)
    const { packet } = await prepared.json()
    await command('proposal.decide', { id: packet.id, revision: packet.revision, delegatePacket: true })
    return packet
  }
  const packet = await approvePacket().catch(error => { if (error.message !== 'command/proposal.decide failed with 409') throw error; return approvePacket() })
  await command('agent.deactivate', { id: preparer.id })
  if (!(await api('state')).bankAccounts.some(b => b.institution === 'Stripe')) await command('stripe.connect', { secretKey: 'synthetic-pantry-1010' })
  const stripe = (await api('state')).bankAccounts.find(b => b.institution === 'Stripe')
  const customer = await command('contact.save', { name: 'Customer ' + index, kind: 'customer', email: 'customer-' + index + '@example.test' })
  const issue = async (creditFor, dueDate) => {
    const draft = await command('invoice.save-draft', {
      customerId: customer.id, issueDate: '2026-10-01', dueDate, ...(creditFor ? { kind: 'credit', creditFor } : {}),
      lines: [{ description: 'Design', quantity: '1', rate: '10', accountId: acct['4000'], taxCode: 'exempt' }],
    })
    await command('invoice.approve', { id: draft.id, revision: draft.revision })
    return command('invoice.issue', { id: draft.id })
  }
  // Credit for work already paid stays with the customer.
  const pay = async (bankAccountId, reference) => {
    const paid = await issue()
    await command('payment.record', { direction: 'received', contactId: customer.id, date: '2026-10-01', amount: '10',
      bankAccountId, reference: reference?.(paid.id), allocations: [{ targetId: paid.id, amount: '10' }] })
    return issue(paid.id)
  }
  const credit = await pay(bank.id), cardCredit = await pay(stripe.id, invoice => 'pi_fixture_1000_' + invoice)
  // Reminders for the mistake are still to come on any day this runs, so recording its delivery asks the owner.
  const sale = await issue(), mistake = await issue(undefined, '2099-12-31'), spare = { credit: (await pay(bank.id)).id, sale: (await issue()).id }
  // An estimate has a PDF for its customer once a person sent it.
  const asked = await command('contact.save', { name: 'Estimate customer ' + index, kind: 'customer', email: 'estimate-' + index + '@example.test' })
  const planned = await command('estimate.save-draft', { customerId: asked.id, issueDate: '2026-10-01', dueDate: '2026-10-31', lines: [{ description: 'Course', quantity: '1', rate: '10', accountId: acct['4000'], taxCode: 'exempt' }] })
  const estimate = await command('estimate.send', { id: planned.id, revision: planned.revision })
  // A payment link sale no invoice started, and the journal somebody typed for it.
  const seen = async () => (await api('connected')).payouts.waiting?.items.map(i => i.id) ?? []
  const before = await seen()
  let found
  while (!found) {
    await command('stripe.events-compare', {})
    found = (await seen()).find(id => !before.includes(id))
    if (!found) await new Promise(done => setTimeout(done, 300))
  }
  const typed = await command('journal.save-draft', { date: '2026-10-05', memo: 'Card sale ' + index, lines: [{ accountId: stripe.account_id, debit: '7' }, { accountId: acct['4000'], credit: '7' }] })
  await command('journal.post', { id: typed.id, revision: typed.revision })
  const cardSale = { item: found, journal: typed.id }
  const period = new Date(Date.UTC(2024, month(phase), 1)).toISOString().slice(0, 7)
  return { values: { books: { move: { files, banks, fingerprint: jobs.find(j => j.state === 'completed').fingerprint, undone: jobs.find(j => j.state === 'undone').id, open: open.id }, bank: bank.id, fee: acct['6400'], expense: acct['6200'], income: acct['4000'], deposits: acct['2300'], customer: customer.id,
    newCode: String(1500 + index), newBank: 'Agent savings ' + index, billReference: 'FIX-' + index,
    order: 'ORDER-' + index, orderPayment: 'pi_fixture' + index, payout: 'po_' + index, payoutSale: 'po_' + index + '_sale', payoutOther: 'po_' + index + '_rent',
    billFile: Buffer.from('Synthetic hosting bill ' + index + ', 8.00').toString('base64'), receiptFile: Buffer.from('Synthetic parking receipt ' + index + ', 1.00').toString('base64'), sale: sale.id, credit: credit.id, cardCredit: cardCredit.id, cardSale, mistake: mistake.id, estimate: estimate.id, spare, period, routinePeriod, packetId: packet.id } } }
}
