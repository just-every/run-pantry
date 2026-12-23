// One quarter for two invented companies outside the US, kept by a signed
// bookkeeper with only the tools: an Irish studio with VAT on the accrual basis
// and an Australian clinic with GST on the cash basis. Then the studio's bills
// go out. A person acts only where `owner` says so. Every expected figure is
// worked out by hand below, never read from Pantry.
import assert from 'node:assert/strict'
import { autonomousPolicy, accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { approvalPolicy, decide, error } from './close-routine.mjs'
import { heldWaits } from './held-waits.mjs'

const relayUrl = 'https://relay.example.test/send'

export async function studio(t, { legalName, currency, taxMethod, timeZone, booksStart = '2026-06-01', ...options }) {
  const installation = await businessInstallation(t, { entry: t.entry, ...options })
  const { h, pair, adopt, mcp } = installation, answers = []
  await pair()
  await adopt(autonomousPolicy())
  let writes = 0
  const ask = async (name, args = {}, token) => { const r = await mcp('tools/call', { name: 'pantry.' + name, arguments: args }, token); answers.push(JSON.stringify(r.value)); return r }
  const read = async (name, args) => {
    const r = await ask(name, args)
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r) ?? r.value.error))
    return r.value.result.structuredContent
  }
  const write = (name, args) => read(name, { ...args, idempotency_key: 'quarter-' + ++writes })
  const refused = async (name, args) => { const refusal = error(await ask(name, { idempotency_key: 'refused-' + ++writes, ...args })); assert.ok(refusal, name); return refusal }
  const company = { legalName, entityType: 'other', currency, fiscalYearStart: 1, taxMethod, booksStart, ...(timeZone ? { timeZone } : {}) }
  assert.equal((await write('company.record', company)).timeZone, timeZone ?? 'America/New_York')
  assert.equal((await refused('company.record', { ...company, timeZone: 'Asia/Tokyo' })).code, 'books_conflict')
  await write('chart.start')
  const acct = Object.fromEntries((await read('books.inspect')).accounts.map(a => [a.code, a.id]))
  const bank = await write('bank_account.record', { name: 'Current account', institution: 'Synthetic Bank', accountId: acct['1000'], numberLast4: '1234', openingDate: booksStart, openingBalance: '0' })
  const contact = async (kind, name) => (await write('contact.record', { kind, name, ...(kind === 'customer' ? { email: name.toLowerCase().replaceAll(' ', '.') + '@customer.example' } : {}) })).id
  const sell = (customerId, issueDate, ...lines) => write('invoice.issue', { customerId, issueDate, lines: lines.map(([description, rate, taxCode]) => ({ description, rate, taxCode, accountId: acct['4000'] })) })
  const buy = (supplier, reference, billDate, ...lines) => write('bill.record', { supplier, reference, billDate, lines: lines.map(([description, amount, taxCode, tax]) => ({ description, amount, accountId: acct['6300'], ...(taxCode ? { taxCode } : {}), ...(tax ? { tax } : {}) })) })
  const paidBy = (invoice, date, amount) => write('receipt.record', { invoiceId: invoice.id, bankAccountId: bank.id, date, amount, reference: 'IN ' + invoice.number + ' ' + date })
  const paid = (bill, date, amount) => write('bill.payment.record', { billId: bill.id, bankAccountId: bank.id, date, amount, reference: 'OUT ' + date + ' ' + amount })
  return { ...installation, h, answers, ask, read, write, refused, acct, bank, contact, sell, buy, paidBy, paid }
}

const quarter = { from: '2026-07-01', to: '2026-09-30' }
const totals = r => [r.taxOnSales, r.reverseChargeDue, r.taxOnPurchases, r.owed]
const code = (r, id) => { const c = r.codes.find(x => x.id === id); return [c.sales.net, c.sales.tax, c.purchases.net, c.purchases.tax] }

