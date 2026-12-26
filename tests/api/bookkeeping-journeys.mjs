import { courseMonth } from './course-month.mjs'
import { paymentLinkMonth } from './payment-link-month.mjs'
import { heldCardSales } from './held-card-sales.mjs'
import { moneyDay, moneyDayFile } from './money-day-journey.mjs'
import { firstMonthAfterAMove } from './first-month-after-a-move.mjs'
import { cardSaleOnceMonth } from './card-sale-once-month.mjs'
import { cardSaleOnceRecorded } from './card-sale-once-recorded.mjs'
import { cardSaleOnceFaults } from './card-sale-once-faults.mjs'
import stripe from './conformance-stripe.mjs'
import { monthEndWeek } from './month-end-week.mjs'
import { moveInCompare } from './move-in-compare.mjs'
import { moveInExports, moveInHolds } from './move-in-guards.mjs'
import { moveInForeign, moveInPaidAhead } from './move-in-foreign.mjs'
import { moveInTables } from './move-in-tables.mjs'
import { moveInOtherBooks } from './move-in-other-books.mjs'
import { moveInWeek } from './move-in-week.mjs'
import { depositMonth } from './deposit-month.mjs'
import { dollarSupplier, poundStudio } from './foreign-month.mjs'
import { dollarCardStatements } from './foreign-statement-month.mjs'
import { printedBalances } from './printed-balances.mjs'
import { taxCorrections } from './tax-corrections.mjs'
import { everydayRepeats } from './everyday-repeats.mjs'
import { hoursOnce } from './hours-once.mjs'
import { canadianNames } from './canadian-names.mjs'
import { australianQuarter, invoiceSending, irishQuarter, newZealandQuarter } from './vat-quarter.mjs'
import { claimedByJournal, filedWithJournal, takingsByJournal } from './journal-tax.mjs'
import { billFiles } from './bill-files.mjs'
import { givenByHand } from './given-by-hand.mjs'
import { plainDrafts } from './plain-drafts.mjs'
import { repeatingDrafts } from './repeating-drafts.mjs'
import { payoutActivity, payoutCutoff, payoutLock, payoutOrder } from './payout-activity.mjs'
import { feeReversal, mixedFees } from './payout-fee-reversal.mjs'
import { transferReversal } from './payout-transfer-reversal.mjs'
import { coursePayoutMonth, shopPayoutMonth } from './payout-months.mjs'
import { bankFileTwice, twoToolsMonth } from './two-tools-month.mjs'
import { missingCostsMonth, missingCostsOnce } from './missing-costs-month.mjs'
import { joinedMonth, typedThenSent } from './joined-month.mjs'
import { bookedOnce, ownConnectionOnce } from './booked-once.mjs'
import { projectionBills,projectionCloses, projectionCutover, projectionUnsupported } from './mcp-projection-dates.mjs'
import { projectionScope, projectionDecisions, projectionErasure } from './mcp-projection-authority.mjs'
import { projectionJourney, projectionReversals, projectionCoverage } from './mcp-cash-projection.mjs'
import { allocationDates, concurrentApplications, legacyOverlap, mixedApplications, openingDates } from './mcp-allocation-dates.mjs'
import { revokedApproval } from './agent-outcomes.mjs'
import { agingControls } from './mcp-aging-controls.mjs'
import { payableDecisions, payableScope } from './mcp-payables-authority.mjs'
import { payableJourney, payableOpening } from './mcp-payables.mjs'
import { agingAuthority } from './mcp-aging-authority.mjs'
import { agingGaps, agingJourney } from './mcp-receivables.mjs'
import { cashFlowAuthority, cashFlowJourney } from './mcp-cash-flow.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { carried, firstMailOnToday, moneyOnToday, readable } from './owner-today.mjs'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { resolveArgs } from '../../src/modules/agent-door/conformance/protocol.mjs'
import { validateAgentSurface } from '../../src/modules/agent-door/conformance/surface.mjs'
import surface from '../../agent-surface.json' with { type: 'json' }
import { businessInstallation } from './business-installation.mjs'
import prepare from './bookkeeping-fixtures.mjs'
import { standingScenario } from './standing-journey.mjs'
import { books } from './harness.mjs'
import { firstMonth } from './first-month.mjs'
import { publishedGrants } from './published-grants.mjs'
import { routineJourneys } from './close-routine.mjs'
import { packetJourneys } from './close-packet.mjs'
import { currencyJourneys } from './close-packet-currency.mjs'
import { checkApprovalDisplay, commitmentDisplay } from './commitment-display.mjs'

const error = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
const check = (r, name) => {
  assert.equal(r.status, 200, name)
  assert.equal(error(r)?.code, undefined, name + ' ' + error(r)?.code)
  return r.value.result.structuredContent
}

async function connect(t, policy) {
  const installation = await businessInstallation(t, { entry: t.entry, outbound: stripe.fetch })
  const { h, pair, adopt, mcp } = installation
  await pair()
  await adopt(policy)
  const call = (name, args, token) => mcp('tools/call', { name, arguments: args }, token)
  const audit = () => h.db.prepare('SELECT count(*) n FROM pt_audit').first('n')
  return { ...installation, call, audit }
}

async function decide(h, id, status = 200) {
  const path = '/agents/api/approvals/' + id, session = { cookie: h.owner }
  const { revision, summary_sha256 } = (await h.send(path, undefined, session)).value.approval
  const response = await h.send(path + '/approve', { revision, summary_sha256 }, session)
  assert.equal(response.status, status)
  return status === 200 ? response.value.approval : response.value
}

