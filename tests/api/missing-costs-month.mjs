// Two months of an invented software company whose agent has only the tools. The
// sales come from its billing tool, the costs only from its statements. The owner
// acts where `owner` says so. Every expected figure is worked out by hand here,
// never read from Pantry. PANTRY_TRACE names a file for every call and its answer.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { approvalPolicy, decide, error } from './close-routine.mjs'
import { studio } from './vat-quarter.mjs'

const csv = rows => 'Date,Description,Amount\n' + rows.map(r => r.join(',')).join('\n') + '\n'
const sum = rows => rows.reduce((n, r) => n + Math.round(r[2] * 100), 0)
const money = n => (n / 100).toFixed(2)
const august = { from: '2026-08-01', to: '2026-08-31' }

const july = [['2026-07-03', 'MARLOW SCHOOL', '900.00'], ['2026-07-04', 'HETZNER ONLINE 071', '-79.00'], ['2026-07-14', 'VODAFONE PHONE JUL', '-32.50'],
  ['2026-07-18', 'HISCOX INSURANCE', '-61.00'], ['2026-07-22', 'GOOGLE ADS 5512', '-180.00']]
const inAugust = [['2026-08-04', 'HETZNER ONLINE 082', '-84.20'], ['2026-08-05', 'MARLOW SCHOOL', '1200.00'], ['2026-08-07', 'FIGMA', '-29.00'], ['2026-08-10', 'MARLOW SCHOOL', '800.00'],
  ['2026-08-14', 'VODAFONE PHONE AUG', '-32.50'], ['2026-08-18', 'HISCOX INSURANCE', '-61.00'], ['2026-08-20', 'PRIYA NAIR DESIGN', '-600.00'], ['2026-08-21', 'TFR TO SAVINGS 9876', '-500.00'],
  ['2026-08-22', 'GOOGLE ADS 5907', '-240.00'], ['2026-08-25', 'CREDIT CARD PAYMENT 4321', '-14.99'], ['2026-08-28', 'OWNER DRAW', '-700.00']]
// The next file starts again on 20 August and runs to 10 September.
const overlap = [...inAugust.slice(6), ['2026-09-04', 'HETZNER ONLINE 093', '-84.20']]

