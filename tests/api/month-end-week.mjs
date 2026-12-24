// The last week of November and its close, kept by a signed bookkeeper with
// only the tools. The owner acts where `owner` says so. Run after a build. PANTRY_TRACE names a file for every call
// and answer.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { company, week } from './month-end-company.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const document = (fileName, text) => ({ fileName, mediaType: 'text/plain', base64: Buffer.from(text).toString('base64') })

export async function monthEndWeek(t) {
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry })
  await pair()
  await adopt(autonomousPolicy())
  const { acct, customers, sales, invoice } = await company(h)
  const trace = []
  const ask = async (name, args) => {
    const r = await mcp('tools/call', { name: 'pantry.' + name, arguments: args })
    const refused = error(r)
    trace.push({ tool: name, args, ...(refused ? { refused } : { answer: r.value.result.structuredContent }) })
    return r
  }
  const read = async (name, args = {}) => {
    const r = await ask(name, args)
    assert.equal(error(r)?.code, undefined, name + ' ' + JSON.stringify(error(r)))
    return r.value.result.structuredContent
  }
  const refused = async (name, args) => {
    const refusal = error(await ask(name, args))
    assert.ok(refusal, name)
    return refusal
  }
  let writes = 0
  const write = (name, args) => read(name, { ...args, idempotency_key: 'week-' + ++writes })
  const owner = what => trace.push({ owner: what })
  try {
    // Find the books. Every ID the bookkeeper uses below came from an answer.
    const { accounts, banks } = await read('books.inspect')
    const account = Object.fromEntries(accounts.map(a => [a.code, a.id]))
    const checking = banks.find(b => b.number_last4 === '4410').id, card = banks.find(b => b.number_last4 === '7702').id

    // Three supplier bills. December's insurance is held as prepaid.
    const wrong = await refused('journal.record', { date: week.bills.pike.billDate, memo: 'Pike Parts Supply PP-7741', idempotency_key: 'wrong-door',
      lines: [{ accountId: account['6600'], debit: '864.20' }, { accountId: account['2000'], credit: '864.20' }] })
    assert.equal(wrong.code, 'control_account')
    assert.match(wrong.next, /pantry\.bill\.record/)
    const enter = ({ amount, text, ...facts }, supplier, code, description) => ({ ...facts, supplier,
      lines: [{ accountId: account[code], amount, description }], source: document(facts.reference + '.txt', text) })
    const bills = {}
    for (const [key, ...facts] of [['pike', 'Pike Parts Supply', '6600', 'Door rollers and cable'],
      ['brightwell', 'Brightwell Uniforms', '6700', 'Six jackets'], ['meridian', 'Meridian Mutual', '1300', 'December liability cover']]) {
      bills[key] = await write('bill.record', enter(week.bills[key], ...facts))
      assert.deepEqual([bills[key].status, bills[key].evidence], [key === 'pike' ? 'awaiting-owner' : 'posted', 'attached'])
    }
    const waiting = await read('close.inspect', { period: '2026-11' })
    assert.deepEqual(waiting.stops.find(s => s.check === 'drafts').items, [{ kind: 'bill', id: bills.pike.id }])
    owner('Approves and posts the Pike bill, which company rules keep for the owner.')
    const revision = async () => (await h.view('sales')).bills.find(b => b.id === bills.pike.id).revision
    await h.command('bill.record', { id: bills.pike.id, revision: await revision() }, undefined, 409)
    await h.command('bill.approve', { id: bills.pike.id, revision: await revision() })
    await h.command('bill.record', { id: bills.pike.id, revision: await revision() })
    const again = enter(week.bills.pike, 'pike parts supply', '6600', 'Door rollers and cable')
    assert.equal((await refused('bill.record', { ...again, idempotency_key: 'twice' })).code, 'bill_exists')
    assert.equal((await refused('bill.record', { ...again, supplier: 'Unknown Ltd', idempotency_key: 'unknown' })).code, 'supplier_unavailable')
    const paid = { billId: bills.brightwell.id, bankAccountId: checking, date: '2026-11-30', amount: '310.00', reference: 'BU-118' }
    // The ledger account of the same bank is the wrong ID, and the answer says which one to give.
    assert.match((await refused('bill.payment.record', { ...paid, bankAccountId: account['1000'], idempotency_key: 'ledger-id' })).next, /ID from banks in pantry\.books\.inspect/)
    await write('bill.payment.record', paid)

    // Two customers paid, one of them short. The bookkeeper leaves the rest open.
    const receivable = await read('receivables.aging', { asOf: '2026-11-30' })
    const open = amount => receivable.invoices.find(i => i.open === amount).invoiceId
    assert.equal(open(325000), sales.halden.id)
    await write('receipt.record', { invoiceId: open(325000), bankAccountId: checking, date: '2026-11-24', amount: '3200.00', reference: 'HALDEN HOTEL' })
    await write('receipt.record', { invoiceId: open(64000), bankAccountId: checking, date: '2026-11-25', amount: '640.00', reference: 'CARD SETTLEMENT' })

    owner('Credits Sable Court 180.00 for an overcharge and returns the money from the bank.')
    await invoice(customers.sable, '2026-11-26', 'Inspection overcharge', '180', sales.sable.id)
    const { sales: issued } = await read('investigation.inspect', { period: '2026-11', asOf: '2026-11-30' })
    await write('refund.record', { creditId: issued.find(s => s.kind === 'credit').id, bankAccountId: checking, date: '2026-11-27', amount: '180.00', reason: 'Inspection overcharge returned' })

    // Two subscriptions on the card, each with its receipt.
    for (const [date, memo, amount, receipt] of [['2026-11-24', 'FieldRoute scheduling', '89.00', 'fieldroute'], ['2026-11-25', 'Tallyline phone', '45.00', 'tallyline']]) {
      const posted = await write('journal.record', { date, memo, source: document(receipt + '.txt', week.receipts[receipt]),
        lines: [{ accountId: account['6200'], debit: amount }, { accountId: account['2100'], credit: amount }] })
      assert.equal(posted.evidence, 'attached')
    }

    // Both statements. Match what the books explain, and add the two fees.
    const statements = { checking: (await write('statement.import', { bankAccountId: checking, ...week.checking })).id,
      card: (await write('statement.import', { bankAccountId: card, ...week.card })).id }
    const match = async (statement, fees = {}) => {
      const { lines, postings } = await read('statement.inspect', { id: statement })
      for (const line of lines.filter(l => !l.match_id)) {
        const fee = fees[line.amount_cents] ?? 0
        const posting = postings.find(p => !p.match_id && p.amount === line.amount_cents + fee && p.entry_date === line.posted_date)
        if (!posting && fee !== -line.amount_cents) continue
        await write('match.record', { bankLineIds: [line.id], journalLineIds: posting ? [posting.id] : [],
          create: fee ? [{ type: 'fee', accountId: account['6400'], amount: (fee / 100).toFixed(2), memo: posting ? 'Card processing' : 'Account fee' }] : [] })
      }
    }
    await match(statements.checking, { 62114: 1886, [-1200]: 1200 })
    await match(statements.card)
    await write('close.prepare', { period: '2026-11' })

    // The month cannot close. Pantry names the two lines and who can answer.
    const blocked = await read('close.inspect', { period: '2026-11' })
    assert.equal(blocked.ready, false)
    assert.deepEqual(blocked.stops.map(s => [s.check, s.who]), [['bank', 'bookkeeper'], ['tasks', 'bookkeeper']])
    const unexplained = blocked.stops[0].items.flatMap(b => b.statements.flatMap(s => s.unmatched)).sort((a, b) => a.amount - b.amount)
    assert.deepEqual(unexplained.map(l => [l.date, l.amount]), [['2026-11-27', -21460], ['2026-11-30', 37500]])
    assert.match(blocked.stops[0].how, /Ask the owner/)
    // What came in that week, by the day it arrived, with what went back beside it. The bank shows 375.00 more that nobody has explained yet.
    const { moneyReceived: came } = await read('receivables.aging', { asOf: '2026-11-30', receivedFrom: '2026-11-24' })
    assert.deepEqual([came.currencies.length, came.receivedTotal, came.givenBackTotal, came.feesKept], [1, 384000, 18000, 1886])
    assert.deepEqual([came.received, came.givenBack].map(list => list.map(p => [p.date, p.amount])), [[['2026-11-24', 320000], ['2026-11-25', 64000]], [['2026-11-27', 18000]]])
    assert.deepEqual([came.received[0].invoices.length, came.notInBooks.count, came.notInBooks.amount], [1, 1, 37500])
    assert.equal((await read('receivables.aging', { asOf: '2026-11-30' })).moneyReceived, undefined)
    const early = await refused('period.lock', { period: '2026-11', idempotency_key: 'early' })
    assert.equal(early.code, 'close_not_ready')
    assert.match(early.next, /Bank accounts reconciled; Review tasks done/)

    owner('Answers both. The 214.60 at Harbor 44 fed the crew on a night job. The 375.00 is personal money put into the business.')
    const lunch = await write('journal.record', { date: '2026-11-27', memo: 'Crew meal, night job, per owner',
      lines: [{ accountId: account['6900'], debit: '214.60' }, { accountId: account['2100'], credit: '214.60' }] })
    await write('journal.record', { date: '2026-11-30', memo: 'Owner contribution, per owner',
      lines: [{ accountId: account['1000'], debit: '375.00' }, { accountId: account['3000'], credit: '375.00' }] })
    await match(statements.checking)
    await match(statements.card)
    for (const statementId of Object.values(statements)) await write('reconciliation.complete', { statementId })
    const receiptless = await read('close.inspect', { period: '2026-11' })
    assert.deepEqual(receiptless.stops.map(s => s.check), ['card-receipts', 'tasks'])
    assert.deepEqual(receiptless.stops[0].items, [{ kind: 'journal', id: lunch.id, date: '2026-11-27', amount: 21460 }])

    owner('Has no receipt for the meal and records why.')
    await h.command('receipt.not-needed', { entryId: lunch.id, reason: 'Paid at the counter on a night job. No receipt kept.' })

    // The three reviews, each against the report it names, then the lock.
    const [ar, ap] = [await read('receivables.aging', { asOf: '2026-11-30' }), await read('payables.aging', { asOf: '2026-11-30' })]
    assert.deepEqual([ar.agrees, ar.subledger, ap.agrees, ap.subledger], [true, 5000, true, 138420])
    for (const task of (await read('close.inspect', { period: '2026-11' })).tasks)
      await write('close.task', { id: task.id, revision: task.revision, done: true, note: 'Checked both agings and the reconciled statements for November.' })
    const ready = await read('close.inspect', { period: '2026-11' })
    assert.deepEqual([ready.ready, ready.stops], [true, []])
    await write('period.lock', { period: '2026-11' })

    // What the owner hears, from the signed reports alone.
    const profit = async (from, to) => {
      const { figure, ties, rows } = await read('report.inspect', { report: 'profit-and-loss', line: 'net-income', from, to, basis: 'accrual' })
      assert.ok(ties)
      const byAccount = {}
      for (const row of rows) byAccount[row.account] = (byAccount[row.account] ?? 0) + row.amount
      return { net: figure, byAccount }
    }
    const november = await profit('2026-11-01', '2026-11-30'), october = await profit('2026-10-01', '2026-10-31')
    assert.deepEqual(november, { net: 673634, byAccount: { 4000: 969000, 6100: -140000, 6200: -13400, 6400: -3086, 6600: -86420, 6700: -31000, 6900: -21460 } })
    assert.deepEqual(october, { net: 135000, byAccount: { 4000: 480000, 6000: -90000, 6100: -140000, 6600: -115000 } })
    const cash = await read('cash_flow.inspect', { from: '2026-11-01', to: '2026-11-30' })
    assert.deepEqual([cash.opening, cash.closing, cash.ties, cash.currentThrough], [1335000, 2162414, true, '2026-11-30'])
    const native = await h.view('reports/profit-and-loss?from=2026-11-01&to=2026-11-30&basis=accrual')
    assert.equal(native.netIncome ?? native.net, november.net)
    assert.equal((await h.view('close/2026-11')).status, 'locked')
    assert.deepEqual(h.mail, [])
    trace.push({ report: { november, october, cash: cash.closing, owedByCustomers: ar.subledger, owedToSuppliers: ap.subledger } })
    assert.equal(acct['6900'], account['6900'])
  } finally {
    if (process.env.PANTRY_TRACE) await writeFile(process.env.PANTRY_TRACE, JSON.stringify(trace, null, 2) + '\n')
  }
}
