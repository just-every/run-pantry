// What would lose an item, count it twice or leave a move stuck, checked
// through the agent's tools on invented companies.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { fixture } from './harness.mjs'
import { company as invent, cutover } from './move-in-company.mjs'
import { xeroExports } from './xero.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']

export async function door(t, { outbound, ...company } = {}) {
  const installation = await businessInstallation(t, { entry: t.entry, outbound })
  await installation.pair()
  await installation.adopt(autonomousPolicy())
  let writes = 0
  const ask = (name, args = {}) => installation.mcp('tools/call', { name: 'pantry.' + name, arguments: args })
  const read = async (name, args) => {
    const r = await ask(name, args)
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const keyed = args => ({ ...args, idempotency_key: 'guard-' + ++writes })
  const write = (name, args) => read(name, keyed(args))
  const refused = async (name, args) => { const refusal = error(await ask(name, keyed(args))); assert.ok(refusal, name + ' was not refused'); return refusal }
  const untilDone = async (name, state, id) => { let r = await write(name, { id }); while (r.next.startsWith('Call ')) r = await write(name, { id }); assert.equal(r.state, state); return r }
  await write('company.record', { legalName: 'Invented Trading LLC', entityType: 'partnership', state: 'NY', currency: 'USD', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: '2026-08-01', ...company })
  return { ...installation, ask, read, write, refused, untilDone }
}

const quickbooks = async () => ({ source: 'quickbooks-online', stop: [], banks: [{ account: 'Operating Checking', institution: 'Chase', last4: '4821', statementBalance: '24813.52' }],
  files: Object.fromEntries(await Promise.all(Object.entries({ accounts: 'account-list', customers: 'customer-contact-list', vendors: 'vendor-contact-list', trialBalance: 'trial-balance', openInvoices: 'open-invoices', unpaidBills: 'unpaid-bills', generalLedger: 'general-ledger' })
    .map(async ([key, name]) => [key, await fixture(`quickbooks-online/${name}.csv`)]))) })
const xero = async () => { const x = await xeroExports(); return { ...x, stop: [], files: Object.fromEntries(Object.entries(x.files).map(([key, f]) => [key, f.content])) } }
const why = (preview, what) => preview.notImported.find(n => n.what.startsWith(what))?.why
const failing = preview => preview.checks.filter(c => !c.ok).map(c => c.key)

/** Exports that would bring in the wrong figure, or drop one, are stopped or warned about before anything is staged. */
export async function moveInExports(t) {
  const { h, read, write, refused } = await door(t), qbo = await quickbooks(), other = await xero()

  // A bank account at zero has no trial balance row. Its uncleared items must still come in, and still agree.
  const savings = { account: 'Savings', institution: 'Chase', last4: '1111', statementBalance: '500.00', statementDate: '2026-07-31', outstanding: [{ date: '2026-08-30', amount: '-500.00', type: 'Transfer' }] }
  const atZero = await read('move_in.preview', { ...qbo, banks: [...qbo.banks, savings] })
  assert.ok(atZero.checks.some(c => c.key === 'bank:Savings' && c.ok), JSON.stringify(atZero.problem ?? atZero.checks))
  assert.deepEqual(failing(await read('move_in.preview', { ...qbo, banks: [...qbo.banks, { ...savings, outstanding: [] }] })), ['bank:Savings'])

  // A statement that ends on the last day of the old books can still miss a payment. Without its date nothing says which statement that is.
  const sameDay = { ...savings, statementDate: '2026-08-31' }
  const onTheDay = await read('move_in.preview', { ...qbo, banks: [...qbo.banks, sameDay] })
  assert.ok(onTheDay.checks.some(c => c.key === 'bank:Savings' && c.ok), JSON.stringify(onTheDay.problem ?? [onTheDay.checks, onTheDay.refused]))
  assert.match((await read('move_in.preview', { ...qbo, banks: [...qbo.banks, { ...sameDay, statementDate: undefined }] })).refused[0].reason, /give the date of the last reconciled statement/)

  // A credit card has statements of its own. It can start from its last one, and a card without one is named.
  const card = { account: 'Business Card', institution: 'Chase', last4: '5512', statementBalance: '-700.00', statementDate: '2026-08-22', outstanding: [{ date: '2026-08-24', amount: '-112.40', type: 'Expense' }] }
  const withCard = await read('move_in.preview', { ...qbo, banks: [...qbo.banks, card] })
  assert.deepEqual([withCard.ready, withCard.counts?.bankAccounts.accepted, why(withCard, 'The last statement of')], [true, 2, undefined], JSON.stringify(withCard.problem ?? [withCard.checks, withCard.refused]))
  assert.deepEqual(failing(await read('move_in.preview', { ...qbo, banks: [...qbo.banks, { ...card, outstanding: [] }] })), ['bank:Business Card'])
  const noCard = await read('move_in.preview', qbo)
  assert.equal(noCard.ready, true); assert.match(why(noCard, 'The last statement of Business Card'), /add the card under Bank after the move/)

  // Open items as of another day can add up and still be the wrong ones.
  for (const [file, label] of [['openInvoices', 'Open Invoices'], ['unpaidBills', 'Unpaid Bills']]) {
    const late = await read('move_in.preview', { ...qbo, files: { ...qbo.files, [file]: qbo.files[file].replace('August 31, 2026', 'September 5, 2026') } })
    assert.deepEqual([late.ready, late.problem, late.refused.map(r => r.reason)], [false, undefined, [`${label} was run as of 2026-09-05; run it as of the cutover date 2026-08-31`]])
  }
  // One preview names every report to export again, not only the first.
  const several = await read('move_in.preview', { ...qbo, files: { ...qbo.files, openInvoices: qbo.files.openInvoices.replace('August 31, 2026', 'September 5, 2026'), accounts: qbo.files.accounts.replace(/^.*Business Card.*\n/m, '') } })
  assert.deepEqual([several.ready, several.refused.map(r => r.file).sort()], [false, ['Open Invoices.csv', 'Trial Balance.csv']], JSON.stringify(several.refused))

  // Rows after a sub-customer's total belong to the customer above it again.
  const [parent] = qbo.files.openInvoices.match(/(?<=^Total for ).*?(?=,|$)/m)
  const sub = `Cedar Studio West\n,08/01/2026,Invoice,9001,,08/19/2026,"0.50","0.50"\nTotal for Cedar Studio West,,,,,,"0.50","0.50"\n,08/02/2026,Invoice,9002,,08/19/2026,"0.25","0.25"\n`
  const nested = { ...qbo, files: { ...qbo.files, openInvoices: qbo.files.openInvoices.replace(`Total for ${parent}`, `${sub}Total for ${parent} with sub-customers`), customers: qbo.files.customers.replace(/\n\s*\n/, '\nCedar Studio West,,,\n\n'),
    trialBalance: qbo.files.trialBalance.replace(/^(.*A\/R\).*?,)"?[\d,.]+"?/m, '$1"6,250.75"').replace(/^(.*Equity,,)"?([\d,.]+)"?/m, (_, a, n) => `${a}"${(Number(n.replace(/,/g, '')) + 0.75).toFixed(2)}"`) } }
  const grouped = await read('move_in.preview', nested)
  assert.deepEqual([grouped.ready, grouped.counts?.openInvoices.accepted], [true, 4], JSON.stringify(grouped.problem ?? [grouped.checks, grouped.refused]))
  // The contact list can give the full name, "Customer:Sub-customer", where the report's heading has only the last part.
  const full = await read('move_in.preview', { ...nested, files: { ...nested.files, customers: nested.files.customers.replace('\nCedar Studio West,', `\n${parent}:Cedar Studio West,`) } })
  assert.deepEqual([full.ready, full.counts?.openInvoices.accepted], [true, 4], JSON.stringify(full.problem ?? [full.checks, full.refused]))

  // Both products say what they still have to report, and what no export carries.
  const files = { ...other.files, contacts: other.files.contacts.trimEnd() + '\nQuiet Customer,QUI1,quiet@example.test\n' }
  const fromXero = await read('move_in.preview', { ...other, files, stop: ['Quiet Customer'] })
  assert.deepEqual([fromXero.ready, fromXero.counts?.remindersOff?.accepted], [true, 1], JSON.stringify(fromXero.problem ?? fromXero.checks))
  assert.match(why(fromXero, 'Sales tax reports'), /^The \$412\.36 still owed comes in as a balance.*starts after 2026-08-31.*Xero sales tax report/)
  assert.equal(why(atZero, 'Sales tax reports'), undefined, 'nothing is owed')
  for (const [product, preview] of [['Xero', fromXero], ['QuickBooks', atZero]]) {
    assert.match(why(preview, '1099 totals'), new RegExp(`${product} shows from 1 January to 2026-08-31`))
    assert.match(why(preview, 'Recurring invoices'), /turn them off there/)
    assert.match(why(preview, 'Who asked'), /Name those customers at review/)
  }

  // A staged import owns the move before its first record is in.
  const preview = await read('move_in.preview', { ...qbo, banks: [...qbo.banks, savings] })
  const started = await write('move_in.stage', { ...qbo, banks: [...qbo.banks, savings], fingerprint: preview.fingerprint })
  assert.deepEqual([started.state, started.done], ['queued', 0])
  const second = await read('move_in.preview', other)
  assert.deepEqual([second.ready, failing(second)], [false, ['empty']])
  assert.match(second.next, /Continue or undo/)
  assert.match((await refused('move_in.stage', { ...other, fingerprint: second.fingerprint })).next, /continue or undo it/)
  assert.equal((await write('move_in.stage', { ...qbo, banks: [...qbo.banks, savings], fingerprint: preview.fingerprint })).id, started.id)

  // The account at zero arrives as its statement and the item still to clear, and signs off.
  let r = started
  while (r.state !== 'completed') r = await write('move_in.continue', { id: started.id })
  const bank = (await read('move_in.inspect')).banks.find(b => b.last4 === '1111')
  assert.deepEqual([bank.statementBalance, bank.itemsToClear, bank.toClear, bank.books], [50000, 1, -50000, 0])
  const [cut] = (await h.view('move-in')).cutovers
  await h.command('move-in.accept', { id: cut.id, revision: cut.revision })
}

