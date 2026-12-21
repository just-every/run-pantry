import assert from 'node:assert/strict'
import { accessToken } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { error } from './mcp-receivables.mjs'
import { allocation, august, books, detail, end, evidence, july, june } from './mcp-allocation-lab.mjs'

export async function allocationDates(t, report) {
  const { h, ap, post, pay, record, reverse, check, mcp, company, bank } = await books(t, report)
  const target = await post(july, '2026-07-05', '27.63')
  const later = await post(july, end, '10.00')
  const advance = await pay(june, '2.87', later)
  const first = await pay('2026-07-06', '27.63', target)
  await reverse(first)
  const before = await evidence(h)
  for (const date of ['2026-07-02', '2026-07-07', end]) {
    const refused = await h.command('payment.record', record(target, date, '27.63'), h.owner, 409)
    assert.match(JSON.stringify(refused), /overlaps another settlement/)
  }
  // Neither writer can use August's released capacity in July.
  const attempts = await Promise.all(['2026-07-07', end].map(date =>
    h.send('/api/pantry/command/payment.record', record(target, date, '27.63'), { cookie: h.owner })))
  for (const attempt of attempts) {
    assert.equal(attempt.status, 409)
    assert.match(attempt.value.error, /overlaps another settlement/)
  }
  assert.deepEqual(await evidence(h), before)
  if (ap) {
    await h.command('journal.reverse', { id: target.journal_id, date: end, memo: 'Premature void' }, h.owner, 409)
  } else {
    await h.command('invoice.void', { id: target.id, revision: target.revision, date: end, reason: 'Premature void' }, h.owner, 409)
  }
  assert.deepEqual(await evidence(h), before)
  const reopened = await check(august, [3476, 0, 0, 3476])
  assert.deepEqual(reopened.items.map(i => [i.open, i.bucket]), [[2763, '1–30 days'], [713, '1–30 days']])

  let replay
  if (ap) await pay(august, '27.63', target)
  else {
    const writer = await accessToken(company, { scope: 'receipts:record' })
    const send = date => mcp('tools/call', { name: 'pantry.receipt.record', arguments: {
      idempotency_key: 'replacement-' + date, invoiceId: target.id, bankAccountId: bank.id,
      date, amount: '27.63', reference: 'Private replacement',
    } }, writer)
    assert.equal(error(await send('2026-07-07')).code, 'books_conflict')
    assert.deepEqual(await evidence(h), before)
    const result = (await send(august)).value.result.structuredContent
    assert.ok(result.id)
    replay = async () => assert.deepEqual((await send(august)).value.result.structuredContent, result)
  }
  const saved = await evidence(h)
  const verify = async () => {
    await check('2026-06-29', [0, 0, 0, 0])
    const early = await check(june, [0, 287, 0, -287])
    assert.deepEqual(early.items, [])
    if (!ap) {
      for (const [day, used, free, net] of [[june, false, 287, -287], [july, true, 0, 3476]]) {
        const { summary, rows } = await h.view('customers/' + later.customer_id + '?to=' + day)
        const receipt = rows.find(r => r.id === advance.id)
        assert.deepEqual([receipt.allocations[0].included_in_balance, receipt.balance_cents,
          summary.unallocated_payment_cents, summary.open_balance_cents], [used, free, free, net])
      }
    }
    const funds = await detail(h, report, june, 'unapplied')
    assert.deepEqual([funds.ties, funds.figure, funds.rows.map(r => [r.date, r.amount])], [true, 287, [[june, 287]]])
    const application = await detail(h, report, july, 'item', later.id)
    assert.deepEqual([application.ties, application.figure, application.rows.map(r => [r.date, r.amount])],
      [true, 713, [[july, 1000], [july, -287]]])
    assert.match(application.rows[1].description, /2026-06-30/)
    const opened = await check(july, [3476, 0, 0, 3476])
    assert.deepEqual(opened.items.map(i => [i.open, i.appliedPayments]), [[2763, 0], [713, 287]])
    assert.equal((await check('2026-07-05', [3476, 0, 0, 3476])).signed.current, 3476)
    for (const day of ['2026-07-06', '2026-07-07', end, august]) {
      const { signed, items } = await check(day, [713, 0, 0, 713])
      assert.deepEqual(items.map(i => [i.appliedPayments, i.open]), [[287, 713]])
      assert.equal(signed.overdue, day === august ? 713 : 0)
    }
    assert.deepEqual(await h.db.prepare("SELECT allocation_date, amount_cents FROM pt_allocations WHERE source_id=?")
      .bind(advance.id).first(), { allocation_date: june, amount_cents: 287 })
    assert.deepEqual(await evidence(h), saved)
  }
  await verify()
  await h.restart()
  if (replay) await replay()
  await verify()
  assert.equal(saved.notifications, 0)
  assert.deepEqual(h.mail, [])
}