async function reviewed(t) {
  const validation = validateAgentSurface(surface, { contract: await readFile('CONTRACT.md', 'utf8') })
  assert.deepEqual(validation.points.filter(p => !p.ok), [])
  const { h, call, audit, mcp, company, today } = await connect(t, heldPolicy())
  const { tools } = (await mcp('tools/list', {})).value.result
  assert.deepEqual(tools.map(t => t.name).sort(), surface.tools.map(t => t.name).sort())
  const { values: fixtures } = await prepare({ origin: h.origin, cookie: h.owner, request: fetch }), byPeople = h.mail.length
  const outputs = new Map()
  for (const step of surface.journey) {
    const def = surface.tools.find(tool => tool.name === step.tool), listed = tools.find(tool => tool.name === step.tool)
    const args = resolveArgs(step.args, outputs, { fixtures })
    if (!def.readOnly) args.idempotency_key = step.id
    const before = await audit()
    let response = await call(step.tool, args)
    // The first mail an agent starts waits for the owner, whichever class starts it.
    if (listed._meta['com.runeditrun/standing'] || ['commitment', 'sensitive', 'external', 'money'].some(cls => def.classes.includes(cls))) {
      assert.equal(error(response)?.code, 'approval_required', step.tool + ' ' + error(response)?.code)
      assert.equal(await audit(), before)
      const { id } = error(response).approval
      if (step.id === 'receipt-record') {
        const bearer = await accessToken(company)
        assert.equal((await h.send('/agents/api/approvals/' + id + '/approve', {}, { headers: { authorization: 'Bearer ' + bearer } })).status, 403)
        await h.restart()
      }
      const commitment = step.expect.find(c => c.class === 'commitment')
      const seen = (await today(carried(response))).value
      readable(seen, listed.title, commitment?.facts)
      if (commitment) await checkApprovalDisplay(h, id, commitment.facts)
      // The owner decides from the page alone: it says what the customer is asked to pay, and when.
      if (step.id === 'invoice-send') assert.match(JSON.stringify((await h.send('/agents/api/approvals/' + id, undefined, { cookie: h.owner })).value.approval.summary), /Email invoice INV-\d+, \d+\.\d\d USD due \d{4}-\d\d-\d\d, to 1 billing contact/)
      const approval = await decide(h, id)
      assert.equal(approval.state, 'executed', step.tool + ' ' + approval.code)
      response = await call(step.tool, args)
    } else assert.ok(response.value.result?._meta?.['com.runeditrun/review'], step.tool)
    const value = check(response, step.tool)
    const classes = response.value.result._meta['com.runeditrun/decision'].classes
    assert.deepEqual(classes.map(c => c.class).sort(), step.expect.map(c => c.class).sort())
    for (const expected of step.expect) if (expected.facts)
      assert.deepEqual(classes.find(c => c.class === expected.class).facts, expected.facts, step.tool)
    outputs.set(step.id, value)
  }
  assert.equal((await h.view('close/' + fixtures.books.period)).status, 'locked')
  const action = await h.db.prepare("SELECT detail FROM pt_audit WHERE action='period.lock' AND actor_kind='agent'").first()
  const { business } = JSON.parse(action.detail)
  assert.ok(business.operation && business.policySequence === company.seq)
  assert.deepEqual(business.approvers, [business.sponsor])
  assert.equal(await h.db.prepare("SELECT count(*) n FROM pt_approvals WHERE actor_email LIKE 'agent:%'").first('n'), 0)
  const sale = await mcp('resources/read', { uri: 'pantry://invoice/' + fixtures.books.sale })
  assert.equal(JSON.parse(sale.value.result.contents[0].text).record.open_cents, 1000)
  const native = (await h.view('sales')).invoices.find(i => i.id === fixtures.books.sale)
  assert.equal(native.open_cents, 1000)
  const reversal = outputs.get('journal-reverse')
  const resource = await mcp('resources/read', { uri: 'pantry://journal/' + reversal.id })
  assert.equal(JSON.parse(resource.value.result.contents[0].text).record.reverses_id, outputs.get('journal-record').id)
  assert.equal(await h.db.prepare('SELECT count(*) FROM pt_notifications').first('count(*)'), 0)
  // The approved send is the only email, to the one contact on file, however often it was asked for.
  assert.deepEqual(h.mail.slice(byPeople).map(m => m.to), [['customer-1@example.test']])
  assert.ok(h.mail[byPeople].subject.includes(outputs.get('invoice-send').number))
}

