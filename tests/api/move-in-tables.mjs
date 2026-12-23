// A signed bookkeeper brings an invented UK company in from a product Pantry has
// no kit for: its lists, written as tables, and one bank statement that ends on
// the last day of the old books. Every expected figure is worked out by hand.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const csv = rows => rows.map(r => r.join(',')).join('\n') + '\n'
const last = '2026-10-31'

export const tables = {
  accounts: csv([['name', 'code', 'type', 'subtype'], ['Current account', '1000', 'asset', 'bank'], ['Trade debtors', '1200', 'asset', 'receivable'], ['Trade creditors', '2000', 'liability', 'payable'], ['VAT owed', '2200', 'liability', 'tax'],
    ['Profit brought forward', '3000', 'equity', 'retained'], ['Sales', '4000', 'income', 'other'], ['Bank charges', '6400', 'expense', 'other'], ['Exchange differences', '4950', 'income', 'other']]),
  customers: csv([['name', 'email', 'termsDays', 'address'], ['Harbour Press Ltd', 'harbour@example.test', '30', '"3 Quay Street, Hull, HU1 0AA"'], ['Quiet Friend LLP', 'quiet@example.test', '30', '']]),
  vendors: csv([['name', 'address'], ['Ledger & Co', '9 Column Road']]),
  openInvoices: csv([['number', 'party', 'date', 'due', 'open', 'original', 'account', 'taxDecision'], ['0000412', 'Harbour Press Ltd', '2026-10-12', '2026-11-11', '1440.00', '1440.00', 'Trade debtors', 'included'], ['0000398', 'Quiet Friend LLP', '2026-08-14', '2026-09-13', '360.00', '600.00', 'Trade debtors', 'included']]),
  unpaidBills: csv([['number', 'party', 'date', 'due', 'open', 'original', 'account', 'taxDecision'], ['7714', 'Ledger & Co', '2026-10-30', '2026-11-29', '300.00', '300.00', 'Trade creditors', 'included']]),
  // Bank 8,215.40 + debtors 1,800.00 = creditors 300.00 + VAT 512.40 + brought forward 9,203.00.
  trialBalance: csv([['account', 'debit', 'credit'], ['Current account', '8215.40', ''], ['Trade debtors', '1800.00', ''], ['Trade creditors', '', '300.00'], ['VAT owed', '', '512.40'], ['Profit brought forward', '', '9203.00']]),
}
// The statement ends on the last day and does not show a card payment of the day before.
const bank = { account: 'Current account', institution: 'Synthetic Bank', last4: '3302', statementDate: last, statementBalance: '8405.40', outstanding: [{ date: '2026-10-30', amount: '-190.00', name: 'Membership' }] }

export async function tablesDoor(t) {
  const installation = await businessInstallation(t, { entry: t.entry })
  await installation.pair()
  await installation.adopt(autonomousPolicy())
  let writes = 0
  const ask = (name, args = {}) => installation.mcp('tools/call', { name: 'pantry.' + name, arguments: args })
  const read = async (name, args) => {
    const r = await ask(name, args)
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const write = (name, args) => read(name, { ...args, idempotency_key: 'tables-' + ++writes })
  const refused = async (name, args) => { const refusal = error(await ask(name, { ...args, idempotency_key: 'tables-' + ++writes })); assert.ok(refusal, name + ' was not refused'); return refusal }
  const untilDone = async (name, state, id) => { let r = await write(name, { id }); while (r.next.startsWith('Call ')) r = await write(name, { id }); assert.equal(r.state, state); return r }
  await write('company.record', { legalName: 'Invented Words Ltd', entityType: 'other', currency: 'GBP', fiscalYearStart: 4, taxMethod: 'accrual', booksStart: last, timeZone: 'Europe/London' })
  const signOff = async () => { const [cut] = (await installation.h.view('move-in')).cutovers; await installation.h.command('move-in.accept', { id: cut.id, revision: cut.revision }) }
  const bring = async (files, more = {}) => {
    const move = { source: 'spreadsheet', cutoverDate: last, files, banks: [bank], stop: ['Quiet Friend LLP'], ...more }, preview = await read('move_in.preview', move)
    assert.deepEqual([preview.ready, preview.problem, preview.refused, preview.checks?.filter(c => !c.ok)], [true, undefined, [], []])
    const staged = await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })
    await untilDone('move_in.continue', 'completed', staged.id)
    return { preview, staged, move }
  }
  return { ...installation, ask, read, write, refused, untilDone, signOff, bring }
}