export async function irishQuarter(t) {
  const { h, read, write, refused, acct, contact, sell, buy, paidBy, paid } = await studio(t, { legalName: 'Dockside Studio Ltd', currency: 'EUR', taxMethod: 'accrual' })
  assert.match((await read('tax.inspect', quarter)).next, /pantry\.tax\.code\.record/)
  const vat = (name, treatment, rate) => write('tax.code.record', { name, country: 'IE', taxName: 'VAT', treatment, ...(rate ? { rate } : {}) })
  const [standard, reduced, zero, exempt, reverse] = [(await vat('VAT 23%', 'standard', '23')).id, (await vat('VAT 13.5%', 'reduced', '13.5')).id, (await vat('VAT zero', 'zero')).id, (await vat('VAT exempt', 'exempt')).id, (await vat('Reverse charge 23%', 'reverse-charge', '23')).id]
  assert.deepEqual(await vat('VAT 23%', 'standard', '23'), { id: standard, existing: true })
  assert.equal((await refused('tax.code.record', { name: 'VAT nothing', country: 'IE', taxName: 'VAT', treatment: 'standard' })).code, 'invalid_record')
  const listed = (await read('books.inspect')).taxCodes.find(c => c.id === reverse)
  assert.deepEqual([listed.country, listed.tax_name, listed.treatment, listed.rate_milli_percent, listed.reverse_rate_milli_percent], ['IE', 'VAT', 'reverse-charge', 0, 23000])

  const liffey = await contact('customer', 'Liffey Books'), berlin = await contact('customer', 'Berlin Verlag')
  await contact('vendor', 'Paper Co'); await contact('vendor', 'Cloud GmbH')
  // Sales: 1000.00 at 23% is 230.00. 480.50 at 13.5% is 64.8675, so 64.87.
  const design = await sell(liffey, '2026-07-10', ['Design', '1000', standard])
  assert.equal(design.total, 123000)
  await sell(liffey, '2026-08-05', ['Repairs to prints', '480.50', reduced], ['Children’s books', '300', zero])
  assert.equal((await sell(berlin, '2026-08-20', ['Illustration', '2000', reverse])).total, 200000)
  await sell(liffey, '2026-09-01', ['Teaching', '250', exempt])
  await write('credit.issue', { invoiceId: design.id, date: '2026-09-15', reason: 'One page dropped', lines: [{ description: 'Design', rate: '100', accountId: acct['4000'], taxCode: standard }] })
  await sell(liffey, '2026-10-01', ['Next quarter', '500', standard])
  // Purchases: 200.00 at 23% is 46.00. A reverse charge on 90.00 is 20.70 due and 20.70 back.
  // 75.00 at 13.5% is 10.13, but the supplier printed 10.12. 33.33 at 23% is 7.67.
  const paper = await buy('Paper Co', 'P-1', '2026-07-12', ['Paper', '200', standard])
  assert.deepEqual([paper.status, paper.total], ['posted', 24600])
  assert.equal((await buy('Cloud GmbH', 'C-1', '2026-08-01', ['Software', '90', reverse])).total, 9000)
  assert.equal((await buy('Paper Co', 'P-2', '2026-08-15', ['Framing', '75', reduced, '10.12'], ['Card', '33.33', standard])).total, 7500 + 1012 + 3333 + 767)
  await buy('Paper Co', 'P-3', '2026-09-02', ['Insurance', '120', exempt])
  await buy('Paper Co', 'P-4', '2026-09-05', ['Stamps', '15'])
  const wrong = await refused('bill.record', { supplier: 'Paper Co', reference: 'P-5', billDate: '2026-09-06', lines: [{ accountId: acct['6300'], amount: '100', description: 'Ink', taxCode: standard, tax: '13.50' }] })
  assert.match(wrong.next, /before tax/)
  // A bill entered wrongly and reversed in the quarter leaves nothing behind.
  const twice = await buy('Paper Co', 'P-6', '2026-09-07', ['Ink', '40', standard])
  await write('payable.reverse', { kind: 'bill', id: twice.id, date: '2026-09-07', reason: 'Entered twice' })
  // The studio pays last quarter's 50.00 to the tax office from money already in the bank.
  await write('journal.record', { date: '2026-06-30', memo: 'Opening VAT and cash', lines: [{ accountId: acct['1000'], debit: '50' }, { accountId: acct['2200'], credit: '50' }] })
  await write('journal.record', { date: '2026-07-23', memo: 'VAT paid for the second quarter', lines: [{ accountId: acct['2200'], debit: '50' }, { accountId: acct['1000'], credit: '50' }] })

  // 230.00 + 64.87 - 23.00 = 271.87 on sales. 46.00 + 20.70 + 10.12 + 7.67 = 84.49 on purchases.
  const owed = await read('tax.inspect', quarter)
  assert.deepEqual([owed.currency, owed.basis, totals(owed)], ['EUR', { sales: 'accrual', purchases: 'accrual' }, [27187, 2070, 8449, 20808]])
  assert.deepEqual(code(owed, standard), [90000, 20700, 23333, 5367])
  assert.deepEqual(code(owed, reduced), [48050, 6487, 7500, 1012])
  assert.deepEqual([code(owed, zero), code(owed, exempt), code(owed, reverse)], [[30000, 0, 0, 0], [25000, 0, 12000, 0], [200000, 0, 9000, 2070]])
  assert.deepEqual(owed.withoutCode.bills.map(b => [b.number, b.amount]), [['P-4', 1500]])
  const sum = (side, figure) => owed.entries.filter(e => e.side === side).reduce((n, e) => n + e[figure], 0)
  assert.deepEqual([sum('sales', 'tax'), sum('purchases', 'tax')], [27187, 8449])
  assert.ok(owed.entries.every(e => e.record.number && e.date >= quarter.from && e.date <= quarter.to))
  const [account] = owed.ledger.accounts
  assert.deepEqual([owed.ledger.ties, account.opening, account.figures, account.other, account.closing], [true, 5000, 20808, -5000, 20808])
  assert.ok(owed.restsOn.some(line => /not a tax return/.test(line)))

  // Moneys received: 553.50 of the 1107.00 left on the design invoice is 450.00 plus 103.50.
  // Purchases still count when billed, so 103.50 + 20.70 - 84.49 = 39.71.
  await paidBy(design, '2026-09-20', '553.50')
  await paidBy(design, '2026-10-05', '553.50')
  assert.deepEqual(totals(await read('tax.inspect', { ...quarter, basis: 'cash', purchasesBasis: 'accrual' })), [10350, 2070, 8449, 3971])
  // Paid basis on both sides, with only the paper bill paid: 103.50 - 46.00.
  await paid(paper, '2026-09-21', '246')
  const cash = await read('tax.inspect', { ...quarter, basis: 'cash' })
  assert.deepEqual([totals(cash), cash.ledger.ties], [[10350, 0, 4600, 5750], true])

  // The owner reads the same figures and keeps the codes. The invoice names the tax.
  assert.equal((await h.view('tax-owed?from=2026-07-01&to=2026-09-30')).owed, 20808)
  const sold = await h.view('reports/sales-tax?from=2026-07-01&to=2026-09-30&basis=accrual')
  assert.deepEqual([sold.states.map(s => s.state), sold.totals.owed, sold.ledger.ties], [['VAT IE'], 27187, true])
  const { document } = JSON.parse(JSON.stringify(await h.db.prepare("SELECT document FROM pt_invoice_documents WHERE invoice_id=?").bind(design.id).first()))
  assert.ok(JSON.parse(document).totals.some(([label]) => label === 'VAT'))
}