async function autonomous(t) {
  const { h, mcp, call, company, audit, adopt } = await connect(t, autonomousPolicy())
  const run = async (name, args, token) => check(await call('pantry.' + name, args, token), name)
  const read = async (uri, token) => {
    const r = await mcp('resources/read', { uri }, token)
    assert.equal(error(r)?.code, undefined, uri)
    const [part] = r.value.result.contents
    assert.equal(part._meta['com.runeditrun/untrusted'], true)
    return JSON.parse(part.text)
  }
  await h.command('notification.preferences', { billApproval: false, paymentReceived: false })
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Checking', institution: 'Test Bank', accountId: acct['1000'],
    numberLast4: '1234', openingDate: '2026-10-31', openingBalance: '0' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Private client' })
  async function issue(rate, creditFor) {
    const draft = await h.command('invoice.save-draft', {
      customerId: customer.id, issueDate: creditFor ? '2026-11-06' : '2026-11-01', ...(creditFor ? { kind: 'credit', creditFor } : {}),
      lines: [{ description: 'Private work', quantity: '1', rate, accountId: acct['4000'], taxCode: 'exempt' }],
    })
    await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
    return h.command('invoice.issue', { id: draft.id })
  }
  const invoice = await issue('1000')
  const receipt = { invoiceId: invoice.id, date: '2026-11-02', amount: '400', bankAccountId: bank.id, reference: 'Private receipt', idempotency_key: 'receipt' }
  // Money is recorded only from a call the agent got right. Each refusal names
  // the argument, writes nothing and leaves the key for the corrected call.
  const untouched = await audit()
  const invented = error(await call('pantry.receipt.record', { ...receipt, emailCustomer: true }))
  assert.deepEqual([invented.code, invented.arguments], ['undeclared_arguments', ['emailCustomer']])
  const nested = error(await call('pantry.journal.record', { date: '2026-11-02', memo: 'Synthetic fee', idempotency_key: 'nested',
    lines: [{ accountId: acct['6400'], debit: 12 }, { accountId: acct['1000'], credit: '12.00' }] }))
  assert.deepEqual([nested.code, nested.field, nested.problems.length], ['invalid_arguments', 'lines[0].debit', 1])
  assert.equal(await audit(), untouched)
  const paid = await run('receipt.record', receipt)
  const balance = await run('receipt.record', { ...receipt, date: '2026-11-04', amount: '600', idempotency_key: 'remainder' })
  const credit = await issue('100', invoice.id)
  const refundArgs = { creditId: credit.id, bankAccountId: bank.id, date: '2026-11-07', amount: '100',
    reason: 'Private return', idempotency_key: 'refund' }
  const refund = await run('refund.record', refundArgs)
  assert.equal(error(await call('pantry.refund.record', { ...refundArgs, idempotency_key: 'over-refund' })).code, 'books_conflict')
  const file = { bankAccountId: bank.id, fileName: 'bank.csv', content: 'Date,Description,Amount\n2026-11-08,Private settlement,870.00\n',
    opening: '0', closing: '870', start: '2026-11-01', end: '2026-11-30', confirmLast4: '1234' }
  const { id } = await run('statement.import', { ...file, idempotency_key: 'import' })
  const { record: { lines, postings, ready } } = await read('pantry://statement/' + id)
  assert.equal(ready, false)
  assert.deepEqual(postings.map(p => p.amount), [40000, 60000, -10000])
  const investigation = { period: '2026-11', asOf: file.end }
  const findings = await run('investigation.inspect', investigation)
  assert.ok(findings.issues.some(i => i.kind === 'unmatched-deposit' && i.links[0].uri === 'pantry://bank-line/' + lines[0].id))
  assert.deepEqual(findings.sales.map(i => i.id), [invoice.id, credit.id])
  assert.doesNotMatch(JSON.stringify(findings), /private/i)
  const match = await run('match.record', { bankLineIds: [lines[0].id], journalLineIds: postings.map(p => p.id),
    create: [{ type: 'fee', amount: '30', accountId: acct['6400'] }], idempotency_key: 'match' })
  assert.ok(!(await run('investigation.inspect', investigation)).issues.some(i => i.kind === 'unmatched-deposit'))
  const completed = await run('reconciliation.complete', { statementId: id, idempotency_key: 'complete' })
  const flowOnly = await accessToken(company, { scope: 'cash-flow:read' })
  const flow = async (from, to) => {
    const result = await run('cash_flow.inspect', { from, to }, flowOnly)
    const native = await h.view('reports/cash-flow?' + new URLSearchParams({ from, to }))
    for (const key of ['opening', 'totalOperating', 'totalInvesting', 'totalFinancing', 'netChange', 'closing', 'ties'])
      assert.equal(result[key], native[key])
    assert.equal(result.bankSettlement, 'unverified')
    return result
  }
  const returnedCash = await flow(refundArgs.date, refundArgs.date)
  assert.deepEqual([returnedCash.totalOperating, returnedCash.closing, returnedCash.currentThrough], [-10000, 90000, null])
  const reconciled = await flow(file.start, file.end)
  assert.deepEqual([reconciled.netChange, reconciled.currentThrough, reconciled.currentSource], [87000, file.end, 'fully-reconciled'])
  const period = '2026-11'
  await run('close.prepare', { period, idempotency_key: 'prepare' })
  const { tasks } = await run('close.inspect', { period })
  for (const { id, revision } of tasks) await run('close.task', { id, revision, done: true, note: 'Reviewed posted figures', idempotency_key: id })
  await run('period.lock', { period, idempotency_key: 'lock' })
  const journal = async () => (await h.db.prepare(`SELECT e.id,e.prepared_kind,sum(debit_cents) debit,sum(credit_cents) credit
    FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id=e.id WHERE e.status='posted' GROUP BY e.id ORDER BY e.number`).all()).results
  const before = await journal()
  assert.deepEqual(before.map(e => e.debit), [100000, 40000, 60000, 10000, 10000, 3000])
  assert.ok(before.every(e => e.debit === e.credit))
  assert.deepEqual(before.map(e => e.prepared_kind), ['person', 'agent', 'agent', 'person', 'agent', 'agent'])
  const mark = await audit()
  const figures = basis => ({ report: 'profit-and-loss', line: 'net-income', from: file.start, to: file.end, basis })
  const detail = basis => h.view('reports/detail?' + new URLSearchParams(figures(basis)))
  const prior = { cash: await detail('cash'), accrual: await detail('accrual') }
  assert.deepEqual(await run('statement.import', { ...file, idempotency_key: 'reimport' }), { id, duplicate: true, added: 0 })
  await h.restart()
  assert.deepEqual(await run('receipt.record', receipt), paid)
  const source = await read('pantry://invoice/' + encodeURIComponent(invoice.number))
  assert.equal(source.record.open_cents, 0)
  assert.deepEqual(source.links.map(l => l.uri), ['pantry://payment/' + paid.id, 'pantry://payment/' + balance.id, 'pantry://refund/' + refund.id])
  assert.deepEqual(source.links.slice(0, 2).map(l => l.applied_cents), [40000, 60000])
  const bankUri = 'pantry://bank-line/' + lines[0].id
  for (const l of source.links) assert.deepEqual((await read(l.uri)).links, [{ rel: 'bank-line', uri: bankUri }])
  const deposit = await read(bankUri)
  assert.equal(deposit.record.match_id, match.id)
  assert.equal(deposit.record.amount_cents, 87000)
  const [fee, proof] = await Promise.all(deposit.links.map(l => read(l.uri)))
  assert.equal(fee.record.amount_cents, 3000)
  assert.equal(fee.links[0].uri, bankUri)
  assert.equal(proof.record.id, completed.id)
  assert.equal((await read(proof.links[0].uri)).record.status, 'locked')
  const returned = (await read(source.links[2].uri)).record
  const sale = await h.view('reports/record/invoice/' + invoice.id)
  assert.deepEqual(sale.links.map(l => l.id).sort(), [paid.id, balance.id, credit.id, returned.journal_id, fee.record.id].sort())
  for (const path of ['invoice/' + credit.id, 'payment/' + paid.id, 'entry/' + returned.journal_id, 'entry/' + fee.record.id]) {
    const record = await h.view('reports/record/' + path)
    assert.deepEqual(record.bank.map(b => [b.id, b.matchId, b.reconciliationId]), [[lines[0].id, match.id, completed.id]])
  }
  const reportOnly = await accessToken(company, { scope: 'reports:inspect' })
  for (const basis of ['cash', 'accrual']) {
    const args = figures(basis)
    const native = await detail(basis)
    assert.deepEqual(native, prior[basis])
    const report = await run('report.inspect', args)
    for (const d of [native, report]) assert.deepEqual([d.figure, d.total, d.ties], [87000, 87000, true])
    const cash = basis === 'cash'
    assert.deepEqual(native.rows.map(r => r.amount), cash ? [40000, 60000, -10000, -3000] : [100000, -10000, -3000])
    for (const row of native.rows) assert.deepEqual(row.bank.map(b => [b.id, b.reconciled]), [[lines[0].id, true]])
    const paidLinks = cash ? source.links.slice(0, 2).map(l => l.uri) : ['pantry://invoice/' + invoice.id]
    for (const [i, uri] of [...paidLinks, source.links[2].uri, deposit.links[0].uri].entries())
      assert.ok(report.rows[i].links.some(l => l.uri === uri))
    assert.doesNotMatch(JSON.stringify(report), /private/i)
    assert.ok((await run('report.inspect', args, reportOnly)).rows.every(row => !row.links.length))
  }
  for (const [parent, scope, hidden] of [['pantry://invoice/' + invoice.id, 'invoices:read', source.links[2].uri],
    [bankUri, 'bank-lines:read', deposit.links[0].uri]]) {
    const token = await accessToken(company, { scope })
    assert.deepEqual((await read(parent, token)).links, [])
    assert.equal((await mcp('resources/read', { uri: hidden }, token)).status, 403)
  }
  assert.equal(error(await call('pantry.reconciliation.undo', { statementId: id, reconciliationIds: [completed.id],
    reason: 'Locked', idempotency_key: 'undo' })).code, 'period_locked')
  assert.equal(error(await call('pantry.journal.record', { date: '2026-11-15', memo: 'Closed',
    lines: [{ accountId: acct['6400'], debit: '1' }, { accountId: acct['6200'], credit: '1' }], idempotency_key: 'closed' })).code, 'period_locked')
  await adopt({ ...autonomousPolicy(), rules: [...autonomousPolicy().rules, { id: 'deny', class: 'sensitive', do: 'blocked' }] })
  const uri = 'pantry://invoice/' + invoice.id
  const old = await accessToken(company, { scope: 'invoices:read' })
  assert.equal(error(await mcp('resources/read', { uri }, old)).code, 'policy_blocked')
  const routine = await accessToken(company, { scope: 'invoices:read investigations:read' })
  const { missingGrants, ...unlinked } = await read(uri, routine)
  assert.deepEqual(unlinked, { record: source.record, links: [] })
  assert.deepEqual(missingGrants.map(grant => grant.scope), ['payments:read', 'refunds:read'])
  assert.deepEqual(await journal(), before)
  assert.equal(await audit(), mark)
  assert.deepEqual(h.mail, [])
}