export async function legacyOverlap(t, report) {
  const { h, post, pay, reverse, check, kind } = await books(t, report)
  const target = await post(july, '2026-07-05', '27.63')
  const first = await pay('2026-07-06', '27.63', target)
  await reverse(first)
  const replacement = await pay('2026-07-07', '27.63')
  const before = await evidence(h)
  await h.command('payment.allocate', { paymentId: replacement.id, date: '2026-07-07',
    allocations: [allocation(target, '27.63')] }, h.owner, 409)
  assert.deepEqual(await evidence(h), before)
  await check(end, [0, 2763, 0, -2763])

  // Recreate only the historic link, impossible through today's commands.
  // Both payments, reversal and all posted amounts came through native doors.
  await h.db.prepare(`INSERT INTO pt_allocations
    (id, source_kind, source_id, target_kind, target_id, amount_cents, allocation_date, created_by, created_at)
    SELECT 'historic-link','payment',id,?,?,amount_cents,payment_date,recorded_by,created_at FROM pt_payments WHERE id=?`)
    .bind(kind, target.id, replacement.id).run()
  const saved = await evidence(h)
  const verify = async () => {
    await check('2026-07-06', [0, 0, 0, 0])
    for (const when of ['2026-07-07', end]) {
      const { signed, items } = await check(when, [-2763, 0, 0, -2763],
        { overappliedItems: 1, overdrawnSources: 0, unsupportedApplications: 0 })
      assert.deepEqual([signed.current, signed.overdue, signed.unaged], [0, 0, -2763])
      assert.deepEqual(items.map(i => [i.total, i.appliedPayments, i.open, i.bucket, i.daysOverdue]),
        [[2763, 5526, -2763, null, null]])
    }
    const unaged = await detail(h, report, end, 'unaged')
    assert.deepEqual([unaged.figure, unaged.total, unaged.ties], [-2763, -2763, true])
    const item = await detail(h, report, end, 'item', target.id)
    assert.deepEqual(item.rows.map(r => r.amount), [2763, -2763, -2763])
    const summary = await h.view('reports/' + report + '-summary?from=' + july + '&to=' + end)
    assert.deepEqual(summary.columns.slice(-2), ['Unaged', 'Open'])
    assert.deepEqual(summary.rows[0].cells.slice(1), [0, 0, 0, 0, 0, -2763, -2763])
    const bucket = await detail(h, report + '-summary', end, summary.rows[0].id, '6')
    assert.deepEqual([bucket.figure, bucket.ties], [-2763, true])
    await check(august, [0, 0, 0, 0])
    assert.deepEqual(await evidence(h), saved)
  }
  await verify()
  await h.restart()
  await verify()
  // Downloading the owner's copy issues one audited report. The financial
  // records and both read-only snapshots above must stay unchanged.
  const csv = await h.send('/api/pantry/reports/' + report + '/export?to=' + end + '&format=csv',
    undefined, { cookie: h.owner })
  assert.equal(csv.status, 200)
  assert.match(csv.value, /Overapplied/)
  assert.deepEqual(await evidence(h), { ...saved, actions: saved.actions + 1 })
  assert.equal(await h.db.prepare('SELECT action FROM pt_audit ORDER BY rowid DESC LIMIT 1').first('action'), 'report.issued')

  // Separate damaged source evidence from the already resolved overlap.
  // Seven dollars on account cannot justify spending five dollars beyond
  // another source's balance, or justify an application to a missing item.
  const extra = await post(august, august, '50.00')
  const spare = await pay(august, '7.00')
  await check(august, [5000, 700, 0, 4300])
  await h.command('payment.allocate', { paymentId: spare.id, date: august,
    allocations: [allocation(extra, '5.00'), allocation(extra, '1.00')] })
  await check(august, [4400, 100, 0, 4300])
  // Simulate two lost links on the disposable copy. Keep every amount
  // and all journal evidence intact, including the refund protections.
  await h.db.batch([
    h.db.prepare('UPDATE pt_allocations SET source_id=? WHERE source_id=? AND amount_cents=500')
      .bind(replacement.id, spare.id),
    h.db.prepare("UPDATE pt_allocations SET target_id='missing' WHERE source_id=? AND amount_cents=100").bind(spare.id),
  ])
  await h.restart()
  await check(august, [4500, 200, 0, 4300], { overappliedItems: 0, overdrawnSources: 1, unsupportedApplications: 1 })
}