export async function australianQuarter(t) {
  const { h, read, write, acct, contact, sell, buy, paidBy, paid } = await studio(t, { legalName: 'Banksia Clinic Pty Ltd', currency: 'AUD', taxMethod: 'cash', timeZone: 'Australia/Sydney' })
  const { timeZone, today } = await read('books.inspect')
  assert.equal(timeZone, 'Australia/Sydney')
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/)
  const gst = (await write('tax.code.record', { name: 'GST 10%', country: 'AU', taxName: 'GST', treatment: 'standard', rate: '10' })).id
  const free = (await write('tax.code.record', { name: 'GST-free', country: 'AU', taxName: 'GST', treatment: 'zero' })).id
  const patient = await contact('customer', 'Harbour Insurer')
  await contact('vendor', 'Medical Supplies'); await contact('vendor', 'Landlord')
  // Sales paid in the quarter: 800.00 GST-free, half of 330.00 plus 33.00, and 99.99 plus 10.00.
  await paidBy(await sell(patient, '2026-07-03', ['Consultations', '800', free]), '2026-07-20', '800')
  const report = await sell(patient, '2026-07-08', ['Medical report', '330', gst])
  await paidBy(report, '2026-08-01', '181.50')
  // An Australian customer reclaims the GST only from a document that says it is a tax invoice. A GST-free sale charges none.
  const titles = (await h.db.prepare("SELECT i.number, json_extract(d.document, '$.title') AS title FROM pt_invoice_documents d JOIN pt_invoices i ON i.id = d.invoice_id ORDER BY i.number").all()).results
  assert.deepEqual(titles.map(d => d.title), [`Invoice ${titles[0].number}`, `Tax invoice ${report.number}`])
  await paidBy(await sell(patient, '2026-08-10', ['Braces', '99.99', gst]), '2026-08-12', '109.99')
  // Purchases paid in the quarter: 440.00 plus 44.00, half of 1500.00 plus 150.00, and 60.00 GST-free.
  await paid(await buy('Medical Supplies', 'M-1', '2026-07-05', ['Dressings', '440', gst]), '2026-07-30', '484')
  await paid(await buy('Landlord', 'L-1', '2026-08-03', ['Rooms', '1500', gst]), '2026-09-01', '825')
  await paid(await buy('Medical Supplies', 'M-2', '2026-09-10', ['Medicines', '60', free]), '2026-09-15', '60')
  await buy('Medical Supplies', 'M-3', '2026-09-28', ['Couch', '2000', gst])
  await paidBy(report, '2026-10-02', '181.50')

  // 16.50 + 10.00 on sales less 44.00 + 75.00 on purchases: the tax office owes 92.50.
  const owed = await read('tax.inspect', quarter)
  assert.deepEqual([owed.currency, owed.basis.sales, totals(owed), owed.ledger.ties], ['AUD', 'cash', [2650, 0, 11900, -9250], true])
  assert.deepEqual([code(owed, gst), code(owed, free)], [[26499, 2650, 119000, 11900], [80000, 0, 6000, 0]])
  // Billed instead of paid: 33.00 + 10.00 less 44.00 + 150.00 + 200.00.
  const accrual = await read('tax.inspect', { ...quarter, basis: 'accrual' })
  assert.deepEqual([totals(accrual), accrual.ledger.ties], [[4300, 0, 39400, -35100], true])
  // While no basis is declared the answer is on the accrual basis and says so. A basis given is a choice and needs no such word.
  const undecided = /declared no tax basis.*basis cash/
  await h.db.prepare("UPDATE pt_entity SET tax_method = 'undeclared'").run()
  const open = await read('tax.inspect', quarter)
  assert.deepEqual([totals(open), undecided.test(open.next)], [totals(accrual), true])
  assert.doesNotMatch((await read('tax.inspect', { ...quarter, basis: 'cash' })).next ?? '', undecided)
  await h.db.prepare("UPDATE pt_entity SET tax_method = 'cash'").run()

  // A credit with GST in it is the adjustment note the customer's own return needs.
  await write('credit.issue', { invoiceId: report.id, date: '2026-10-05', reason: 'Two pages left out', lines: [{ description: 'Medical report', rate: '100', accountId: acct['4000'], taxCode: gst }] })
  const credit = await h.db.prepare("SELECT i.number, json_extract(d.document, '$.title') AS title FROM pt_invoice_documents d JOIN pt_invoices i ON i.id = d.invoice_id WHERE i.kind = 'credit'").first()
  assert.equal(credit.title, `Adjustment note ${credit.number}`)
}