async function historicalInvestigation(h, acct, call, company) {
  const bank = await h.command('bank-account.save', { name: 'Checking', institution: 'Test Bank', accountId: acct['1000'],
    numberLast4: '9876', openingDate: '2026-01-01', openingBalance: '0' })
  check(await call('pantry.statement.import', { bankAccountId: bank.id, fileName: 'history.csv', confirmLast4: '9876',
    start: '2026-01-02', end: '2026-01-31', opening: '0', closing: '-6', idempotency_key: 'history',
    content: 'Date,Description,Amount\n2026-01-03,Private vendor,-3.00\n2026-01-04,Private vendor,-3.00\n' }), 'history')
  const scope = await accessToken(company, { scope: 'investigations:read' })
  const args = { period: '2026-01', asOf: '2026-10-31' }
  const { issues } = check(await call('pantry.investigation.inspect', args, scope), 'historic charges')
  assert.equal(issues.filter(i => i.kind === 'duplicate-payment').length, 1)
  assert.ok(issues.every(i => i.links.length === 0))
  assert.doesNotMatch(JSON.stringify(issues), /private/i)
}

async function restricted(t) {
  const standard = { ...autonomousPolicy(), rules: [{ id: 'read', class: 'standard', do: 'autonomous' }] }
  const { h, company, call, adopt, audit, pair, mcp } = await connect(t, standard)
  const { acct } = await books(h)
  const posting = { date: '2026-10-12', memo: 'Reclassify fee', lines: [
    ...Array.from({ length: 200 }, () => ({ accountId: acct['6400'], debit: '0.11' })),
    { accountId: acct['6200'], credit: '22' },
  ] }
  const post = (key, token) => call('pantry.journal.record', { ...posting, idempotency_key: key }, token)
  assert.equal(error(await post('unset')).code, 'policy_unset')
  await adopt(autonomousPolicy())
  const legacy = await accessToken(company, { scope: 'setup:read invoices:read payments:read' })
  assert.deepEqual((await mcp('resources/templates/list', {}, legacy)).value.result.resourceTemplates.map(r => r.uriTemplate),
    ['pantry://invoice/{id}', 'pantry://payment/{id}'])
  assert.equal((await post('outside', legacy)).status, 403)
  assert.equal((await call('pantry.report.inspect', {}, legacy)).status, 403)
  const done = check(await post('first'), 'first')
  const uri = 'pantry://journal/' + done.id
  const posted = await mcp('resources/read', { uri })
  assert.equal(JSON.parse(posted.value.result.contents[0].text).record.lines.length, 201)
  assert.equal((await mcp('resources/read', { uri }, legacy)).status, 403)
  assert.equal((await post('first', legacy)).status, 403)
  await historicalInvestigation(h, acct, call, company)
  const mark = await audit()
  const limited = { ...autonomousPolicy(), rules: [
    { id: 'block', class: 'commitment', do: 'blocked' },
    { id: 'small', class: 'commitment', max: { amount: 2199, currency: 'USD' }, do: 'autonomous' },
    ...autonomousPolicy().rules,
  ] }
  await adopt(heldPolicy())
  const pending = error(await post('pending')).approval
  await adopt(limited)
  assert.equal((await decide(h, pending.id)).code, 'policy_blocked')
  for (const key of ['first', 'fresh']) assert.equal(error(await post(key)).code, 'policy_blocked')
  await adopt(autonomousPolicy(), { paused: true })
  assert.equal(error(await post('paused')).code, 'agents_paused')
  await adopt(heldPolicy())
  const waiting = error(await post('waiting')).approval
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  assert.equal((await decide(h, waiting.id, revokedApproval.status)).code, revokedApproval.code)
  for (const key of ['first', 'fresh']) assert.equal((await post(key)).status, 401)
  assert.equal((await mcp('resources/read', { uri })).status, 401)
  const renewed = await accessToken(company, { consent: 'fresh-consent' })
  assert.equal((await mcp('resources/read', { uri }, renewed)).status, 200)
  await pair(true)
  assert.equal((await post('stopped', renewed)).status, 401)
  assert.equal((await mcp('resources/read', { uri }, renewed)).status, 401)
  assert.equal(await audit(), mark)
}