/** Lines that look like costs and may already be in the books, and the most lines one call takes. */
export async function missingCostsOnce(t) {
  const { h, acct, bank, read, write, refused } = await studio(t, { legalName: 'Tarn Software Inc', currency: 'USD', taxMethod: 'accrual', booksStart: '2026-07-31' })
  const typed = (date, memo, amount, from = '1000') => write('journal.record', { date, memo, lines: [{ accountId: acct['6200'], debit: amount }, { accountId: acct[from], credit: amount }] })
  const parcel = await typed('2026-08-03', 'Postage', '12'), early = await typed('2026-08-02', 'Yearly plan', '55'), onCard = await typed('2026-08-09', 'Fonts', '38.50', '2100')
  await write('contact.record', { kind: 'vendor', name: 'Oakleaf Print' })
  const bill = async (reference, amount) => (await write('bill.record', { supplier: 'Oakleaf Print', reference, billDate: '2026-08-01', lines: [{ description: 'Cards', amount, accountId: acct['6300'] }] })).id
  const print = await bill('OP-1', '300')
  const waits = [['2026-08-20', 'ADOBE SYSTEMS', '-55.00'], ['2026-08-11', 'MYFONTS', '-38.50'], ['2026-08-15', 'OAKLEAF PRINT', '-100.00'], ['2026-08-16', 'SP XJ LTD', '-300.00'], ['2026-08-17', 'IRS USATAXPYMT', '-410.00'], ['2026-08-18', 'ATM WITHDRAWAL', '-60.00'], ['2026-08-19', 'CREDIT CARD PAYMENT', '-90.00']]
  // The bank names the company's own card by its bank and its last digits. An earlier fee of that bank does not make this one.
  const payoff = ['2026-08-19', 'DIRECT DEBIT MILL BANK CARD 4321', '-70.00']
  const card = await write('bank_account.record', { name: 'Everyday spending', institution: 'Mill Bank', accountId: acct['2100'], numberLast4: '4321', openingDate: '2026-07-31', openingBalance: '0' })
  await write('journal.record', { date: '2026-08-01', memo: 'Mill Bank account fee', lines: [{ accountId: acct['6400'], debit: '3' }, { accountId: acct['1000'], credit: '3' }] })
  // A supplier's payment and the card's own fee carry the same digits, and are neither.
  const notMoves = [['2026-08-20', 'CARD PAYMENT OAKLEAF PRINT 4321', '-45.00'], ['2026-08-20', 'MILL BANK CARD 4321 ANNUAL FEE', '-30.00']]
  const shops = Array.from({ length: 25 }, (_, i) => ['2026-08-21', 'SHOP' + String.fromCharCode(65 + i) + ' SUPPLIES', '-' + (i + 1) + '.01'])
  const rows = [['2026-08-04', 'POSTOFFICE LABEL', '-12.00'], ['2026-08-04', 'POSTOFFICE LABEL 2', '-12.00'], ['2026-08-05', 'MONTHLY SERVICE FEE', '-8.00'], ['2026-08-06', 'CHECK CARD CORNER CAFE', '-9.00'], payoff, ...notMoves, ...waits, ...shops]
  await write('statement.import', { bankAccountId: bank.id, fileName: 'august.csv', confirmLast4: '1234', start: august.from, end: august.to, opening: '0', closing: money(sum(rows)), content: csv(rows) })
  const costs = await read('costs.inspect', august), all = [...costs.proposed, ...costs.questions, ...costs.notCosts], line = says => all.find(l => l.bankSays === says)

  // One entry stands for one of two equal labels. The other is a cost of its own.
  const labels = all.filter(l => l.bankSays.startsWith('POSTOFFICE'))
  assert.deepEqual(labels.map(l => l.kind ?? 'open').sort(), ['open', 'recorded'])
  assert.deepEqual([line('MONTHLY SERVICE FEE').accountId, costs.proposed.length], [acct['6400'], 2])
  assert.equal(line('CHECK CARD CORNER CAFE').waitsForOwner, undefined)
  // Everything that may already be in the books, or settles something, waits for the owner and says why.
  for (const [, says] of waits) {
    assert.equal(line(says).waitsForOwner, true, says)
    const refusal = await refused('costs.record', { costs: [{ bankLineId: line(says).bankLineId, accountId: acct['6300'] }] })
    assert.equal(refusal.code, 'not_a_new_cost', says)
    // The same line is no new cost for a match that adds one either.
    const { bankLineId, amount } = line(says), added = await refused('match.record', { bankLineIds: [bankLineId], create: [{ type: 'fee', accountId: acct['6300'], amount: money(amount) }] })
    assert.deepEqual([added.code, added.message, added.lines, added.next], [refusal.code, refusal.message, refusal.lines, refusal.next], says)
  }
  // An entry the agent posted for the line first does not answer the question.
  const posted = await write('journal.record', { date: '2026-08-15', memo: 'Printing', lines: [{ accountId: acct['6300'], debit: '100' }, { accountId: acct['1000'], credit: '100' }] })
  const posting = (await h.db.prepare('SELECT id FROM pt_journal_lines WHERE entry_id = ? AND account_id = ?').bind(posted.id, acct['1000']).first()).id
  assert.equal((await refused('match.record', { bankLineIds: [line('OAKLEAF PRINT').bankLineId], journalLineIds: [posting] })).code, 'not_a_new_cost')
  assert.deepEqual([line('ADOBE SYSTEMS').evidence.journalId, line('MYFONTS').evidence.journalId, line('OAKLEAF PRINT').evidence.billId, line('SP XJ LTD').evidence.billId], [early.id, onCard.id, print, print])
  assert.deepEqual([line(payoff[1]).kind, line(payoff[1]).evidence?.bankAccountId], ['transfer', card.id])
  assert.deepEqual([line(notMoves[0][1]).evidence.billId, line(notMoves[1][1]).accountId], [print, acct['6400']])
  assert.notEqual(parcel.id, early.id)
  // The owner says that one of them is a cost of its own.
  await write('costs.record', { costs: [{ bankLineId: line('ADOBE SYSTEMS').bankLineId, accountId: acct['6200'], ownerSays: 'A second plan for the new designer' }] })
  await write('match.record', { bankLineIds: [line('MYFONTS').bankLineId], create: [['6200', '30'], ['6300', '8.50']].map(([code, amount]) => ({ type: 'fee', accountId: acct[code], amount })), ownerSays: 'A second set, part of it paper' })

  const shop = costs.questions.filter(q => q.bankSays.startsWith('SHOP')).map(q => ({ bankLineId: q.bankLineId, accountId: acct['6300'] }))
  const booked = await write('costs.record', { costs: shop })
  assert.deepEqual([booked.count, booked.amount], [25, 32525])
  assert.match(booked.next, /receipt of each card charge over 75\.00\. Keep one you hold with pantry\.journal\.document/)
  // Two agents send the same line at once. One books it.
  const last = { costs: [{ bankLineId: labels.find(l => !l.kind).bankLineId, accountId: acct['6300'], memo: 'Second label' }] }
  const answers = await Promise.allSettled(['one', 'two'].map(key => read('costs.record', { ...last, idempotency_key: key })))
  assert.equal(answers.filter(a => a.status === 'fulfilled').length, 1)
  const { n } = await h.db.prepare("SELECT count(*) n FROM pt_journal_entries WHERE memo='Second label'").first()
  assert.equal(n, 1)

  // A card payout nobody recorded is no customer's payment and no question for the owner: the line names the tool that takes it.
  // A payer whose name starts like the processor's, and one the bank words like a transfer from the card, stay what they are.
  const arrived = [['2026-09-02', 'STRIPE PAYOUT', '97.10'], ['2026-09-02', 'STRIPED PONY', '20.00'], ['2026-09-02', 'TFR FROM OAKLEAF PRINT 4321', '15.00']]
  const september = { start: '2026-09-01', end: '2026-09-02', opening: money(sum(rows)), closing: money(sum(rows) + 13210) }
  const { id: statementId } = await write('statement.import', { bankAccountId: bank.id, fileName: 'september.csv', confirmLast4: '1234', ...september, content: csv(arrived) })
  const { waiting } = await write('match.record', { statementId }), next = Object.fromEntries(waiting.map(w => [w.amount, w.next]))
  assert.match(next[9710], /pantry\.payout\.record/)
  assert.deepEqual([next[2000], next[1500]], [undefined, undefined])
  // The payout is no new income for a match that adds some either. Money that nothing explains is.
  const income = amount => ({ bankLineIds: [waiting.find(w => w.amount === amount).bankLineId], create: [{ type: 'income', accountId: acct['4000'], amount: money(amount) }] })
  assert.equal((await refused('match.record', income(9710))).lines[0].next, next[9710])
  await write('match.record', income(2000))

  // The same bank stands behind a van loan and a card, and both lines start with its name. The last loan payment answers for the loan, not the card's.
  const loan = (await write('account.record', { code: '2500', name: 'Van loan', type: 'liability' })).id
  const pays = async (day, says, amount, lines, at) => {
    const entry = await write('journal.record', { date: day, memo: 'Paid on ' + day, lines: [...lines, { accountId: acct['1000'], credit: amount }] })
    const { id } = await write('statement.import', { bankAccountId: bank.id, fileName: day + '.csv', confirmLast4: '1234', start: day, end: day, opening: money(at), closing: money(at - Math.round(amount * 100)), content: csv([[day, says, '-' + amount]]) })
    const { lines: [found] } = await read('statement.inspect', { id }), own = await h.db.prepare('SELECT id FROM pt_journal_lines WHERE entry_id = ? AND account_id = ?').bind(entry.id, acct['1000']).first()
    await write('match.record', { bankLineIds: [found.id], journalLineIds: [own.id], ...(day < '2026-10' ? { ownerSays: 'The van loan' } : {}) })
  }
  const start = sum(rows) + 13210, van = [{ accountId: loan, debit: '50' }, { accountId: acct['6400'], debit: '10' }]
  await pays('2026-09-10', 'TRI-STATE AUTO LOAN', '60', van, start)
  await pays('2026-09-20', 'TRI-STATE CARD PAYMENT 4321', '20', [{ accountId: acct['2100'], debit: '20' }], start - 6000)
  await pays('2026-10-10', 'TRI-STATE AUTO LOAN', '60', van, start - 8000)
}