export async function mixedApplications(t, report) {
  const { h, ap, post, pay, record, reverse, check, expense, vendor, issue } = await books(t, report)
  const main = await post(july, '2026-07-05', '100.00')
  // Four days of overlap are enough to invalidate a standing application,
  // even when the requested day and the eventual balance both look clear.
  await reverse(await pay('2026-07-28', '60.00', main))
  const earlyCredit = ap
    ? await h.command('vendor-credit.record', { vendorId: vendor.id, date: june, reference: 'Private return',
      accountId: expense, amount: '10.00', allocations: [allocation(main, '10.00')] })
    : await issue(june, june, '10.00', main.id)
  assert.ok(earlyCredit.id)
  const advance = await pay(june, '35.00')
  const before = await evidence(h)
  await h.command('payment.allocate', { paymentId: advance.id, date: june,
    allocations: [allocation(main, '20.00'), allocation(main, '10.01')] }, h.owner, 409)
  await h.command('payment.record', record(main, '2026-07-02', '30.01'), h.owner, 409)
  assert.deepEqual(await evidence(h), before)
  await h.command('payment.allocate', { paymentId: advance.id, date: june, allocations: [allocation(main, '30.00')] })
  const credit = ap
    ? await h.command('vendor-credit.record', { vendorId: vendor.id, date: july, reference: 'Private excess',
      accountId: expense, amount: '8.00', allocations: [] })
    : await issue(july, july, '8.00', main.id)
  const apply = date => ({ creditId: credit.id, date, allocations: [allocation(main, '7.00')] })
  const command = ap ? 'vendor-credit.allocate' : 'customer-credit.allocate'
  await h.command(command, apply(end), h.owner, 409)
  await h.command(command, apply(august))
  const onAccount = await pay('2026-07-12', '2.00')
  await h.command('payment.allocate', { paymentId: onAccount.id, date: '2026-07-11',
    allocations: [allocation(main, '2.00')] }, h.owner, 400)
  await h.command('payment.allocate', { paymentId: onAccount.id, date: august, allocations: [allocation(main, '2.00')] })
  await h.restart()
  await check(june, [0, 3500, 1000, -4500])
  const opened = await check(july, [6000, 500, 800, 4700])
  assert.deepEqual(opened.items.map(i => [i.appliedPayments, i.appliedCredits]), [[3000, 1000]])
  await check('2026-07-27', [6000, 700, 800, 4500])
  await check('2026-07-28', [0, 700, 800, -1500])
  await check(end, [0, 700, 800, -1500])
  const reopened = await check(august, [5100, 500, 100, 4500])
  assert.deepEqual(reopened.items.map(i => [i.appliedPayments, i.appliedCredits, i.bucket]), [[3200, 1700, '1–30 days']])
  if (!ap) {
    const { summary } = await h.view('customers/' + main.customer_id + '?to=' + june)
    assert.deepEqual([summary.unallocated_payment_cents, summary.unallocated_credit_cents, summary.open_balance_cents],
      [3500, 1000, -4500])
    const { policy } = await h.view('late-fees')
    await h.command('late-fee-policy.save', { revision: policy.revision, enabled: true, method: 'percentage',
      percentage: '1', graceDays: 1, incomeAccountId: main.lines[0].account_id, taxCode: 'exempt' })
    const fee = { invoiceId: main.id, date: end, idempotencyKey: 'historical-fee' }
    // Today's open invoice was fully settled on July 31.
    await h.command('late-fee.prepare', fee, h.owner, 409)
    const draft = await h.command('late-fee.prepare', { ...fee, date: '2026-07-27' })
    assert.deepEqual([draft.preparation.basis_cents, draft.draft.total_cents], [6000, 60])
    return
  }

  const other = await h.command('contact.save', { kind: 'vendor', name: 'Private second supplier' })
  const bill = await h.command('bill.save', { vendorId: other.id, reference: 'Private second', billDate: august, dueDate: august,
    post: true, lines: [{ description: 'Private goods', amount: '6.00', accountId: expense }] })
  await h.command('payment.allocate', { paymentId: advance.id, date: august, allocations: [allocation(bill, '5.00')] }, h.owner, 400)
  await h.command(command, { creditId: credit.id, date: august, allocations: [allocation(bill, '1.00')] }, h.owner, 400)
  const separate = await check(august, [5700, 500, 100, 5100])
  assert.deepEqual(separate.items.map(i => [i.billId, i.open]), [[main.id, 5100], [bill.id, 600]])
  assert.deepEqual([separate.signed.current, separate.signed.overdue], [600, 5100])
}