async function volume(t) {
  const { h, call } = await connect(t, autonomousPolicy())
  const { acct, permission } = await standingScenario(h, { lines: 402 })
  const [grant] = (await h.view('agent-permissions')).permissions
  assert.equal(grant.metrics.actions, 201)
  assert.equal(grant.sample.length, 5)
  await h.command('agent-permission.revoke', permission)
  assert.equal((await h.command('agent-permission.run', {})).filed, 0)
  const { statements } = check(await call('pantry.books.inspect', {}), 'books')
  const evidence = check(await call('pantry.statement.inspect', { id: statements[0].id }), 'statement')
  assert.ok(evidence.blockers.some(b => b.kind === 'opening-date' && b.amount === null))
  const ids = evidence.lines.filter(l => !l.match_id).map(l => l.id)
  assert.equal(ids.length, 201)
  const create = Array.from({ length: 21 }, (_, i) => ({ type: 'fee', accountId: acct['6400'], amount: i < 20 ? '50' : '10' }))
  const args = { bankLineIds: ids.slice(0, 101), journalLineIds: [], create, idempotency_key: 'batch' }
  const { id } = check(await call('pantry.match.record', args), 'batch')
  const count = table => h.db.prepare('SELECT count(*) n FROM ' + table + ' WHERE match_id=?').bind(id).first('n')
  assert.equal(await count('pt_match_bank_lines'), 101)
  assert.equal(await count('pt_match_created_entries'), 21)
}