/** New Zealand's 15%, with no US state anywhere: 400.00 billed with 60.00, 120.00 bought with 18.00. */
export async function newZealandQuarter(t) {
  const { h, read, write, contact, sell, buy } = await studio(t, { legalName: 'Kauri Tours Ltd', currency: 'NZD', taxMethod: 'accrual', timeZone: 'Pacific/Auckland' })
  const gst = (await write('tax.code.record', { name: 'GST 15%', country: 'NZ', taxName: 'GST', treatment: 'standard', rate: '15' })).id
  // The helper hears that the invoice lacks the company's own number while the owner can still add it.
  const prints = async () => (await read('books.inspect')).invoicePrints
  const before = await prints()
  assert.deepEqual([before.ownAddress, before.otherFields], [false, []])
  assert.match(before.next, /cannot gain them later/)
  const [template] = (await h.view('invoice-documents')).templates
  await h.command('invoice-template.save', { ...template, address: '4 Totara Lane, Nelson', fields: [{ key: 'gst_number', label: 'GST number', defaultValue: 'NOT-A-REAL-NUMBER' }, { key: 'po', label: 'Your order', defaultValue: '' }], logoBase64: undefined })
  assert.deepEqual(await prints(), { ownAddress: true, howToPay: false, otherFields: ['GST number'], footer: false })
  await contact('vendor', 'Fuel Stop')
  assert.equal((await sell(await contact('customer', 'Harbour School'), '2026-07-08', ['Day tour', '400', gst])).total, 46000)
  const fuel = await buy('Fuel Stop', 'F-1', '2026-07-09', ['Diesel', '120', gst])
  assert.deepEqual([fuel.status, fuel.total], ['posted', 13800])
  const owed = await read('tax.inspect', quarter)
  assert.deepEqual([owed.currency, totals(owed), code(owed, gst), owed.ledger.ties], ['NZD', [6000, 0, 1800, 4200], [40000, 6000, 12000, 1800], true])
  // The owner can save one in Pantry without a state as well.
  const saved = await h.command('tax-code.save', { name: 'GST zero', country: 'NZ', taxName: 'GST', treatment: 'zero' })
  assert.deepEqual([saved.country, saved.state, saved.rate_milli_percent], ['NZ', '', 0])
}