export async function openingDates(t, report) {
  const { ap, h, check, read, record, kind } = await books(t, report)
  const row = ap ? 'Private supplier' : 'Private buyer'
  const pkg = { source: 'spreadsheet', cutoverDate: july, files: {
    [ap ? 'unpaidBills' : 'openInvoices']: { name: 'opening.csv',
      content: 'number,party,date,due,open,original,account,taxDecision\nPrivate ref,' + row +
        ',2026-06-20,2026-07-05,10.00,20.00,' + (ap ? '2000' : '1200') + ',included' },
    trialBalance: { name: 'balance.csv', content: 'account,debit,credit\n' +
      (ap ? '6200,10.00,0\n2000,0,10.00' : '1200,10.00,0\n4000,0,10.00') },
  } }
  const preview = await h.command('move-in.preview', pkg)
  assert.deepEqual(preview.refused, [])
  let imported = await h.command('move-in.commit', { ...pkg, fingerprint: preview.fingerprint })
  for (let n = 0; imported.job.state !== 'completed' && n < 10; n++)
    imported = await h.command('move-in.continue', { jobId: imported.job.id })
  assert.equal(imported.job.state, 'completed')
  const [target] = (await h.view('sales'))[kind + 's']
  const body = record(target, june, '2.87')
  const before = await evidence(h)
  const refusal = await h.command('payment.record', body, h.owner, 409)
  assert.match(refusal.error, /accepted opening/)
  assert.deepEqual(await evidence(h), before)
  const staged = await read(july)
  assert.deepEqual([staged[kind + 's'], staged.missingEvidence.postingCount, staged.agrees], [[], 1, false])
  const { id, revision } = (await h.view('move-in')).cutovers.find(c => c.status === 'staged')
  await h.command('move-in.accept', { id, revision })
  await h.command('payment.record', body)
  await h.restart()
  const prior = await read(june)
  assert.deepEqual([prior[kind + 's'], prior.missingEvidence.postingCount, prior.unappliedPayments,
    prior.subledger, prior.controlBalance, prior.unexplained, prior.agrees], [[], 1, 287, -287, -287, 0, false])
  const accepted = await check(july, [713, 0, 0, 713])
  assert.deepEqual(accepted.items.map(i => [i.total, i.appliedPayments, i.bucket]), [[1000, 287, 'Current']])
}

export async function concurrentApplications(t, report) {
  const { h, post, pay, record, reverse, check } = await books(t, report)
  const target = await post(july, end, '100.00')
  const withdrawn = await pay('2026-06-25', '50.00', target)
  await h.command('journal.reverse', { id: withdrawn.journal_id, date: june, memo: 'Withdrawn before target' })
  await reverse(await pay('2026-07-28', '60.00', target))
  const before = await evidence(h)
  const results = await Promise.all(['2026-07-02', '2026-07-03'].map(date =>
    h.send('/api/pantry/command/payment.record', record(target, date, '30.00'), { cookie: h.owner })))
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  const saved = await evidence(h)
  assert.deepEqual([saved.entries - before.entries, saved.lines - before.lines,
    saved.payments - before.payments, saved.allocations - before.allocations], [1, 2, 1, 1])
  await h.restart()
  await check('2026-06-29', [0, 5000, 0, -5000])
  await check(june, [0, 0, 0, 0])
  await check(july, [10000, 0, 0, 10000])
  await check('2026-07-27', [7000, 0, 0, 7000])
  await check(end, [1000, 0, 0, 1000])
  await check(august, [7000, 0, 0, 7000])
  assert.deepEqual(await evidence(h), saved)
}