/** A month of sales carried from another tool, then carried again by a session with no earlier keys. */
async function repeatedMonth(t) {
  const { h, call } = await connect(t, autonomousPolicy())
  await h.command('notification.preferences', { billApproval: false, paymentReceived: false })
  const { acct } = await books(h)
  const bank = async (name, accountId, numberLast4) => (await h.command('bank-account.save', { name, institution: 'Test Bank', accountId,
    numberLast4, openingDate: '2026-10-31', openingBalance: '0' })).id
  const clearingAccount = await h.command('account.save', { code: '1050', name: 'Card clearing', type: 'asset', subtype: 'bank' })
  const checking = await bank('Checking', acct['1000'], '1234'), clearing = await bank('Card clearing', clearingAccount.id, '0000')
  const connection = async name => (await h.command('integration.create', { name,
    scopes: ['contacts:write', 'invoices:write', 'bills:write', 'payments:write', 'journals:write', 'post'] })).token
  const first = await connection('Billing'), replacement = await connection('Billing replacement')
  const send = async (token, path, body, key, status = 200) => {
    const r = await h.send('/api/pantry/integration/v1/' + path, body, { headers: { authorization: 'Bearer ' + token, ...(key ? { 'idempotency-key': key } : {}) } })
    assert.equal(r.status, status, path + ' ' + JSON.stringify(r.value))
    return r.value
  }
  const customer = await send(first, 'contacts', { kind: 'customer', name: 'Private client', externalId: 'c-1' }, 'contact')
  const sale = (number, rate = '1000') => ({ number, customerId: customer.id, issueDate: '2026-11-02', post: true,
    lines: [{ description: 'Work', quantity: '1', rate, accountId: acct['4000'], taxCode: 'exempt' }] })
  const invoice = await send(first, 'invoices', sale('S-1', '2000'), 'invoice'), other = await send(first, 'invoices', sale('S-2'), 'other')
  const money = (bankAccountId, reference, amount, ...targets) => ({ direction: 'received', contactId: customer.id, date: '2026-11-05', amount,
    bankAccountId, reference, allocations: targets.map(targetId => ({ targetId, amount })) })
  const partial = money(checking, 'ACH-1', '400', invoice.id), card = money(clearing, 'pi_1', '600', invoice.id), advance = money(checking, 'ACH-2', '250')
  const fee = { date: '2026-11-05', memo: 'Card fee txn_1', post: true,
    lines: [{ accountId: acct['6400'], debit: '17.70' }, { accountId: clearingAccount.id, credit: '17.70' }] }
  const work = [['invoices', sale('S-1', '2000')], ['payments', partial], ['payments', card], ['payments', advance], ['journals', fee]]
  const ids = [invoice.id]
  for (const [i, [path, body]] of work.entries()) if (i) ids.push((await send(first, path, body, 'first-' + i)).id)
  const totals = () => h.db.prepare(`SELECT a.code, sum(l.debit_cents - l.credit_cents) cents FROM pt_journal_lines l
    JOIN pt_accounts a ON a.id = l.account_id GROUP BY a.code ORDER BY a.code`).all().then(r => r.results)
  const before = await totals()
  for (const [i, [path, body]] of work.entries())
    assert.match((await send(replacement, path, body, 'again-' + i, 409)).error, new RegExp(ids[i]), path + ' names the existing record')
  await send(replacement, 'payments', { ...partial, allocations: [] }, 'again-unapplied', 409)
  // Other capitals make neither a payment nor a supplier's bill new.
  assert.match((await send(replacement, 'payments', { ...partial, reference: 'ach-1' }, 'again-capitals', 409)).error, new RegExp(ids[1]))
  const vendor = await send(first, 'contacts', { kind: 'vendor', name: 'Print shop', externalId: 'v-1' }, 'vendor')
  const bill = reference => ({ vendorId: vendor.id, reference, billDate: '2026-11-04', post: false, lines: [{ description: 'Cards', accountId: acct['6200'], amount: '90' }] })
  const { id: billId } = await send(first, 'bills', bill('INV-7'), 'bill')
  assert.match((await send(replacement, 'bills', bill('inv-7'), 'again-bill', 409)).error, new RegExp(billId))
  const again = await call('pantry.receipt.record', { invoiceId: invoice.id, date: '2026-11-05', amount: '400', bankAccountId: checking,
    reference: 'ACH-1', idempotency_key: 'again-door' })
  assert.equal(error(again).code, 'already_recorded')
  assert.match(JSON.stringify(error(again)), new RegExp('pantry://payment/' + ids[1]))
  const feeAgain = await call('pantry.journal.record', { ...fee, post: undefined, idempotency_key: 'fee-door' })
  assert.match(JSON.stringify(error(feeAgain)), new RegExp('already_recorded.*pantry://journal/' + ids[4]))
  assert.deepEqual(await totals(), before)

  // The other equal half of a transfer, and separate money under its own reference, still post.
  await send(first, 'payments', money(checking, 'ACH-1', '400', other.id), 'other-half')
  await send(first, 'payments', money(checking, 'ACH-3', '100', other.id), 'separate')
  const later = { date: '2026-11-06', allocations: [{ targetId: other.id, amount: '250' }] }
  const applied = await send(first, 'payments/' + ids[3] + '/allocations', later, 'apply')
  assert.deepEqual(applied.allocations.map(a => a.amount_cents), [25000])
  await send(first, 'payments/' + ids[3] + '/allocations', later, 'apply-more', 400)
  const open = async id => (await send(first, 'invoices?id=' + id)).invoices[0].open_cents
  assert.equal(await open(other.id), 25000)

  // A returned payment reopens its invoice, and the later retry pays it.
  check(await call('pantry.receipt.reverse', { paymentId: ids[2], date: '2026-11-08', reason: 'Returned', idempotency_key: 'returned' }), 'returned')
  assert.equal(await open(invoice.id), 160000)
  await send(first, 'payments', { ...card, date: '2026-11-09' }, 'retried-card')
  assert.equal(await open(invoice.id), 100000)
}

