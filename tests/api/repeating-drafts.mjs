// An invented cleaning company has just left its old books. Its signed bookkeeper
// sets up what repeats, as drafts only, puts a receipt with a cost already
// booked, and hears that a customer who has paid would still be reminded.
import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { error } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const today = () => new Date().toISOString().slice(0, 10)
const daysFrom = n => new Date(Date.parse(today()) + n * 86400000).toISOString().slice(0, 10)

export async function repeatingDrafts(t) {
  const { h, company, ask, read, write, refused, acct, bank, contact } = await studio(t, { legalName: 'Brightwater Cleaning Ltd', currency: 'EUR', taxMethod: 'accrual', timeZone: 'UTC' })
  const customer = await contact('customer', 'Harbour Clinic')
  await contact('vendor', 'Quay Storage')
  const count = async table => (await h.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n
  const weekly = { customerId: customer, firstDate: today(), every: 2, unit: 'week', termsDays: 14, lines: [{ description: 'Office cleaning', accountId: acct['4000'], amount: '120', quantity: '2', taxCode: 'exempt' }] }
  const store = { supplier: 'quay storage', name: 'Storage room', firstDate: today(), lastDate: daysFrom(400), unit: 'month', lines: [{ description: 'Storage room', accountId: acct['6100'], amount: '85.50' }] }

  // A grant for bills or invoices does not carry it. A date gone by, both kinds at once and a missing tax decision are refused with the way on.
  assert.equal((await ask('recurring.record', { ...weekly, idempotency_key: 'narrow' }, await accessToken(company, { scope: 'invoices:issue bills:record' }))).status, 403)
  const passed = await refused('recurring.record', { ...weekly, firstDate: daysFrom(-1) })
  assert.deepEqual([passed.code, /pantry\.invoice\.issue/.test(passed.next)], ['date_passed', true])
  assert.equal((await refused('recurring.record', { ...weekly, supplier: 'Quay Storage' })).code, 'invalid_record')
  assert.match((await refused('recurring.record', { ...weekly, lines: [{ ...weekly.lines[0], taxCode: undefined }] })).next, /exempt/)
  assert.equal((await refused('recurring.record', { ...store, supplier: 'Nobody' })).code, 'supplier_unavailable')
  assert.deepEqual([await count('pt_recurring'), await count('pt_recurring_bills')], [0, 0])

  const invoices = await write('recurring.record', weekly), bills = await write('recurring.record', store)
  assert.deepEqual([invoices.kind, invoices.nextDate, invoices.total, invoices.creates], ['invoice', today(), 24000, 'drafts'])
  assert.deepEqual([bills.kind, bills.name, bills.nextDate, bills.total, bills.creates], ['bill', 'Storage room', today(), 8550, 'drafts'])
  // Set up again under a new key, it would bill the customer twice. The refusal names the page a person finds each one on.
  for (const [again, place] of [[weekly, /under Recurring\./], [{ ...store, name: 'Store' }, /under Bills, in Recurring bills\./]]) {
    const held = await refused('recurring.record', again)
    assert.equal(held.code, 'already_recorded'); assert.match(held.next, place)
  }

  // The same work in other words is a schedule of its own. The answer names the one that runs already, so nobody is billed twice unseen.
  assert.equal(invoices.alsoRepeats, undefined)
  const other = await write('recurring.record', { ...weekly, firstDate: daysFrom(21), every: 3, lines: [{ ...weekly.lines[0], description: 'Cleaning the office' }] })
  assert.deepEqual(other.alsoRepeats.map(o => [o.id, o.every, o.unit, o.nextDate, o.status, o.beforeTax]), [[invoices.id, 2, 'week', today(), 'active', 24000]])
  assert.match(other.next, /end the old one/)

  // The cash forecast takes a repeating bill at what will be paid: with the supplier's tax, without a reverse charge.
  const code = async (name, treatment) => (await write('tax.code.record', { name, country: 'IE', taxName: 'VAT', treatment, rate: '20' })).id
  for (const [name, taxCode] of [['Van hire', await code('VAT 20%', 'standard')], ['Software', await code('Reverse 20%', 'reverse-charge')]])
    await write('recurring.record', { supplier: 'Quay Storage', name, firstDate: daysFrom(5), lastDate: daysFrom(5), unit: 'month', lines: [{ description: name, accountId: acct['6100'], amount: '100', taxCode }] })
  const forecast = (await h.view('cash-planner?asOf=' + today())).weeks.flatMap(w => w.items).filter(i => i.kind === 'recurring-bill' && Math.abs(i.amount) !== 8550)
  assert.deepEqual(forecast.map(i => i.amount).sort((a, b) => a - b), [-12000, -10000])

  // The day comes. Each is a draft: nothing is posted, sent or numbered as issued.
  const entries = await count('pt_journal_entries'), mails = h.mail.length
  await h.cron()
  await h.cron()
  const drafts = async () => [(await h.db.prepare('SELECT status, total_cents, issue_date FROM pt_invoices').all()).results, (await h.db.prepare('SELECT status, total_cents, bill_date FROM pt_bills').all()).results]
  assert.deepEqual(await drafts(), [[{ status: 'draft', total_cents: 24000, issue_date: today() }], [{ status: 'draft', total_cents: 8550, bill_date: today() }]])
  assert.deepEqual([await count('pt_journal_entries'), h.mail.length], [entries, mails])

  // A cost booked without its receipt takes one later. The entry stays as it was, and its month must be open.
  const cost = await write('journal.record', { date: '2026-07-06', memo: 'Ladder', lines: [{ accountId: acct['6300'], debit: '240' }, { accountId: acct['1000'], credit: '240' }] })
  const missing = async () => (await h.view('close/2026-07')).receipts.missing.map(e => e.id), entry = () => h.db.prepare('SELECT * FROM pt_journal_entries WHERE id = ?').bind(cost.id).first()
  assert.deepEqual(await missing(), [cost.id])
  const before = await entry(), receipt = { journalId: cost.id, fileName: 'ladder.txt', mediaType: 'text/plain', base64: btoa('Ladder 240.00, 6 July') }
  assert.equal(error(await ask('journal.document', { ...receipt, idempotency_key: 'none', journalId: 'nothing' })).code, 'record_unavailable')
  assert.equal((await write('journal.document', receipt)).evidence, 'attached')
  assert.deepEqual([await missing(), await entry()], [[], before])
  assert.equal((await write('journal.document', receipt)).evidence, 'duplicate')
  const bill = await write('bill.record', { supplier: 'Quay Storage', reference: 'Q-1', billDate: '2026-07-07', lines: [{ description: 'Boxes', amount: '20', accountId: acct['6300'] }] })
  const booked = await h.db.prepare('SELECT journal_id FROM pt_bills WHERE id = ?').bind(bill.id).first('journal_id')
  assert.match((await refused('journal.document', { ...receipt, journalId: booked })).next, /pantry\.bill\.document/)

  // An invoice falls due tomorrow and the bank's file is a week old. The agent hears it before the reminder goes, not after.
  await h.command('sending.save', { revision: (await h.view('invoicing')).sending.revision, remindersOn: true, reminderDays: '1', timeZone: 'UTC' })
  const reminders = async () => (await read('receivables.aging', { asOf: today() })).reminders.next
  const sale = await write('invoice.issue', { customerId: customer, issueDate: daysFrom(-20), dueDate: today(), lines: [{ description: 'Windows', rate: '60', taxCode: 'exempt', accountId: acct['4000'] }] })
  await write('invoice.delivered', { invoiceId: sale.id, date: daysFrom(-19), how: 'By post' })
  assert.match(await reminders(), new RegExp(`from ${daysFrom(1)}\\. Pantry holds no bank statement.*pantry\\.statement\\.import`))
  await write('statement.import', { bankAccountId: bank.id, fileName: 'week.csv', confirmLast4: '1234', start: daysFrom(-14), end: daysFrom(-7), opening: '0', closing: '5', content: `Date,Description,Amount\n${daysFrom(-9)},Interest,5.00\n` })
  assert.match(await reminders(), new RegExp(`end on ${daysFrom(-7)}, so a customer who paid after that is still reminded`))
  // A bank connection that synced within the day needs no such word. One that stopped does.
  const synced = async hours => {
    const at = new Date(Date.now() - hours * 3600000).toISOString()
    await h.db.prepare("INSERT OR REPLACE INTO pt_feed_items (id,provider,item_id,institution_name,access_token,status,sync_due_at,connected_by,connected_at,revision) VALUES ('feed','plaid','feed','Synthetic Bank','sealed','active','2099-01-01','owner',?1,'one')").bind(at).run()
    await h.db.prepare("INSERT OR REPLACE INTO pt_feed_accounts (id,item_id,provider_account_id,name,bank_account_id,last_synced_at,revision) VALUES ('fed','feed','fed','Current account',?1,?2,'one')").bind(bank.id, at).run()
    return reminders()
  }
  assert.match(await synced(50), /is still reminded/)
  assert.equal(await synced(1), null)
  await h.db.batch(['pt_feed_accounts', 'pt_feed_items'].map(table => h.db.prepare(`DELETE FROM ${table}`)))
  await write('receipt.record', { invoiceId: sale.id, bankAccountId: bank.id, date: today(), amount: '60', reference: 'Harbour Clinic' })
  assert.equal(await reminders(), null)
}