/** Every way a customer email can end, with the relay faked only at the network edge. */
export async function invoiceSending(t) {
  let answer
  const relayed = []
  const { h, company, pair, adopt, answers, ask, read, write, refused, acct, contact, sell } = await studio(t, { legalName: 'Dockside Studio Ltd', currency: 'EUR', taxMethod: 'accrual',
    bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relayUrl },
    async outbound(request) { assert.equal(request.url, relayUrl); relayed.push(await request.json()); return answer() } })
  const accept = () => Response.json({ messageId: '<one@relay.example.test>' }, { status: 202 })
  const forbid = (code, reason) => () => Response.json({ code, ...(reason ? { reason } : {}) }, { status: 403 })
  const invoice = async name => sell(await contact('customer', name), '2026-07-10', ['Design', '100', 'exempt'])
  const send = (sale, key) => read('invoice.send', { invoiceId: sale.id, idempotency_key: key })
  const only = r => { assert.equal(r.deliveries.length, 1); return r.deliveries[0] }

  // The owner has not turned mail on. The invoice stays unsent and goes once they do.
  const first = await invoice('Liffey Books')
  answer = forbid('business_mail_recipient_forbidden', 'outside_mail_off')
  const off = await send(first, 'off')
  assert.deepEqual([off.accepted, only(off).status, only(off).code, only(off).reason], [0, 'not_sent', 'business_mail_recipient_forbidden', 'outside_mail_off'])
  assert.match(only(off).next, /turn on mail to customers/)
  answer = accept
  const sent = await send(first, 'on')
  assert.deepEqual([sent.number, sent.recipients, sent.accepted, sent.deliveries], [first.number, 1, 1, [{ recipient: 1, status: 'accepted' }]])
  assert.deepEqual(await send(first, 'on'), sent)
  assert.equal((await refused('invoice.send', { invoiceId: first.id })).code, 'invoice_already_sent')
  assert.equal(relayed.length, 2)
  assert.equal(relayed[1].to, 'liffey.books@customer.example')
  assert.equal(Object.hasOwn(relayed[1], 'kind'), false)
  assert.equal((await read('investigation.inspect', { period: '2026-07', asOf: '2026-07-31' })).sales.find(s => s.id === first.id).sent, true)

  // The answer is lost. The customer may have the invoice, so nothing sends it again.
  const lost = await invoice('Quay Gallery')
  answer = () => new Response('', { status: 502 })
  assert.equal(only(await send(lost, 'lost')).status, 'unknown')
  answer = accept
  const early = await invoice('Early Riser')
  await h.restart()
  // The first request a fresh Worker serves is this one, and the customer still reads the right currency.
  assert.equal(only(await send(early, 'early')).status, 'accepted')
  assert.match(relayed.pop().subject, /: €100\.00 due /)
  assert.equal(only(await send(lost, 'lost')).status, 'unknown')
  assert.equal((await refused('invoice.send', { invoiceId: lost.id })).code, 'delivery_unknown')
  assert.equal(relayed.length, 3)

  // Two people said stop. No later invoice asks the relay again, whoever sends it.
  for (const [name, code] of [['Opted Out', 'business_mail_recipient_opted_out'], ['Did Not Ask', 'business_mail_recipient_did_not_ask']]) {
    const sale = await invoice(name), before = relayed.length
    answer = forbid(code)
    assert.equal(only(await send(sale, code)).code, code)
    answer = accept
    const again = await refused('invoice.send', { invoiceId: (await invoice(name)).id })
    assert.equal(again.code, code)
    assert.match(again.next, /(Never|Do not) write to this person again/)
    const { deliveries } = await h.command('invoice.send', { id: sale.id })
    assert.deepEqual([deliveries[0].status, deliveries[0].detail, relayed.length], ['failed', code, before + 1])
  }
  // The owner can fix a reply address. A name Pantry does not know stays readable.
  for (const code of ['business_mail_reply_address_forbidden', 'business_mail_something_new']) {
    const sale = await invoice(code.endsWith('new') ? 'New Rule' : 'Reply Address')
    answer = forbid(code)
    assert.equal(only(await send(sale, code)).code, code)
    answer = accept
    assert.equal((await send(sale, code + '-again')).accepted, 1)
  }

  // Policy, the grant, Pause and Stop all come before the relay.
  const held = await invoice('Held Customer'), count = relayed.length
  await adopt(approvalPolicy())
  const args = { invoiceId: held.id, idempotency_key: 'held' }, waiting = await ask('invoice.send', args)
  assert.equal(error(waiting).code, 'approval_required')
  assert.equal(relayed.length, count)
  assert.equal((await decide(h, waiting, 'approve')).state, 'executed')
  assert.equal(relayed.length, count + 1)
  await adopt(autonomousPolicy())
  assert.equal(only(await send(held, 'held')).status, 'accepted')
  const more = await invoice('Later Customer'), narrow = await accessToken(company, { scope: 'invoices:issue' })
  assert.equal((await ask('invoice.send', { invoiceId: more.id, idempotency_key: 'narrow' }, narrow)).status, 403)
  await adopt({ ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'no-mail', class: 'external', do: 'blocked' }] })
  await refused('invoice.send', { invoiceId: more.id })
  await adopt(autonomousPolicy(), { paused: true })
  assert.equal((await refused('invoice.send', { invoiceId: more.id })).code, 'agents_paused')
  await adopt(autonomousPolicy())
  await pair(true)
  assert.equal((await ask('invoice.send', { invoiceId: more.id, idempotency_key: 'stopped' })).status, 401)
  assert.equal(relayed.length, count + 1)
  assert.ok(answers.every(a => !a.includes('@customer.example')), 'no customer address reaches the agent')

  // Held for the owner, an invoice still goes once, and a shop's sale is still booked once, when the yes
  // comes late. Neither happens after its wait. This needs the source entry's test clock, on a company of its own.
  const outbox = []
  const later = await studio({ after: cleanup => t.after(cleanup) }, { legalName: 'Dockside Studio Ltd', currency: 'EUR', taxMethod: 'accrual',
    bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relayUrl },
    async outbound(request) { outbox.push(await request.json()); return accept() } })
  await heldWaits(later, outbox)
}
