// A signed bookkeeper moves an invented company out of QuickBooks Online on
// 30 November, catches up the bank, and keeps the first week of December in
// Pantry with only the tools. A person acts where `owner` says so. Every
// expected figure comes from the company's own ledger, never from Pantry.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { company as invent, money, reconciled } from './move-in-company.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const cents = s => Math.round(Number(s) * 100)

export async function moveInWeek(t) {
  const c = invent()
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry })
  await pair()
  await adopt(autonomousPolicy())
  const trace = []
  const ask = async (name, args) => {
    const r = await mcp('tools/call', { name: 'pantry.' + name, arguments: args })
    trace.push({ tool: name, args: name.startsWith('move_in') && args.files ? { ...args, files: Object.keys(args.files) } : args, ...(error(r) ? { refused: error(r) } : { answer: r.value.result.structuredContent }) })
    return r
  }
  const read = async (name, args = {}) => {
    const r = await ask(name, args)
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const refused = async (name, args) => { const refusal = error(await ask(name, args)); assert.ok(refusal, name); return refusal }
  let writes = 0
  const write = (name, args) => read(name, { ...args, idempotency_key: 'move-' + ++writes })
  const owner = what => trace.push({ owner: what })
  const untilDone = async (name, state, id) => { let r = await write(name, { id }); while (r.next.startsWith('Call ')) r = await write(name, { id }); assert.equal(r.state, state); return r }
  try {
    await write('company.record', { legalName: c.legalName, entityType: 'partnership', state: 'NY', currency: 'USD', fiscalYearStart: 7, taxMethod: 'accrual', booksStart: '2026-11-01' })
    assert.equal((await read('move_in.inspect')).status, 'none')

    // Look first. What is wrong is an answer, and nothing is written.
    owner('Exports the seven reports as of 30 November, reads the October reconciliation report, and names the customers on the card by the phone.')
    const files = Object.fromEntries(Object.entries(c.files).map(([key, f]) => [key, f.content]))
    const move = { source: 'quickbooks-online', files, banks: [c.bank, c.savings], stop: c.stop }
    const wrong = await read('move_in.preview', { ...move, files: { ...files, customers: 'Name\nNobody\n' } })
    assert.deepEqual([wrong.ready, /Customer Contact List/.test(wrong.problem)], [false, true])
    const short = await read('move_in.preview', { ...move, banks: [{ ...c.bank, outstanding: c.bank.outstanding.slice(1) }, c.savings] })
    assert.deepEqual([short.ready, short.checks.filter(x => !x.ok).map(x => x.key)], [false, ['bank:Operating Checking']])
    assert.equal((await refused('move_in.stage', { ...move, banks: short.checks && [{ ...c.bank, outstanding: c.bank.outstanding.slice(1) }, c.savings], fingerprint: short.fingerprint, idempotency_key: 'short' })).code, 'books_conflict')
    const preview = await read('move_in.preview', move)
    assert.deepEqual([preview.ready, preview.refusedCount, preview.cutoverDate], [true, 0, '2026-11-30'])

    // Stage it, take it all out again, and stage it for good.
    const first = await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })
    await write('move_in.continue', { id: first.id })
    assert.equal((await read('move_in.inspect')).status, 'unfinished')
    await untilDone('move_in.undo', 'rolled_back', first.id)
    const count = async table => (await h.db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).n
    for (const table of ['pt_accounts', 'pt_contacts', 'pt_invoices', 'pt_bills', 'pt_journal_entries', 'pt_bank_accounts']) assert.equal(await count(table), 0, table)
    const staged = await write('move_in.stage', { ...move, fingerprint: preview.fingerprint })
    await untilDone('move_in.continue', 'completed', staged.id)
    assert.deepEqual(await write('move_in.stage', { ...move, fingerprint: preview.fingerprint }).then(r => [r.id, r.existing]), [staged.id, true])

    // What arrived is what was there.
    const arrived = await read('move_in.inspect')
    const plain = rows => rows.map(r => [r.code, r.debit, r.credit]).sort()
    assert.equal(arrived.status, 'waiting-for-sign-off')
    assert.deepEqual(plain(arrived.trialBalance), plain(c.trialBalance))
    const net = code => c.trialBalance.filter(r => r.code === code).reduce((s, r) => s + r.debit - r.credit, 0)
    const debts = c.invoices.filter(i => i.open > 0), owed = c.bills.filter(b => b.open > 0), held = [...c.invoices, ...c.bills].filter(i => i.open < 0)
    assert.deepEqual([arrived.receivables.items, arrived.receivables.net, arrived.receivables.agrees], [debts.length, net('1200'), true])
    assert.deepEqual([arrived.payables.items, arrived.payables.net, arrived.payables.agrees], [owed.length, -net('2000'), true])
    assert.equal(arrived.receivables.credits + arrived.payables.credits, -held.reduce((s, i) => s + i.open, 0))
    const checking = arrived.banks.find(b => b.last4 === '4410')
    assert.deepEqual([checking.statementDate, checking.statementBalance, checking.itemsToClear, checking.books], [reconciled, cents(c.bank.statementBalance), c.bank.outstanding.length, net('1000')])
    assert.deepEqual(arrived.remindersOff, [...c.stop].sort((a, b) => a < b ? -1 : 1))
    assert.deepEqual([await count("pt_contacts WHERE kind = 'customer'"), await count("pt_contacts WHERE kind = 'vendor'")], [c.customers.length, c.vendors.length])
    const kept = (await h.db.prepare("SELECT c.name AS party, i.issue_date AS date, i.due_date AS due, i.total_cents AS open FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.kind = 'invoice'").all()).results
    const facts = rows => rows.map(r => [r.party, r.date, r.due || r.date, r.open].join('|')).sort()
    assert.deepEqual(facts(kept), facts(debts))

    // The card has no statement details yet, so its lines are not replayed and its debt is no bank balance that differs.
    const beside = await read('move_in.compare'), bank = beside.measures.find(m => m.label === 'Bank balances')
    assert.deepEqual([bank.old, bank.new], Array(2).fill(`$${(cents(c.savings.statementBalance) + net('1000')) / 100}`.replace(/\B(?=(\d{3})+\.)/g, ',')))
    assert.match(beside.not_compared[0], /and card accounts are not replayed/)
    assert.doesNotMatch(JSON.stringify(beside.examples), /a bank account/)

    // Until a person signs, the books hold nothing. The importer cannot sign.
    for (const report of ['receivables.aging', 'payables.aging']) {
      const early = await read(report, { asOf: '2026-11-30' })
      assert.deepEqual([early.agrees, early.moveWaiting.lastDayInOldBooks], [false, '2026-11-30'], report)
    }
    assert.equal((await read('balances.inspect', { asOf: '2026-11-30' })).moveWaiting.lastDayInOldBooks, '2026-11-30')
    owner('Compares the staged trial balance with the accountant’s and signs off the opening balances on the Move in page.')
    const cut = (await h.view('move-in')).cutovers[0]
    await h.command('move-in.accept', { id: cut.id, revision: cut.revision })
    assert.equal((await read('move_in.inspect')).status, 'signed-off')
    await refused('move_in.undo', { id: staged.id, idempotency_key: 'late' })
    // The reconciled statements the move opened with stand until Pantry has its own.
    const standing = (await read('close.inspect', { period: '2026-11' })).bank
    assert.equal(standing.agrees, null)
    assert.match(standing.message, /…4410 has no statement after 2026-10-31\./)
    assert.doesNotMatch(standing.message, /nothing shows/)

    // Catch up November: the bank has 60 lines, the old books knew most of them.
    const { accounts } = await read('books.inspect')
    const account = Object.fromEntries(accounts.map(a => [a.code, a.id]))
    // Pantry shows a line's date and amount. Its words are in the file the bookkeeper imported.
    const settle = async (statement, file, extra = {}) => {
      const { lines, postings } = await read('statement.inspect', { id: statement })
      const free = postings.filter(p => !p.match_id)
      for (const line of lines.filter(l => !l.match_id)) {
        const near = free.filter(p => p.amount === line.amount_cents && p.entry_date <= line.posted_date).sort((a, b) => b.entry_date.localeCompare(a.entry_date))
        const posting = near[0], text = file.lines.find(l => l.date === line.posted_date && l.amount === line.amount_cents).text
        const cost = !posting && Object.entries(extra).find(([word]) => text.includes(word))?.[1]
        if (!posting && !cost) continue
        if (posting) free.splice(free.indexOf(posting), 1)
        await write('match.record', { bankLineIds: [line.id], journalLineIds: posting ? [posting.id] : [],
          ...(cost ? { create: [{ type: 'fee', accountId: account[cost], amount: money(-line.amount_cents), memo: text }] } : {}) })
      }
    }
    const bring = async ({ content, opening, closing }, fileName, start, end) => (await write('statement.import', { bankAccountId: checking.id, fileName, content, start, end, opening, closing, confirmLast4: '4410' })).id
    const november = await bring(c.november, 'november.csv', '2026-11-01', '2026-11-30')
    const aging = await read('receivables.aging', { asOf: '2026-11-30' })
    assert.deepEqual([aging.agrees, aging.subledger], [true, net('1200')])
    const invoiceOf = (i, rows = aging.invoices) => rows.find(x => x.total === i.total && x.open === i.open).invoiceId
    await write('receipt.record', { invoiceId: invoiceOf(c.surprise), bankAccountId: checking.id, date: '2026-11-27', amount: money(c.surprise.open), reference: 'ACH ' + c.surprise.party })
    await write('journal.record', { date: '2026-11-15', memo: 'Truck loan, November', lines: [{ accountId: account['2500'], debit: '1214.11' }, { accountId: account['6800'], debit: '268.25' }, { accountId: account['1000'], credit: '1482.36' }] })
    await settle(november, c.november, { 'SERVICE FEE': '6400', ROUTEDESK: '6500', BLUEBIRD: '6200' })
    await write('reconciliation.complete', { statementId: november })

    // The first week. Old work and new, once each.
    const { week } = c
    await write('receipt.record', { invoiceId: invoiceOf(week.paid.invoice), bankAccountId: checking.id, date: week.paid.date, amount: money(week.paid.amount), reference: 'Deposit' })
    const partly = await write('receipt.record', { invoiceId: invoiceOf(week.part.invoice),bankAccountId: checking.id, date: week.part.date, amount: money(week.part.amount), reference: 'ACH part' })
    const part = (await h.view('sales')).invoices.find(i => i.id === invoiceOf(week.part.invoice)), balance = async query => (await h.send('/api/pantry/invoice-documents/' + part.id + '/pdf' + query, undefined, { cookie: h.owner })).value
    const shown = cents => '($' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 }) + ')'
    for (const words of ['(Copy of Invoice ' + part.number + ')', 'The invoice you first', '(Paid)', '(-$500.00)', shown(week.part.invoice.open - week.part.amount)]) assert.ok((await balance('')).includes(words), words)
    assert.ok((await balance('?issued=1')).includes('(Invoice ' + part.number + ')') && !(await balance('?issued=1')).includes('(Paid)'))
    const payable = await read('payables.aging', { asOf: '2026-12-01' })
    await write('bill.payment.record', { billId: payable.bills.find(b => b.open === week.billPaid.amount).billId, bankAccountId: checking.id, date: week.billPaid.date, amount: money(week.billPaid.amount), reference: '2301' })
    await write('bill.record', { supplier: week.bill.party, reference: week.bill.num, billDate: week.bill.date, dueDate: week.bill.due, lines: [{ accountId: account['5100'], amount: money(week.bill.amount), description: 'Linen, first week of December' }],
      source: { fileName: 'pl-885.txt', mediaType: 'text/plain', base64: Buffer.from('Pike Linen Service PL-885 512.40').toString('base64') } })
    // Due on the first day in Pantry. The old product's own schedule was turned off, so each is entered once, here.
    const [storage, , rent] = c.office.recurring
    const school = await write('contact.record', { kind: 'customer', name: storage.party })
    await write('invoice.issue', { customerId: school.id, issueDate: storage.next, dueDate: '2026-12-31', lines: [{ description: 'Monthly storage', rate: storage.amount, accountId: account['4000'], taxCode: 'exempt' }] })
    await write('bill.record', { supplier: rent.party, reference: 'RENT-12', billDate: rent.next, dueDate: '2026-12-05', lines: [{ accountId: account['6100'], amount: rent.amount, description: 'Warehouse rent, December' }],
      source: { fileName: 'rent-12.txt', mediaType: 'text/plain', base64: Buffer.from('Granite Warehouse Partners RENT-12 4200.00').toString('base64') } })
    const chapel = await write('contact.record', { kind: 'customer', name: week.sale.party })
    assert.equal(chapel.existing, true)
    const sale = await write('invoice.issue', { customerId: chapel.id, issueDate: week.sale.date, dueDate: week.sale.due, lines: [{ description: 'Chapel chairs, one day', rate: money(week.sale.amount), accountId: account['4000'], taxCode: 'exempt' }] })
    await write('journal.record', { date: week.payroll.date, memo: 'Payroll 4 December', lines: [{ accountId: account['6000'], debit: money(week.payroll.gross) }, { accountId: account['1000'], credit: money(week.payroll.net) }, { accountId: account['2300'], credit: money(week.payroll.withheld) }] })
    const december = await bring(c.december, 'december.csv', '2026-12-01', '2026-12-07')
    await settle(december, c.december)
    const proof = await read('statement.inspect', { id: december })
    assert.deepEqual(proof.blockers, [])
    await write('reconciliation.complete', { statementId: december })

    // The books on 7 December against the company's own arithmetic.
    const expected = new Map(c.trialBalance.map(r => [r.code, r.debit - r.credit]))
    const move_ = (...lines) => { for (const [code, n] of lines) expected.set(code, (expected.get(code) ?? 0) + n); assert.equal(lines.reduce((s, l) => s + l[1], 0), 0) }
    for (const l of c.november.lines.filter(x => x.kind)) {
      if (l.kind === 'receipt') move_(['1000', l.amount], ['1200', -l.amount])
      else if (l.kind === 'loan') move_(['1000', l.amount], ['2500', 121411], ['6800', 26825])
      else move_(['1000', l.amount], [l.kind, -l.amount])
    }
    for (const p of [week.paid, week.part]) move_(['1000', p.amount], ['1200', -p.amount])
    move_(['2000', week.billPaid.amount], ['1000', -week.billPaid.amount])
    move_(['5100', week.bill.amount], ['2000', -week.bill.amount])
    move_(['1200', week.sale.amount], ['4000', -week.sale.amount])
    move_(['1200', cents(storage.amount)], ['4000', -cents(storage.amount)])
    move_(['6100', cents(rent.amount)], ['2000', -cents(rent.amount)])
    move_(['6000', week.payroll.gross], ['1000', -week.payroll.net], ['2300', -week.payroll.withheld])
    const actual = (await h.db.prepare(`SELECT a.code, sum(l.debit_cents - l.credit_cents) AS net FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id JOIN pt_journal_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND e.entry_date <= '2026-12-07' GROUP BY a.code`).all()).results
    const settledBooks = list => list.filter(([, n]) => n).sort()
    assert.deepEqual(settledBooks(actual.map(r => [r.code, r.net])), settledBooks([...expected]))
    assert.equal(expected.get('2200'), net('2200'), 'the sales tax due this month is still the old books’ figure')
    const [ar, ap] = [await read('receivables.aging', { asOf: '2026-12-07' }), await read('payables.aging', { asOf: '2026-12-07' })]
    assert.deepEqual([ar.agrees, ar.subledger, ap.agrees, ap.subledger], [true, expected.get('1200'), true, -expected.get('2000')])

    // Only the check nobody has cashed is still waiting, under its own date.
    const last = (await h.view('reconciliation/' + december)).outstanding
    assert.deepEqual(last.map(o => o.amount), [-14500])
    assert.match(last[0].memo, /1987 Fern Florals · dated 2026-08-14/)
    // Checks on their way at a reconciled month end leave nothing to put right.
    assert.equal((await read('close.inspect', { period: '2026-11' })).bank, undefined)

    // Nobody outside heard from Pantry during the move. The owner now sends two
    // December invoices. Only the customer who never said stop has a reminder ahead.
    assert.deepEqual(h.mail, [])
    const linden = await write('contact.record', { kind: 'customer', name: 'Linden Chapel' })
    const other = await write('invoice.issue', { customerId: linden.id, issueDate: week.sale.date, dueDate: week.sale.due, lines: [{ description: 'Chairs', rate: '50.00', accountId: account['4000'], taxCode: 'exempt' }] })
    owner('Sends both December invoices.')
    for (const invoice of [sale.id, other.id]) await h.command('invoice.send', { id: invoice })
    const outside = () => h.mail.filter(m => ![m.to].flat().includes('owner@example.test')).map(m => [m.to].flat()[0]).sort()
    assert.equal(outside().length, 2)
    const plans = (await h.view('sales')).reminders.plans
    assert.equal(plans[sale.id], null)
    assert.ok(plans[other.id])
    assert.equal(await count("pt_contacts WHERE reminder_days = '[]' AND payment_receipts_on = 0"), c.stop.length)

    // The card came in with what was owed on it, and its first statement carries on from there.
    const card = await write('bank_account.record', { name: 'Business Card', institution: 'Harbor Savings', accountId: account['2100'], numberLast4: '7733', openingDate: '2026-11-30', openingBalance: money(net('2100')) })
    const fuel = await write('statement.import', { bankAccountId: card.id, fileName: 'card.csv', content: 'Date,Description,Amount\n12/03/2026,BLUEBIRD FUEL 4200,-41.00\n', start: '2026-12-01', end: '2026-12-07', opening: money(net('2100')), closing: money(net('2100') - 4100), confirmLast4: '7733' })
    const { lines: [line] } = await read('statement.inspect', { id: fuel.id })
    await write('costs.record', { costs: [{ bankLineId: line.id, accountId: account['6200'] }] })
    await write('reconciliation.complete', { statementId: fuel.id })
    // The IRS payment of November cleared a line of the opening entry, which says nothing about where such a payment goes.
    const cardOwed = net('2100') - 4100
    await write('statement.import', { bankAccountId: card.id, fileName: 'card-2.csv', content: 'Date,Description,Amount\n12/08/2026,IRS,-90.00\n', start: '2026-12-08', end: '2026-12-08', opening: money(cardOwed), closing: money(cardOwed - 9000), confirmLast4: '7733' })
    const found = await read('costs.inspect', { from: '2026-12-08', to: '2026-12-08' }), tax = [...found.proposed, ...found.questions, ...found.notCosts].find(l => l.bankSays === 'IRS')
    assert.match(tax.why, /^It may pay a tax/)
    assert.equal(tax.options, undefined)

    // The bank takes a cleared payment back a week later. The week it arrived in stays reconciled, and the customer owes it again.
    const back = { paymentId: partly.id, reason: 'Returned by the bank' }, amount = week.part.amount
    assert.match(JSON.stringify(await refused('receipt.reverse', { ...back, date: week.part.date, idempotency_key: 'same-day' })), /match.undo/)
    await write('receipt.reverse', { ...back, date: '2026-12-09' })
    const returned = await bring({ content: `Date,Description,Amount\n2026-12-09,RETURNED ITEM,-${money(amount)}\n`, opening: c.december.closing, closing: money(cents(c.december.closing) - amount) }, 'returned.csv', '2026-12-08', '2026-12-09')
    const [told] = (await write('match.record', { statementId: returned })).waiting
    assert.match(told.why, /The books already hold it, dated 2026-12-09/)
    await settle(returned, { lines: [{ date: '2026-12-09', amount: -amount, text: 'RETURNED ITEM' }] })
    await write('reconciliation.complete', { statementId: returned })
    assert.ok((await h.view('reconciliation/' + december)).completed)
    assert.deepEqual((await h.view('reconciliation/' + returned)).outstanding.map(o => o.amount), [-14500])
    assert.equal((await read('receivables.aging', { asOf: '2026-12-09' })).invoices.find(i => i.invoiceId === invoiceOf(week.part.invoice)).open, week.part.invoice.open)

    // Without a bank feed, the Overview's cash is what the matched statements say. While one account has none, it stays unknown.
    const cash = async () => (await h.view('home?to=2026-12-31')).figures.cash
    assert.deepEqual([(await cash()).observed, (await cash()).statements], [0, null])
    const saved = arrived.banks.find(b => b.last4 === c.savings.last4), interest = [{ type: 'income', accountId: account['4100'], amount: '4.10', memo: 'Interest' }]
    const quarter = (await write('statement.import', { bankAccountId: saved.id, fileName: 'savings.csv', content: 'Date,Description,Amount\n2026-12-08,INTEREST,4.10\n', start: '2026-12-01', end: '2026-12-08', opening: c.savings.statementBalance, closing: '12004.10', confirmLast4: c.savings.last4 })).id
    await write('match.record', { bankLineIds: (await read('statement.inspect', { id: quarter })).lines.map(l => l.id), journalLineIds: [], create: interest })
    await write('reconciliation.complete', { statementId: quarter })
    const { accounts: each, ...known } = (await cash()).statements
    assert.deepEqual(known, { total: cents(c.december.closing) - amount + 1200410, through: '2026-12-08', same: false })
    // Each account comes with its own day, so an old savings file does not make the checking balance look old.
    assert.equal(each.length, 2)
    assert.ok(each.every(a => a.name) && each.some(a => a.through === '2026-12-08') && each.some(a => a.through > '2026-12-08'))

    // An owner's own draw is no expense, so the month asks for no receipt. A fee booked beside it still does.
    const taken = await write('journal.record', { date: '2026-12-10', memo: 'Members draw', lines: [{ accountId: account['3100'], debit: '1500.00' }, { accountId: account['1000'], credit: '1500.00' }] })
    const fee = await write('journal.record', { date: '2026-12-10', memo: 'Returned item fee', lines: [{ accountId: account['6400'], debit: '12.00' }, { accountId: account['1000'], credit: '12.00' }] })
    const asked = (await h.view('close/2026-12')).receipts.missing.map(e => e.id)
    assert.deepEqual([asked.includes(taken.id), asked.includes(fee.id)], [false, true])

    // The old check is cashed at last. Its number tells it from another check of the same amount, however late it comes.
    const left = cents(c.december.closing) - amount
    const late = await bring({ content: 'Date,Description,Amount\n2026-12-14,CHECK 2999,-145.00\n2026-12-15,CHECK 1987,-145.00\n', opening: money(left), closing: money(left - 29000) }, 'late.csv', '2026-12-10', '2026-12-15')
    const waiting = (await write('match.record', { statementId: late })).waiting, of = no => waiting.find(w => w.bankSays === `CHECK ${no}`)
    assert.deepEqual([of(1987).why, of(1987).candidates], ['The books already hold it, dated 2026-11-01. Only the match is missing.', [{ journalLineId: last[0].id }]])
    assert.match(of(2999).why, /^The books hold no payment for this line/)
    // Matched, it reads as part of the opening balances, not as filed to every account of the old books.
    const old = (await h.view('bank/lines')).lines.find(l => l.description === 'CHECK 1987')
    await write('match.record', { bankLineIds: [old.id], journalLineIds: [last[0].id] })
    assert.deepEqual((await h.view('bank/lines')).lines.find(l => l.id === old.id).filed_to, ['Opening balances'])
  } finally {
    if (process.env.PANTRY_TRACE) await writeFile(process.env.PANTRY_TRACE, JSON.stringify(trace, null, 2) + '\n')
  }
}