// The API shard exercises the native test entry. Run this file directly
// after building to exercise the same scenarios against the emitted Worker.
export const bookkeepingJourneys = [
  ['API-001 / PAN-06 a month carried again without its keys names the existing records and moves no balance', repeatedMonth],
  ['CASH-001 signed projection matches native weeks and moves the first shortfall', projectionJourney],
  ['CASH-001 signed projection separates intraday lows from weekly closes and private scenarios', projectionCloses],
  ['CASH-001 signed projection applies bill advances from the target through the day before reversal', projectionBills],
  ['CASH-001 signed projection dates paid history from accepted cutover', projectionCutover],
  ['CASH-001 signed projection withholds unsupported postings and dates despite balanced controls', projectionUnsupported],
  ['CASH-001 signed projection reopens reversed receipts and recomputes expected dates', projectionReversals],
  ['CASH-001 signed projection distinguishes zero and missing cash and excludes live payroll', projectionCoverage],
  ['CASH-001 signed projection enforces independent grants, summary privacy and usage', projectionScope],
  ['CASH-001 signed projection keeps private sources out of saved decisions across contact erasure', projectionErasure],
  ['CASH-001 signed projection binds exact evidence through holds, replay, revocation and Stop', projectionDecisions],
  ...['payables', 'receivables'].flatMap(report => [
    ['PAN-12 signed ' + report + ' enforce dated capacity across concurrent applications', t => concurrentApplications(t, report)],
    ['PAN-12 signed ' + report + ' apply advances on the target date and reject overlaps', t => allocationDates(t, report)],
    ['PAN-12 signed ' + report + ' keep advances separate until accepted cutover', t => openingDates(t, report)],
    ['PAN-12 signed ' + report + ' preserve credits and partial payments across a temporary overlap', t => mixedApplications(t, report)],
    ['PAN-12 signed ' + report + ' expose legacy overlaps without changing the books', t => legacyOverlap(t, report)],
  ]),
  ['PAN-12 signed receivables withhold an unsupported invoice without clearing a June gap', t => agingControls(t, 'receivables')],
  ['PAN-12 signed payables withhold an unsupported bill without clearing a June gap', t => agingControls(t, 'payables')],
  ['PAN-12 signed payables age bills and separate valuations, reversals, voids and credits across month ends', payableJourney],
  ['PAN-12 signed payables distinguish staged and ambiguous opening evidence from a control difference', payableOpening],
  ['PAN-12 signed payables require separate scope and measure actual open items', payableScope],
  ['PAN-12 signed payables bind approvals to evidence and actor across pause, revocation and Stop', payableDecisions],
  ['PAN-12 signed receivables aging agrees with native posted books across months', agingJourney],
  ['PAN-12 signed aging separates missing evidence from the control difference', agingGaps],
  ['PAN-12 signed aging measures real rows and respects independent grants, approval, revocation and Stop', agingAuthority],
  ['REPORT-003 signed cash flow matches native posted books across close and restart', cashFlowJourney],
  ['REPORT-003 cash flow requires its own grant and live installation authority', cashFlowAuthority],
  ...routineJourneys,
  ...packetJourneys,
  ...currencyJourneys,
  ['PAN-15 owner reads signed USD commitments across review, restart and period lock', t => commitmentDisplay(t, 'USD')],
  ['PAN-15 owner reads CAD commitments and unverifiable history before deciding', t => commitmentDisplay(t, 'CAD')],
  ['PAN-13 signed bookkeeper keeps the last week of a month, names what stops the close and locks it once answered', monthEndWeek],
  ['PAN-04 / PAN-06 a signed bookkeeper refunds, voids and quiets a course business’s invoices, and the books match a hand-kept ledger', courseMonth],
  ...[['start', 'from the start'], ['late', 'late'], ['never', 'never']].map(([mode, when]) =>
    ['PAN-06 a company selling by payment links finds every card sale booked once or listed, with payouts switched on ' + when, async t => {
      await paymentLinkMonth(t, mode)
      // Switched on late, the choice and an answer can also wait weeks for the owner.
      if (mode === 'late') await heldCardSales({ after: cleanup => t.after(cleanup) })
    }]),
  ['PAN-19 / PAN-06 card money that crosses a month end in UTC is in a New York company’s own month', t => moneyDay(t, 'America/New_York')],
  ['PAN-19 / PAN-06 card money and an exported payout that cross a month end in UTC are in an Auckland company’s own month', async t => {
    await Promise.all([moneyDay(t, 'Pacific/Auckland'), moneyDayFile(t)])
  }],
  ['PAN-06 / API-001 a month of card sales that Pantry, a billing tool, a shop and a person each bring is booked once, before and after the switch and the lock', cardSaleOnceMonth],
  ['PAN-06 / PAN-08 a Stripe payout the bookkeeper recorded before the switch is not booked again by Pantry', cardSaleOnceRecorded],
  ['PAN-06 / API-001 an equal cost, a typed fee, a second half by check and a long shop page each leave a card sale booked once', cardSaleOnceFaults],
  ['PAN-16 signed bookkeeper moves a company out of QuickBooks Online and keeps its first week, each item once', moveInWeek],
  ['PAN-16 signed bookkeeper moves a company out of a product without a report kit, from spreadsheet lists', moveInOtherBooks],
  ['PAN-16 a move refuses exports of another day, a second import and a bank balance that would be dropped', moveInExports],
  ['PAN-16 Pause, Stop, a removal under way and a missing sign-off hold the move, and moved credits apply once', moveInHolds],
  ['PAN-16 an owner sees a past month of the old books beside what Pantry would have done, to a hand-made table, and nothing changes', moveInCompare],
  ...['America/New_York', 'Pacific/Auckland'].map(zone => ['PAN-16 / PAN-19 a signed bookkeeper moves a company in ' + zone + ' in, keeps its first month with late card money, old invoices and euros, and locks it, each amount once', t => firstMonthAfterAMove(t, zone)]),
  ['PAN-16 / MIGRATE-007 a signed bookkeeper brings a company in from another product as tables, takes it out and brings it in again', moveInTables],
  ['PAN-16 / CURRENCY-001 an open invoice in euros and a bill in dollars keep their currency through a move and settle at the bank’s own rate', moveInForeign],
  ['PAN-06 / PAN-16 / CURRENCY-001 euros a customer paid ahead come in with a move and are set against their next invoice in euros', moveInPaidAhead],
  ['PAN-12 a signed bookkeeper keeps an Irish quarter with VAT to its hand-made ledger on both bases', irishQuarter],
  ['PAN-12 a signed bookkeeper keeps an Australian quarter with GST to its hand-made ledger on both bases', australianQuarter],
  ['PAN-10 / PAN-12 VAT in a staff claim booked by journal counts to the cent, once, and its reversal gives it back', claimedByJournal],
  ['PAN-10 / PAN-12 GST in takings and card fees of a locked month is named, and an open month counts it to the cent', takingsByJournal],
  ['PAN-10 / PAN-12 US sales tax booked by journal counts in the report and leaves a filed return as it was', filedWithJournal],
  ['CURRENCY-001 a signed bookkeeper keeps a UK month of dollar bills and a dollar sale to its hand-made ledger', poundStudio],
  ['INVOICE-006 / CURRENCY-001 money paid ahead in euros and pounds is held, set against the invoice for the work and put back when that was wrong', depositMonth],
  ['CURRENCY-001 a signed bookkeeper carries a dollar bill over an Australian month end and pays it the next month', dollarSupplier],
  ['CURRENCY-001 / PAN-08 a dollar bill paid by card meets its statement line at the bank’s rate, and nothing foreign is told as missing', dollarCardStatements],
  ['PAN-07 a bank list with printed balance rows goes in as the bank gave it, and a row that lost its amount does not', printedBalances],
  ['PAN-12 a New Zealand 15% GST code needs no state and reaches a bill, an invoice and the return figures', newZealandQuarter],
  ['PAN-12 a Canadian invoice names HST or GST as its province charges it', canadianNames],
  ['PAN-08 close sees a July sale recorded after August', t => payoutOrder(t, true)],
  ['PAN-08 close sees a July sale recorded before August', t => payoutOrder(t, false)],
  ['PAN-08 a lock keeps offsetting waits and excludes a later payout', payoutLock],
  ['PAN-08 close keeps waiting lines on their own dates across payout transfer and resolution', payoutCutoff],
  ['PAN-08 Activity counts payout lines still waiting through transfer and completion', payoutActivity],
  ['PAN-08 a reversed transfer needs a new transfer after the sale settles', transferReversal],
  ['PAN-08 a reversed transfer keeps the sale out of locked July', t => transferReversal(t, true)],
  ['PAN-08 a reversed fee payment leaves the original bill waiting for resolution', feeReversal],
  ['PAN-08 a reversed fee payment leaves locked July intact', t => feeReversal(t, true)],
  ['PAN-08 a reversed fee payment leaves distinct fees and a late sale independent', mixedFees],
  ['PAN-08 a signed bookkeeper explains a month of a Stall shop’s card payouts with GST and locks it', shopPayoutMonth],
  ['PAN-08 a signed bookkeeper explains a month of a course seller’s card payouts with VAT and locks it', coursePayoutMonth],
  ['PAN-08 / PAN-12 a profit says which costs it leaves out, and a signed bookkeeper books them from the statement to the cent', missingCostsMonth],
  ['PAN-08 a cost on the statement is booked once, and money that may already be in the books waits for the owner', t => missingCostsOnce({ after: t.after, entry: 'tests/api/d1-limit-worker.ts' })],
  ['PAN-08 / API-001 one payout over a billing tool, a shop and a sale by hand books each once, in any order and across a lock', twoToolsMonth],
  ['PAN-08 / API-001 the bank file a billing tool has read meets the payments it sent once each, by what the line says', bankFileTwice],
  ['PAN-08 / API-001 money that a billing tool, a payout and a person can each bring is booked once', bookedOnce],
  ['PAN-08 / CURRENCY-001 a pound company’s month of transfers, a card payout, a dollar card bill and costs is booked once and stays so after revaluation and lock', joinedMonth],
  ['PAN-08 / CURRENCY-001 a receipt typed in and matched to a line that does not name it is asked about when the billing tool sends the money, and a second payment the bank shows is booked', typedThenSent],
  ['PAN-08 / API-001 Pantry’s own Stripe connection, a billing tool and a payout book a payment, its fee and its refund once', ownConnectionOnce],
  ['INVOICE-004 / PAN-04 an unsent invoice says it gets no reminders, and a recorded hand-over starts them', givenByHand],
  ['INVOICE-002 / INVOICE-004 / INVOICE-006 a signed bookkeeper saves bills as files with curl, and one sent from another mailbox is recorded once and never emailed again', billFiles],
  ['PAN-04 / INVOICE-001 a signed bookkeeper prepares invoices the owner reads first, corrects one, takes one back and issues none', plainDrafts],
  ['INVOICE-005 / PAN-10 / INVOICE-004 a signed bookkeeper sets up what repeats as drafts, files a late receipt and hears of a reminder first', repeatingDrafts],
  ['PAN-18 / PAN-10 weekly equal payments raise no question, a possible double payment does, and two equal purchases both record once', everydayRepeats],
  ['INVOICE-007 / PAN-04 hours typed on the Time page are billed once by a signed bookkeeper, and wait again after a void', hoursOnce],
  ['PAN-04 / PAN-12 a card refund, a void and credits after the period lower the tax once on both bases, and no void, paid or stopped invoice is emailed', taxCorrections],
  ['PAN-04 a signed bookkeeper emails each invoice at most once and learns why one was refused', invoiceSending],
  ['PAN-15 a held call of every money kind reaches the owner’s Business in Pantry’s own words, runs once on a yes and tells the agent why on a no', moneyOnToday],
  ['PAN-15 / PAN-04 the first invoice mail and the first reminders wait for the owner, whose lasting yes yields to every company rule', firstMailOnToday],
  ['SURFACE-001 declared signed journey honors approval and retrospective review', reviewed],
  ['SURFACE-004 autonomous net deposit survives duplicate import, restart, replay and grant narrowing', autonomous],
  ['PAN-01 a signed agent takes a new installation to its first locked month', firstMonth],
  ['PAN-12 / PAN-15 a grant built from the published surface locks a month, names what a narrower one lacks and reads every balance at once', publishedGrants],
  ['PAN-15 missing permission, narrowed grants, changed policy, revocation and Stop refuse signed work', restricted],
  ['PAN-15 pinned permission and signed matches keep all eligible lines and splits', volume],
]

if (import.meta.main) {
  for (const [name, journey] of bookkeepingJourneys)
    test(name, t => journey({ entry: 'dist/server/index.js', after: cleanup => t.after(cleanup) }))
}