export async function moveInTables(t) {
  const { h, read, write, untilDone, signOff, bring } = await tablesDoor(t)
  assert.match((await read('move_in.preview', { source: 'spreadsheet', files: tables, banks: [bank], stop: [] })).problem, /Give cutoverDate/)
  const { preview, staged, move } = await bring(tables)
  assert.match(preview.notImported[0].why, /time not billed yet.*stay in the old product/)

  const undated = await read('move_in.preview', { ...move, banks: [{ ...move.banks[0], statementDate: undefined }] })
  assert.deepEqual([undated.ready, undated.refused[0].reason], [false, 'Current account: give the date of the last reconciled statement with the items it does not show'])

  // 05/10/2026 is October in Bristol and May in Boston. Nobody guesses, for an item to clear or an open invoice.
  const typed = { ...move, files: Object.fromEntries(Object.entries(tables).map(([name, content]) => [name, { name: name + '.csv', content }])), banks: [{ ...bank, outstanding: '05/10/2026, Membership, -£190.00' }] }
  const slashed = await h.command('move-in.preview', typed)
  assert.match(JSON.stringify(slashed.refused), /can be read two ways. Write it as YYYY-MM-DD/)
  const listed = await read('move_in.preview', { ...move, files: { ...tables, openInvoices: tables.openInvoices.replace(/\d{4}-\d{2}-\d{2}/, '05/10/2026') } })
  assert.ok(listed.refused.some(r => /can be read two ways/.test(r.reason)), JSON.stringify(listed.refused))

  // Taken out again, nothing is left, and the same tables go in a second time.
  await untilDone('move_in.undo', 'undone', staged.id)
  for (const table of ['pt_accounts', 'pt_contacts', 'pt_invoices', 'pt_bills', 'pt_bank_accounts', 'pt_journal_entries']) assert.equal((await h.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n, 0, table)
  await untilDone('move_in.continue', 'completed', (await write('move_in.stage', { ...move, fingerprint: (await read('move_in.preview', move)).fingerprint })).id)
  // Terms are corrected with a list that has no address column. The address stays.
  const corrected = { source: 'spreadsheet', cutoverDate: last, files: { customers: { name: 'customers.csv', content: csv([['name', 'termsDays'], ['Harbour Press Ltd', '14']]) } } }
  let { job } = await h.command('move-in.commit', { ...corrected, fingerprint: (await h.command('move-in.preview', corrected)).fingerprint })
  for (let turn = 0; job.state !== 'completed' && turn < 20; turn++) ({ job } = await h.command('move-in.continue', { jobId: job.id }))
  await signOff()

  const arrived = await read('move_in.inspect')
  assert.deepEqual([arrived.status, arrived.receivables.net, arrived.payables.net, arrived.remindersOff], ['signed-off', 180000, 30000, ['Quiet Friend LLP']])
  assert.deepEqual([arrived.banks[0].books, arrived.banks[0].statementBalance, arrived.banks[0].itemsToClear, arrived.banks[0].firstStatementStarts], [821540, 840540, 1, '2026-11-01'])

  // The first statement shows the card payment. It meets the item that waited, and nothing is posted for it.
  const { id } = await write('statement.import', { bankAccountId: arrived.banks[0].id, fileName: 'november.csv', confirmLast4: '3302', start: '2026-11-01', end: '2026-11-06', opening: '8405.40', closing: '8215.40', content: 'Date,Description,Amount\n2026-11-02,MEMBERSHIP,-190.00\n' })
  const statement = await read('statement.inspect', { id })
  await write('match.record', { bankLineIds: [statement.lines[0].id], journalLineIds: [statement.postings.find(p => p.amount === -19000).id] })
  await write('reconciliation.complete', { statementId: id })
  assert.equal((await h.db.prepare('SELECT count(*) AS n FROM pt_journal_entries').first()).n, 1)

  // The bank names the open invoice. The helper learns which one, records its payment, and the same call then matches it.
  const paid = await write('statement.import', { bankAccountId: arrived.banks[0].id, fileName: 'week two.csv', confirmLast4: '3302', start: '2026-11-07', end: '2026-11-13', opening: '8215.40', closing: '9655.40', content: 'Date,Description,Amount\n2026-11-11,HARBOUR PRESS 0000412,1440.00\n' })
  const moved = (await h.db.prepare("SELECT id FROM pt_invoices WHERE number = '0000412'").first()).id
  const [waiting] = (await write('match.record', { statementId: paid.id })).waiting
  assert.match(waiting.why, /names an open invoice/)
  assert.ok(waiting.next.includes(moved), waiting.next)
  // The bank leaves out the "Ltd" of Harbour Press Ltd, as banks do. It is still their money.
  await write('receipt.record', { invoiceId: moved, bankAccountId: arrived.banks[0].id, date: waiting.date, amount: '1440.00', reference: 'Bank transfer' })
  const matched = await write('match.record', { statementId: paid.id })
  assert.deepEqual([matched.matched.length, matched.waitingCount], [1, 0])

  // Invoices from here on need to say where the customer is.
  assert.deepEqual((await h.db.prepare('SELECT name,billing_address,address,terms_days FROM pt_contacts ORDER BY name').all()).results.map(r => [r.name, r.billing_address, r.address, r.terms_days]),
    [['Harbour Press Ltd', '3 Quay Street, Hull, HU1 0AA', '', 14], ['Ledger & Co', '', '9 Column Road', 30], ['Quiet Friend LLP', '', '', 30]])

  // The bill and the card payment of 30 October were booked in the old product, and their papers are there. The owner is not asked for them.
  await h.command('books-agent.run', {})
  assert.equal((await h.db.prepare("SELECT count(*) AS n FROM pt_questions WHERE kind = 'missing-receipt'").first()).n, 0)
  assert.equal((await h.view('dashboard')).work.missingByMonth.filter(m => m.month <= last.slice(0, 7)).length, 0)
  // Nor does the bill hold up the close of the month it is dated in, or show as undocumented to the helper.
  assert.deepEqual((await h.view('close/' + last.slice(0, 7))).checks.find(c => c.key === 'evidence').items, [])
  assert.deepEqual((await read('investigation.inspect', { period: last.slice(0, 7), asOf: last })).bills.map(b => b.documented), [true])
}