export async function missingCostsMonth(t) {
  const trace = [], c = await studio(t, { legalName: 'Larkspur Software Inc', currency: 'USD', taxMethod: 'accrual', booksStart: '2026-06-30' })
  const { h, acct, bank } = c
  const kept = work => async (name, args) => { const says = await work(name, args); trace.push({ tool: name, args, says }); return says }
  const read = kept(c.read), write = kept(c.write), refused = kept(c.refused)
  try {
    const profit = (span = august, basis = 'accrual') => read('report.inspect', { report: 'profit-and-loss', line: 'net-income', ...span, basis })
    const find = (span = august) => read('costs.inspect', span)
    const book = costs => write('costs.record', { costs })
    const load = async (account, last4, fileName, rows, start, end, opening) => write('statement.import', { bankAccountId: account.id, fileName, confirmLast4: last4, start, end, opening: money(opening), closing: money(opening + sum(rows)), content: csv(rows) })
    // The owner connects the billing tool. It sends its own sales and payments.
    const credential = await h.command('integration.create', { name: 'Nectar', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
    const entry = (id, kind, date, more) => ({ id, kind, date, currency: 'USD', customer: { id: 'c1', name: 'Marlow School' }, ...more })
    const bill = (id, date, net) => entry(id, 'invoice', date, { number: id, due: date, total: net, lines: [{ description: 'Plan', net, tax: null }] })
    const pay = (id, date, amount) => entry('paid-' + id, 'payment', date, { amount, reference: id, applied: [{ invoice: id, amount }] })
    const sent = await h.send('/api/pantry/integration/v1/sales-ledger', { shape: 'sales-ledger/1', source: 'nectar', startedBy: 'agent', accounts: { income: acct['4000'] }, entries: [
      bill('L-0', '2026-07-01', 90000), pay('L-0', '2026-07-03', 90000), bill('L-1', '2026-08-03', 120000), bill('L-2', '2026-08-06', 80000), bill('L-3', '2026-08-20', 95000),
      pay('L-1', '2026-08-05', 120000), pay('L-2', '2026-08-10', 80000)] }, { headers: { authorization: `Bearer ${credential.token}` } })
    assert.ok(sent.value.results.every(r => r.status === 'recorded'), JSON.stringify(sent.value))

    // Sales alone: the profit says that nothing else ever came in.
    let r = await profit({ from: '2026-07-01', to: '2026-07-31' })
    assert.equal(r.total, 90000)
    assert.deepEqual(r.notCovered.noStatement, [{ bankAccountId: bank.id, last4: '1234', from: '2026-07-01', to: '2026-07-31', lastStatement: null }])
    assert.deepEqual(r.notCovered.monthsWithSalesAndNoCost, ['2026-07'])
    assert.match(r.notCovered.next, /pantry\.statement\.import/)

    // July: nothing is known about these payees, so each is a question the wording answers.
    const add = async (code, name) => (await write('account.record', { code, name, type: 'expense' })).id
    const insurance = await add('6600', 'Insurance'), adverts = await add('6700', 'Advertising'), phone = await add('6800', 'Phone and internet')
    const loaded = await load(bank, '1234', 'july.csv', july, '2026-07-01', '2026-07-31', 0)
    assert.deepEqual([loaded.moneyOutNotInBooks.count, loaded.moneyOutNotInBooks.amount], [4, 35250])
    let costs = await find({ from: '2026-07-01', to: '2026-07-31' })
    // The wording names two of them: a phone and an insurance account exist.
    assert.deepEqual(costs.proposed.map(p => [p.amount, p.accountId]), [[3250, phone], [6100, insurance]])
    assert.deepEqual(costs.questions.map(q => [q.amount, q.waitsForOwner]), [[7900, undefined], [18000, undefined]])
    const booked = await book([...costs.proposed.map(p => ({ bankLineId: p.bankLineId, accountId: p.accountId })),
      { bankLineId: costs.questions[0].bankLineId, accountId: acct['6200'], memo: 'Hosting' }, { bankLineId: costs.questions[1].bankLineId, accountId: adverts }])
    assert.deepEqual([booked.count, booked.amount], [4, 35250])
    r = await profit({ from: '2026-07-01', to: '2026-07-31' })
    assert.deepEqual([r.total, r.notCovered], [90000 - 35250, undefined])

    // August as the company finds it: one cost typed by hand, one supplier bill, and a card and savings account of its own.
    await write('contact.record', { kind: 'vendor', name: 'Priya Nair Design' })
    await write('journal.record', { date: '2026-08-06', memo: 'Design tool', lines: [{ accountId: acct['6200'], debit: '29' }, { accountId: acct['1000'], credit: '29' }] })
    const design = await write('bill.record', { supplier: 'Priya Nair Design', reference: 'PN-8', billDate: '2026-08-11', lines: [{ description: 'Screens', amount: '600', accountId: acct['6000'] }] })
    const savingsLedger = (await write('account.record', { code: '1010', name: 'Savings', type: 'asset', subtype: 'bank' })).id
    const own = (name, accountId, numberLast4) => write('bank_account.record', { name, institution: 'Synthetic Bank', accountId, numberLast4, openingDate: '2026-07-31', openingBalance: '0' })
    const savings = await own('Savings', savingsLedger, '9876'), card = await own('Company card', acct['2100'], '4321')
    await load(bank, '1234', 'august.csv', inAugust, august.from, august.to, sum(july))

    // Sales 2950.00 less the typed 29.00 and the bill of 600.00. It is 432.69 too high, and now it says so.
    r = await profit()
    assert.equal(r.total, 295000 - 2900 - 60000)
    assert.deepEqual(r.notCovered.statementLinesNotInBooks, { moneyOut: { count: 8, amount: 8420 + 3250 + 6100 + 60000 + 50000 + 24000 + 1499 + 70000 }, moneyIn: { count: 0, amount: 0 } })
    assert.deepEqual(r.notCovered.noStatement.map(a => a.last4).sort(), ['4321', '9876'])
    assert.match(r.notCovered.next, /pantry\.costs\.inspect/)
    // The same words where the agent reads the month's close and what needs attention. They stop nothing.
    assert.deepEqual((await read('close.inspect', { period: '2026-08' })).notCovered, r.notCovered)
    assert.deepEqual((await read('investigation.inspect', { period: '2026-08', asOf: august.to })).notCovered, r.notCovered)
    await load(card, '4321', 'card.csv', [['2026-08-12', 'NAMECHEAP DOMAIN', '-14.99'], ['2026-08-25', 'PAYMENT THANK YOU', '14.99']], august.from, august.to, 0)
    await load(savings, '9876', 'savings.csv', [['2026-08-21', 'TFR FROM CHECKING 1234', '500.00']], august.from, august.to, 0)

    costs = await find()
    assert.deepEqual(costs.proposed.map(p => [p.amount, p.accountId]), [[8420, acct['6200']], [3250, phone], [6100, insurance], [24000, adverts]])
    assert.deepEqual(costs.questions.map(q => q.bankSays), ['NAMECHEAP DOMAIN'])
    assert.deepEqual(costs.notCosts.map(n => [n.kind, n.amount]), [['recorded', 2900], ['bill', 60000], ['transfer', 50000], ['transfer', 1499], ['owner', 70000]])
    const kind = Object.fromEntries(costs.notCosts.map(n => [n.kind + n.amount, n]))

    // Nothing that is no new cost gets in, and one such line keeps the whole call out.
    const hosting = { bankLineId: costs.proposed[0].bankLineId, accountId: acct['6200'] }
    for (const [line, code] of [['recorded2900', 'already_recorded'], ['bill60000', 'not_a_new_cost'], ['transfer50000', 'not_a_new_cost'], ['transfer1499', 'not_a_new_cost'], ['owner70000', 'not_a_new_cost']]) {
      const refusal = await refused('costs.record', { costs: [hosting, { bankLineId: kind[line].bankLineId, accountId: acct['6200'] }] })
      assert.deepEqual([refusal.code, refusal.lines.map(l => l.bankLineId)], [code, [kind[line].bankLineId]])
    }
    assert.equal((await refused('costs.record', { costs: [{ ...hosting, accountId: acct['3000'] }] })).code, 'invalid_record')
    assert.equal((await profit()).total, 295000 - 62900)

    // One call books the month. The same call again answers the same and books nothing.
    const month = { costs: [...costs.proposed.map(p => ({ bankLineId: p.bankLineId, accountId: p.accountId })), { bankLineId: costs.questions[0].bankLineId, accountId: acct['6200'], memo: 'Domain' }], idempotency_key: 'august-costs' }
    const first = await read('costs.record', month)
    assert.deepEqual([first.count, first.amount, await read('costs.record', month)], [5, 43269, first])
    assert.equal((await refused('costs.record', { ...month, idempotency_key: 'august-again' })).code, 'books_conflict')

    // The rest is no cost. Each goes where its own line says.
    const match = (line, posting) => write('match.record', { bankLineIds: [line], journalLineIds: [posting] })
    const posting = async (code, amount, date) => (await h.db.prepare(`SELECT l.id FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id JOIN pt_accounts a ON a.id = l.account_id
      WHERE a.code = ? AND l.debit_cents - l.credit_cents = ? AND e.entry_date = ?`).bind(code, amount, date).first()).id
    await match(kind.recorded2900.bankLineId, kind.recorded2900.evidence.journalLineId)
    assert.equal(kind.bill60000.evidence.billId, design.id)
    await write('bill.payment.record', { billId: design.id, bankAccountId: bank.id, date: '2026-08-20', amount: '600', reference: 'Bank 20 August' })
    await match(kind.bill60000.bankLineId, await posting('1000', -60000, '2026-08-20'))
    for (const [line, code, ledger, day] of [['transfer50000', '1010', savingsLedger, '2026-08-21'], ['transfer1499', '2100', acct['2100'], '2026-08-25']]) {
      const n = kind[line]
      await write('journal.record', { date: day, memo: 'Between own accounts', lines: [{ accountId: ledger, debit: money(n.amount) }, { accountId: acct['1000'], credit: money(n.amount) }] })
      await match(n.bankLineId, await posting('1000', -n.amount, day))
      await match(n.evidence.bankLineId, await posting(code, n.amount, day))
    }
    // The owner says the 700.00 was theirs.
    assert.equal(kind.owner70000.evidence.accountId, acct['3000'])
    await write('journal.record', { date: '2026-08-28', memo: 'Owner took money out', lines: [{ accountId: acct['3000'], debit: '700' }, { accountId: acct['1000'], credit: '700' }] })
    await match(kind.owner70000.bankLineId, await posting('1000', -70000, '2026-08-28'))

    // By hand: 2950.00 - 29.00 - 600.00 - 84.20 - 32.50 - 61.00 - 240.00 - 14.99 = 1888.31.
    const whole = async () => {
      r = await profit()
      assert.deepEqual([r.total, r.ties, r.notCovered], [188831, true, undefined])
      assert.equal((await read('investigation.inspect', { period: '2026-08', asOf: august.to })).notCovered, undefined)
    }
    await whole()
    assert.equal((await read('close.inspect', { period: '2026-08' })).notCovered, undefined)
    // A question that waits names the entry it is about, and settles once the receipt is kept with it.
    await h.command('books-agent.run', {})
    const asked = async () => (await read('close.inspect', { period: '2026-08' })).stops.find(s => s.check === 'questions')?.items.filter(q => first.booked.some(b => b.journalId === q.about.id)) ?? []
    const [question] = await asked()
    assert.equal(question.about.kind, 'journal')
    await write('journal.document', { journalId: question.about.id, fileName: 'receipt.txt', mediaType: 'text/plain', base64: Buffer.from('Receipt').toString('base64') })
    assert.ok(!(await asked()).some(q => q.id === question.id))
    // The bank holds 547.50 + 2000.00 - 2261.69 = 285.81 and so do the books. The card is settled.
    const ledger = async code => (await h.db.prepare('SELECT sum(l.debit_cents - l.credit_cents) n FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id WHERE a.code = ?').bind(code).first()).n
    assert.deepEqual([await ledger('1000'), sum(july) + sum(inAugust), await ledger('2100'), await ledger('1010')], [28581, 28581, 0, 50000])

    // The overlapping file adds its one new line. August stays as it is.
    const again = await load(bank, '1234', 'to-10-september.csv', overlap, '2026-08-20', '2026-09-10', sum(july) + sum(inAugust.slice(0, 6)))
    assert.deepEqual([again.added, again.moneyOutNotInBooks.count, again.moneyOutNotInBooks.amount], [1, 1, 8420])
    costs = await find({ from: '2026-08-20', to: '2026-09-10' })
    assert.deepEqual([costs.proposed.map(p => [p.date, p.amount, p.accountId]), costs.questions, costs.notCosts], [[['2026-09-04', 8420, acct['6200']]], [], []])
    await book([{ bankLineId: costs.proposed[0].bankLineId, accountId: acct['6200'] }])
    await whole()
    assert.equal(await ledger('1000'), 28581 - 8420)
    // September has no sales tool entry and half a statement: it names the days it lacks and the costs that stopped.
    r = await profit({ from: '2026-09-01', to: '2026-09-30' })
    assert.deepEqual(r.notCovered.noStatement.find(a => a.last4 === '1234'), { bankAccountId: bank.id, last4: '1234', from: '2026-09-11', to: '2026-09-30', lastStatement: '2026-09-10' })
    assert.deepEqual(r.notCovered.costsThatStopped.map(s => [s.accountName, s.amount, s.last]).sort(), [['Advertising', 24000, '2026-08-22'], ['Insurance', 6100, '2026-08-18'], ['Phone and internet', 3250, '2026-08-14']])

    // A wrong account is undone by line, and the line comes back to be booked.
    const wrong = first.booked[0]
    await write('match.undo', { id: wrong.matchId, reason: 'Wrong account' })
    assert.equal((await profit()).total, 188831 + 8420)
    costs = await find()
    assert.deepEqual([...costs.proposed, ...costs.questions].map(l => l.bankLineId), [wrong.bankLineId])
    // A company that wants a person's yes still gets asked, with each line on the page.
    await c.adopt(approvalPolicy())
    const args = { costs: [{ bankLineId: wrong.bankLineId, accountId: acct['6200'] }], idempotency_key: 'asked' }
    const held = await c.ask('costs.record', args)
    const { approval } = (await h.send('/agents/api/approvals/' + error(held).approval.id, undefined, { cookie: h.owner })).value
    assert.match(JSON.stringify(approval), /2026-08-04 84\.20 HETZNER ONLINE 082, account 6200 Software and subscriptions/)
    assert.equal((await decide(h, held, 'approve')).state, 'executed')
    assert.equal((await h.view('reports/profit-and-loss?from=2026-08-01&to=2026-08-31&basis=accrual')).netIncome, 188831)
    // Reading profits does not open the statement, and reading costs books none.
    const reader = await accessToken(c.company, { scope: 'costs:read' })
    assert.deepEqual((await c.mcp('tools/list', {}, reader)).value.result.tools.map(x => x.name), ['pantry.costs.inspect'])
  } finally { if (process.env.PANTRY_TRACE) await writeFile(process.env.PANTRY_TRACE, JSON.stringify(trace, null, 1) + '\n') }
}
