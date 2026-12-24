import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { noticed } from './agent-outcomes.mjs'
import { businessInstallation } from './business-installation.mjs'
import { decision, error } from './mcp-receivables.mjs'

export const act = { sub: 'projection-manager', name: 'Synthetic cash manager', specialist: 'manager' }
export const name = 'pantry.cash_projection.inspect'
export const scope = 'cash-projection:read'
export const args = { asOf: '2027-03-01' }

export async function lab(t, edge = {}) {
  const installation = await businessInstallation(t, { entry: t.entry, ...edge })
  const { h, company, pair, adopt, mcp } = installation
  await pair()
  await adopt()
  const grant = await accessToken(company, { act, scope })
  const call = (input = args, bearer = grant, requestState) =>
    mcp('tools/call', { name, arguments: input, requestState }, bearer)
  assert.equal(error(await call())?.code, 'books_conflict')
  await h.command('entity.save', { legalName: 'Private lab', entityType: 'other', currency: 'CAD',
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await h.command('notification.preferences', { paymentReceived: false, billApproval: false })
  return { ...installation, grant, call }
}

export async function activity(h) {
  assert.deepEqual(h.mail, [])
  const { deliveries, notifications, ...state } = await h.db.prepare(`SELECT
    (SELECT count(*) FROM pt_audit) AS actions, (SELECT count(*) FROM pt_journal_entries) AS entries,
    (SELECT count(*) FROM pt_payments) AS payments, (SELECT count(*) FROM pt_allocations) AS allocations,
    (SELECT count(*) FROM pt_notifications) AS notifications, (SELECT count(*) FROM pt_deliveries) AS deliveries`).first()
  assert.deepEqual([deliveries, notifications], [0, 0])
  return state
}

export async function seed(h) {
  const { accounts } = await h.command('chart.start', {})
  const account = code => accounts.find(a => a.code === code).id
  const bank = await h.command('bank-account.save', { name: 'Private reserve', institution: 'Private institution',
    accountId: account('1000'), numberLast4: '7654', openingDate: '2026-12-01', openingBalance: '100.00' })
  const customer = await h.command('contact.save', { kind: 'customer', name: 'Private buyer', email: 'buyer@example.test' })
  const vendor = await h.command('contact.save', { kind: 'vendor', name: 'Private vendor', email: 'vendor@example.test' })
  const sale = rate => [{ description: 'Private sale', quantity: '1', rate, accountId: account('4000'), taxCode: 'exempt' }]
  const expense = amount => [{ description: 'Private expense', accountId: account('6200'), amount }]
  const issue = async (issueDate, dueDate, amount) => {
    const i = await h.command('invoice.save-draft', { customerId: customer.id, issueDate, dueDate, lines: sale(amount) })
    await h.command('invoice.approve', { id: i.id, revision: i.revision })
    return h.command('invoice.issue', { id: i.id })
  }
  const invoice = await issue('2027-02-23', '2027-03-10', '30.26')
  const bill = await h.command('bill.save', { vendorId: vendor.id, reference: 'Private reference', billDate: '2027-02-20',
    dueDate: '2027-02-22', post: true, evidenceWaived: 'Private evidence', lines: expense('150.25') })
  const schedule = date => h.command('bill.schedule', { id: bill.id, revision: bill.revision, date, note: 'Private note' })
  return { bank, customer, vendor, invoice, bill, sale, expense, issue, schedule }
}

export async function parity({ h, call }, measure, asOf = args.asOf, coverage = {}) {
  const before = await activity(h)
  const native = await h.view('cash-planner?asOf=' + asOf)
  const r = await call({ asOf })
  assert.equal(error(r)?.code, undefined)
  const { structuredContent: result, content } = r.value.result
  assert.deepEqual(content, [{ type: 'text', text: JSON.stringify(result) }])
  assert.doesNotMatch(content[0].text, /private|7654|@|pantry:|href|journal|last4|gusto|[a-f0-9]{8}-[a-f0-9]{4}-/i)
  const { assumptions } = result
  assert.match(assumptions.join(' '), /median.*fewer than three/i)
  assert.match(assumptions.join(' '), /planned date or due date/)
  assert.match(assumptions.join(' '), /payroll.*excluded/i)
  const first = native.weeks.find(w => w.low)
  assert.equal(native.weeks.length, 13)
  assert.deepEqual(result, {
    asOf, end: new Date(Date.parse(asOf) + 90 * 86400000).toISOString().slice(0, 10), currency: 'CAD', unit: 'minor', estimate: true, threshold: 0, assumptions,
    coverage: { booksStart: '2026-01-01', predatesBooks: false, openingBasis: 'entered', oldestBalanceDate: '2026-12-01',
      settlement: 'unverified', openItemControls: 'agree', incompleteInputs: false, recurrenceLimited: false, payroll: 'excluded', ownerDraws: 'excluded', ...coverage },
    opening: native.opening, closing: native.weeks.at(-1).closing, lowestClosing: Math.min(...native.weeks.map(w => w.closing)),
    status: native.lowWeeks.length ? 'shortfall' : 'no-negative-close',
    firstShortfallWeek: native.lowWeeks[0] ?? null, firstShortfallClosing: first?.closing ?? null,
    weeks: native.weeks.map(({ start, end, opening, change, closing }) => ({ start, end, opening, change, closing })),
  })
  assert.deepEqual(decision(r).classes.map(c => [c.class, c.facts]), [['standard', { measure }]])
  const usage = await h.db.prepare('SELECT agent, specialist, classes FROM agent_door_usage WHERE decision_id=?')
    .bind(decision(r).id).first()
  assert.deepEqual([usage.agent, usage.specialist], [act.sub, act.specialist])
  assert.deepEqual(JSON.parse(usage.classes), [{ class: 'standard', facts: { measure } }])
  assert.deepEqual(await activity(h), before)
  return result
}

export async function projectionJourney(t) {
  const installation = await lab(t)
  const { h, call } = installation
  const response = await call()
  assert.equal(error(response)?.code, undefined)
  assert.equal(response.value.result.structuredContent.status, 'unknown')
  assert.equal(decision(response).classes[0].facts.measure, 1)
  assert.equal(response.value.result.structuredContent.coverage.openItemControls, 'missing')
  const { schedule, customer, vendor, sale, expense } = await seed(h)
  for (const asOf of ['2025-12-31', '2026-11-30']) {
    const native = await h.view('cash-planner?asOf=' + asOf)
    assert.deepEqual([native.opening, native.banks.length], [0, 0])
    const { status, opening, closing, firstShortfallWeek, firstShortfallClosing, lowestClosing, weeks, coverage } =
      (await call({ asOf })).value.result.structuredContent
    assert.deepEqual([status, opening, closing, firstShortfallWeek, firstShortfallClosing, lowestClosing, weeks],
      ['unknown', null, null, null, null, null, []])
    assert.equal(coverage.incompleteInputs, true)
    assert.deepEqual([coverage.openingBasis, coverage.oldestBalanceDate, coverage.predatesBooks],
      ['missing', null, asOf < '2026-01-01'])
  }
  const initial = await parity(installation, 4)
  assert.deepEqual([initial.opening, initial.firstShortfallWeek, initial.firstShortfallClosing, initial.closing],
    [10000, '2027-03-01', -5025, -1999])
  await schedule('2027-03-17')
  const moved = await parity(installation, 4)
  assert.deepEqual(moved.weeks.slice(0, 3).map(w => w.closing), [10000, 13026, -1999])
  assert.deepEqual([moved.firstShortfallWeek, moved.firstShortfallClosing, moved.closing], ['2027-03-15', -1999, -1999])
  const recurring = startDate => ({ startDate, endDate: startDate, unit: 'month', every: 1, termsDays: 0 })
  await h.command('recurring.save', { ...recurring('2027-03-24'), customerId: customer.id, mode: 'draft', lines: sale('25') })
  await h.command('recurring-bill.save', { ...recurring('2027-05-30'), vendorId: vendor.id, name: 'Private work', lines: expense('5.01') })
  const repeated = await parity(installation, 6)
  assert.deepEqual([repeated.weeks[3].closing, repeated.weeks[12].change, repeated.closing], [501, -501, 0])
  await schedule('2027-05-31')
  const beyond = await parity(installation, 6)
  assert.deepEqual([beyond.status, beyond.firstShortfallWeek, beyond.closing], ['no-negative-close', null, 15025])
  await h.restart()
  assert.deepEqual(await parity(installation, 6), beyond)

  // The planner stops after 110 occurrences per schedule. A large backlog
  // must not turn the truncated projection into an assurance of solvency.
  await h.command('recurring-bill.save', { startDate: '2027-06-01', unit: 'week', every: 1, termsDays: 0,
    vendorId: vendor.id, name: 'Private weekly service', lines: expense('1') })
  const capped = await call({ asOf: '2030-01-01' })
  assert.equal(error(capped)?.code, undefined)
  const { status, coverage, closing, weeks } = capped.value.result.structuredContent
  assert.deepEqual([status, coverage.recurrenceLimited, closing, weeks], ['unknown', true, null, []])
  assert.equal(decision(capped).classes[0].facts.measure, 116)
}

export async function projectionReversals(t) {
  const installation = await lab(t)
  const { h } = installation
  const { bank, issue, customer, schedule } = await seed(h)
  await schedule('2027-03-17')
  let last
  for (const [issueDate, date] of [['2027-01-01', '2027-01-06'], ['2027-01-02', '2027-01-09'], ['2027-01-03', '2027-01-12']]) {
    const i = await issue(issueDate, '2027-02-01', '5')
    last = await h.command('payment.record', { direction: 'received', contactId: customer.id, date, amount: '5',
      bankAccountId: bank.id, allocations: [{ targetId: i.id, amount: '5' }] })
  }
  // Seven days puts the open invoice in week one. Recorded cash alone
  // does not advance the entered balance without a bank movement.
  const paid = await parity(installation, 7)
  assert.deepEqual(paid.weeks.slice(0, 3).map(w => w.change), [3026, 0, -15025])
  await h.command('journal.reverse', { id: last.journal_id, date: args.asOf, memo: 'Private reversal' })
  // A later reversal cannot rewrite the timing history on February 28.
  const prior = await parity(installation, 7, '2027-02-28')
  assert.deepEqual(prior.weeks.slice(0, 3).map(w => w.change), [3026, 0, -15025])
  // Reopening the third invoice removes it from the median. Two histories
  // remain, so the other invoice returns to its due date in week two.
  const reversed = await parity(installation, 7)
  assert.deepEqual(reversed.weeks.slice(0, 3).map(w => w.change), [500, 3026, -15025])
  assert.deepEqual([reversed.firstShortfallWeek, reversed.lowestClosing], ['2027-03-15', -1499])

  // The advance is unapplied until the invoice exists. Neither the future
  // item nor the advance should become a second projected receipt.
  const future = await issue('2027-03-02', '2027-03-20', '10')
  const early = await h.command('payment.record', { direction: 'received', contactId: customer.id, date: args.asOf, amount: '1.23',
    bankAccountId: bank.id, allocations: [{ targetId: future.id, amount: '1.23' }] })
  const before = await activity(h)
  const report = () => h.view('reports/receivables?to=' + args.asOf)
  const advance = await report()
  assert.deepEqual([advance.itemsTotal, advance.unapplied, advance.subledger, advance.control.balance, advance.agrees],
    [3526, 123, 3403, 3403, true])
  assert.deepEqual(await parity(installation, 7), reversed)
  const opened = await parity(installation, 8, '2027-03-02')
  assert.deepEqual([opened.weeks[2].change, opened.closing], [-14148, -622])

  // Isolate a real gap in the disposable store by delaying only the
  // payment record. The posted control still includes the receipt.
  await h.db.prepare('UPDATE pt_payments SET payment_date=? WHERE id=?').bind('2027-03-02', early.id).run()
  const native = await report()
  assert.equal(native.control.balance - native.subledger, -123)
  const gap = (await installation.call()).value.result.structuredContent
  assert.deepEqual([gap.coverage.openItemControls, gap.status, gap.firstShortfallWeek, gap.closing],
    ['difference', 'unknown', null, null])
  const next = (await installation.call({ asOf: '2027-03-02' })).value.result.structuredContent
  assert.deepEqual([next.coverage.openItemControls, next.status, next.closing], ['agree', 'shortfall', -622])
  assert.deepEqual(next, opened)
  assert.deepEqual(await activity(h), before)
}

export async function projectionCoverage(t) {
  // Only the native owner should reach the synthetic schedule at this edge.
  let requests = 0
  const { h, call } = await lab(t, {
    bindings: { GUSTO_ENV: 'demo', GUSTO_CLIENT_ID: crypto.randomUUID(), GUSTO_CLIENT_SECRET: crypto.randomUUID() },
    async outbound(request) {
      requests++
      const url = new URL(request.url)
      assert.equal(url.origin, 'https://api.gusto-demo.com')
      if (url.pathname === '/oauth/token') return Response.json({
        access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_in: 3600,
      })
      if (url.pathname === '/v1/token_info') return Response.json({ resource: { type: 'Company', uuid: 'lab' } })
      if (url.pathname === '/v1/companies/lab') return Response.json({ uuid: 'lab', name: 'Private employer' })
      assert.equal(url.pathname, '/v1/companies/lab/payrolls')
      if (url.searchParams.get('processing_statuses') !== 'unprocessed') return Response.json([])
      return Response.json([{ uuid: 'private-payroll', check_date: '2027-03-13', processed: false,
        totals: { gross_pay: '1000.00', net_pay: '800.00', employee_taxes: '200.00', employer_taxes: '100.00',
          tax_debit: '300.00', net_pay_debit: '800.00', company_debit: '1100.00' } }])
    },
  })
  const { bank } = await seed(h)
  const correct = (revision, openingDate) => h.command('bank-account.correct-opening', {
    id: bank.id, revision, openingDate, openingBalance: '0', reason: 'Private correction',
  })
  const later = await correct(bank.revision, '2027-03-02')
  const missing = (await call()).value.result.structuredContent
  assert.deepEqual([missing.status, missing.opening, missing.firstShortfallWeek], ['unknown', null, null])
  await correct(later.revision, '2026-12-01')
  const zero = (await call({ asOf: '2026-12-01' })).value.result.structuredContent
  assert.deepEqual([zero.status, zero.opening, zero.closing, zero.firstShortfallWeek], ['no-negative-close', 0, 0, null])
  const baseline = await call()
  assert.equal(baseline.value.result.structuredContent.firstShortfallClosing, -15025)
  assert.equal(requests, 0)
  const auth = await h.command('gusto.connect', {})
  const state = new URL(auth.url).searchParams.get('state')
  assert.equal((await h.send('/api/pantry/gusto/callback?code=lab&state=' + state, undefined, { cookie: h.owner })).status, 303)
  const native = await h.view('cash-planner?asOf=' + args.asOf)
  assert.equal(native.weeks[1].items.find(i => i.kind === 'payroll').amount, -110000)
  const count = requests, before = await activity(h)
  assert.ok(count > 0)
  const after = noticed(await call({ ...args, includePayroll: true }), 'includePayroll')
  assert.equal(requests, count)
  assert.deepEqual(after.value.result.structuredContent, baseline.value.result.structuredContent)
  assert.deepEqual(decision(after).classes, decision(baseline).classes)
  assert.doesNotMatch(JSON.stringify(after.value), /private|110000|gusto|2027-03-13/i)
  assert.deepEqual(await activity(h), before)
}