/** Pause, Stop, a removal under way and an unsigned move each hold what must wait. */
export async function moveInHolds(t) {
  const { h, adopt, pair, ask, read, write, refused, untilDone } = await door(t), c = invent()
  const move = { source: 'quickbooks-online', files: Object.fromEntries(Object.entries(c.files).map(([key, f]) => [key, f.content])), banks: [c.bank, c.savings], stop: c.stop }
  const preview = await read('move_in.preview', move), { fingerprint } = preview
  assert.match(why(preview, 'Sales tax reports'), /still owed comes in as a balance.*starts after 2026-11-30.*QuickBooks sales tax report/)
  const cut = async () => (await h.view('move-in')).cutovers[0]
  const job = id => h.db.prepare('SELECT state, checkpoint FROM ik_jobs WHERE id = ?').bind(id).first()

  // Pause holds an import part-way. Lifting it goes on from the same record.
  const first = await write('move_in.stage', { ...move, fingerprint })
  let r = await write('move_in.continue', { id: first.id })
  await adopt(autonomousPolicy(), { paused: true })
  const before = await job(first.id)
  assert.equal((await refused('move_in.continue', { id: first.id })).code, 'agents_paused')
  assert.equal((await refused('move_in.undo', { id: first.id })).code, 'agents_paused')
  assert.deepEqual(await job(first.id), before)
  await adopt(autonomousPolicy())
  while (r.done < r.total - 150) r = await write('move_in.continue', { id: first.id })
  assert.equal(r.state, 'applying')

  // The last records in go first, so a removal under way still shows the opening balances. They cannot be signed off.
  assert.equal((await write('move_in.undo', { id: first.id })).state, 'rolling_back')
  const leaving = await cut()
  assert.ok(leaving)
  const signed = await h.send('/api/pantry/command/move-in.accept', { id: leaving.id, revision: leaving.revision }, { cookie: h.owner })
  assert.deepEqual([signed.status, /Finish or undo/.test(JSON.stringify(signed.value))], [409, true])
  await untilDone('move_in.undo', 'rolled_back', first.id)
  const second = await write('move_in.stage', { ...move, fingerprint })
  await untilDone('move_in.continue', 'completed', second.id)

  // Credits wait for sign-off with everything else.
  const { credits } = await read('move_in.inspect')
  const held = [...c.invoices.map(i => ['customer', i]), ...c.bills.map(b => ['supplier', b])].filter(([, i]) => i.open < 0)
  assert.deepEqual(credits.map(x => [x.kind, x.party, x.number, x.date, x.remaining]).sort(), held.map(([kind, i]) => [kind, i.party, i.num, i.date, -i.open]).sort())
  const { accounts } = await read('books.inspect'), account = code => accounts.find(a => a.code === code).id
  const supplier = credits.find(x => x.kind === 'supplier'), customer = credits.find(x => x.kind === 'customer')
  const customerId = (await write('contact.record', { kind: 'customer', name: customer.party })).id
  const bill = await write('bill.record', { supplier: supplier.party, reference: 'NEW-1', billDate: '2026-12-01', lines: [{ accountId: account('6100'), amount: '90', description: 'Linen' }] })
  const vat = await write('tax.code.record', { name: 'VAT 20%', country: 'GB', taxName: 'VAT', treatment: 'standard', rate: '20' })
  const sale = await write('invoice.issue', { customerId, issueDate: '2026-12-01', lines: [{ description: 'Chairs', rate: '50', accountId: account('4000'), taxCode: vat.id }] })
  const give = { kind: 'supplier', creditId: supplier.creditId, targetId: bill.id, date: '2026-12-01', amount: '20' }
  const take = { kind: 'customer', creditId: customer.creditId, targetId: sale.id, date: '2026-12-01', amount: '50' }
  for (const args of [give, take]) assert.match((await refused('credit.apply', args)).next, /signs off the opening balances first/)
  assert.equal((await h.db.prepare("SELECT count(*) AS n FROM pt_allocations WHERE source_kind = 'credit'").first()).n, 0)
  const staged = await cut()
  await h.command('move-in.accept', { id: staged.id, revision: staged.revision })

  // Applied once, to the right party, for no more than is left. Neither control account moves.
  const owed = async () => [(await read('receivables.aging', { asOf: '2026-12-31' })), (await read('payables.aging', { asOf: '2026-12-31' }))].map(x => [x.agrees, x.subledger])
  const balances = await owed()
  assert.deepEqual(balances.map(b => b[0]), [true, true])
  assert.deepEqual(await write('credit.apply', give), { id: supplier.creditId, appliedTo: bill.id, applied: 2000, remaining: supplier.remaining - 2000 })
  assert.deepEqual(await write('credit.apply', take), { id: customer.creditId, appliedTo: sale.id, applied: 5000, remaining: customer.remaining - 5000 })
  for (const args of [give, { ...give, amount: '20.00' }]) assert.equal((await refused('credit.apply', args)).code, 'already_recorded')
  assert.match((await refused('credit.apply', { ...give, amount: '70' })).next, /less left/)
  assert.equal((await refused('credit.apply', { ...give, targetId: sale.id, amount: '1' })).code, 'record_unavailable')
  assert.equal((await refused('credit.apply', { ...take, creditId: supplier.creditId, amount: '1' })).code, 'record_unavailable')
  assert.deepEqual(await owed(), balances)
  // The credit carries no tax here, so the new sale keeps all of its own: 10.00 billed, and 50.00 of 60.00 settled is 8.33.
  for (const [basis, tax] of [['accrual', 1000], ['cash', 833]]) {
    const { taxOnSales, ledger } = await read('tax.inspect', { from: '2026-12-01', to: '2026-12-31', basis })
    assert.deepEqual([taxOnSales, ledger.ties], [tax, true], basis)
  }
  const left = (await read('move_in.inspect')).credits
  assert.equal(left.find(x => x.creditId === supplier.creditId).remaining, supplier.remaining - 2000)
  assert.equal(cutover, staged.cutover_date)

  // A sale that the money left from before the move covers in full still goes to the customer once, asking for nothing.
  const covered = await write('invoice.issue', { customerId, issueDate: '2026-12-02', lines: [{ description: 'Stools', rate: '10', accountId: account('4000'), taxCode: 'exempt' }] })
  await write('credit.apply', { ...take, targetId: covered.id, date: '2026-12-02', amount: '10' })
  await h.command('invoice.send', { id: covered.id, to: 'accounts@ahead.example' })
  await assert.rejects(h.command('invoice.send', { id: covered.id, to: 'accounts@ahead.example' }), /nothing to send/)

  // Stop ends the agent's access to all of it.
  await pair(true)
  for (const name of ['move_in.inspect', 'move_in.preview']) assert.equal((await ask(name, name.endsWith('preview') ? move : {})).status, 401)
  assert.deepEqual(h.mail.map(m => m.subject), [`Invoice ${covered.number} from Invented Trading LLC: paid`])
}
