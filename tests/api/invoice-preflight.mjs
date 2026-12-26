import assert from 'node:assert/strict'
import test from 'node:test'
import { books, harness } from './harness.mjs'

const base = '/api/pantry/integration/v1'
const path = '/invoices/check'

// Compare financial state separately from the expected request log and quota charge.
async function snapshot(h) {
  const tables = ['invoices', 'invoice_lines', 'invoice_documents', 'journal_entries', 'journal_lines', 'payments',
    'allocations', 'approvals', 'audit', 'webhook_events', 'integration_requests']
  const counts = tables.map(name => `(SELECT count(*) FROM pt_${name}) AS ${name}`)
  return {
    ...await h.db.prepare(`SELECT ${counts.join(', ')}, (SELECT next_invoice FROM pt_invoice_document_settings) AS next`).first(),
    invoicesById: (await h.db.prepare('SELECT id, revision, status, void_date, total_cents, document_values FROM pt_invoices ORDER BY id').all()).results,
    hours: (await h.db.prepare('SELECT id, invoice_id FROM pt_time_entries ORDER BY id').all()).results,
    mail: h.mail.length,
  }
}

export async function invoicePreflight(t, entry) {
  const h = await harness({ entry })
  t.after(h.close)
  const { acct } = await books(h)
  const customer = async name => (await h.command('contact.save', { kind: 'customer', name })).id
  const customerId = await customer('Copper Bay Market')
  const grant = (name, scopes) => h.command('integration.create', { name, scopes })
  const sender = await grant('Shipping desk', ['invoices:write', 'post'])
  const writer = await grant('Draft desk', ['invoices:write'])
  const reader = await grant('Invoice lookup', ['invoices:read'])
  const call = async (route, body, key, status = 200, actor = sender) => {
    const response = await h.send(base + route, body, { headers: {
      authorization: `Bearer ${actor.token}`, ...(key ? { 'idempotency-key': key } : {}),
    } })
    assert.equal(response.status, status, route + ' ' + (response.value.error ?? ''))
    assert.equal(response.headers.get('x-ratelimit-limit'), '120')
    return response.value
  }
  const check = (body, key) => call(path, body, key)
  const write = (body, key) => call('/invoices', body, key)
  const manual = async body => {
    const draft = await h.command('invoice.save-draft', body)
    await h.command('invoice.approve', { id: draft.id, revision: draft.revision })
    return h.command('invoice.issue', { id: draft.id })
  }
  const schema = await call('/openapi.json')
  assert.deepEqual(schema.paths[path].post['x-pantry-scopes'], ['invoices:write'])
  // Reusable wire example. Replace just the customer and income account with local IDs.
  const proposal = { customerId, issueDate: '2026-12-15', customFields: { order_reference: '246 B' }, post: true,
    lines: [{ description: 'Crates', quantity: '2', rate: '15.00', accountId: acct['4000'], taxCode: 'exempt' }] }
  const example = schema.components.schemas.InvoiceCheckInput.example
  assert.deepEqual({ ...example, customerId, lines: [{ ...example.lines[0], accountId: acct['4000'] }] }, proposal)
  const reference = order_reference => ({ customFields: { order_reference } })
  const first = { ...proposal, ...reference('246 A') }
  const before = await snapshot(h)
  assert.deepEqual((await check(first)).candidates, [])
  assert.deepEqual(await snapshot(h), before)

  const split = await write(first, 'first')
  assert.equal(split.status, 'issued')
  const one = await snapshot(h)
  const answer = await check(proposal, 'second')
  const response = schema.components.schemas.InvoiceCheck.example
  assert.deepEqual(answer, { ...response, customerId, candidates: [{ ...response.candidates[0], id: split.id }] })
  assert.match(answer.check, /books can change before posting/)
  assert.deepEqual(await check(proposal), answer)
  assert.deepEqual(await snapshot(h), one)
  assert.equal((await h.db.prepare('SELECT count(*) AS n FROM pt_integration_calls WHERE path = ? AND method = ? AND status = 200').bind(base + path, 'POST').first()).n, 3)

  // The person has confirmed two equal shipments. The same body and key still create exactly one second invoice.
  const second = await write(proposal, 'second')
  assert.notEqual(second.id, split.id)
  assert.deepEqual([second.status, second.total_cents], ['issued', 3000])
  for (const [body, key, saved] of [[first, 'first', split], [proposal, 'second', second]]) {
    assert.deepEqual(saved, await call('/invoices/' + saved.id))
    assert.deepEqual(await write(body, key), saved)
  }
  await call('/invoices', first, 'second', 409)
  assert.deepEqual((await h.view('sales')).invoices.map(i => i.other_bills), [undefined, undefined])
  const two = await snapshot(h)
  assert.deepEqual([two.invoices, two.journal_entries, two.invoice_documents, two.integration_requests], [2, 2, 2, 2])

  // Integration first. A hand entry with different words and a PO must be visible from both records.
  const hand = { customerId, issueDate: '2026-12-14', ...reference('December order'),
    lines: [{ ...proposal.lines[0], description: 'Boxes delivered', quantity: '2.000', rate: '15' }] }
  const po = await manual(hand)
  const sales = (await h.view('sales')).invoices
  const hints = (rows, id) => rows.find(i => i.id === id).other_bills.sameQuantityAndRate.map(b => b.id)
  assert.deepEqual(hints(sales, po.id), [split.id, second.id])
  for (const invoice of [split, second]) assert.deepEqual(hints(sales, invoice.id), [po.id])
  assert.deepEqual(await write(proposal, 'second'), second, 'new cross-source evidence does not rewrite the legacy reply')

  // Hand entries first. Include a matching reference outside the line window, a missing one,
  // and enough recent candidates to exceed the three hints shown in a legacy reply.
  const next = { ...proposal, ...reference('246 C') }
  const exact = await manual({ ...hand, ...reference('246 C') })
  const older = await manual({ ...hand, issueDate: '2026-10-01', ...reference(' 246 c '), lines: [{ ...hand.lines[0], quantity: '1' }] })
  const unnamed = await manual({ ...hand, customFields: {} })
  const other = await call('/invoices', { ...hand, ...reference('Different desk') }, 'other', 200, writer)
  await manual({ ...hand, customerId: await customer('Cove Farm'), ...reference('246 C') })
  const boundary = await manual({ ...hand, issueDate: '2026-11-18' }) // 27 days
  await manual({ ...hand, issueDate: '2026-11-17' }) // 28 days
  await manual({ ...hand, lines: [{ ...hand.lines[0], rate: '30', quantity: '1' }] }) // equal total only
  const voided = await manual({ ...hand, ...reference('246 C') })
  await h.command('invoice.void', { id: voided.id, revision: voided.revision, date: hand.issueDate, reason: 'Test correction' })
  await manual({ ...hand, ...reference('246 C'), kind: 'credit', creditFor: exact.id, lines: [{ ...hand.lines[0], quantity: '1' }] })
  const prior = await snapshot(h)
  const checked = await check(next, 'third')
  assert.deepEqual(checked.candidates.map(b => [b.id, b.reference, b.referenceMatch, b.sameQuantityAndRate, b.source]), [
    [older.id, '246 c', 'normalized', false, 'unlinked'], [exact.id, '246 C', 'exact', true, 'unlinked'],
    [boundary.id, 'December order', 'different', true, 'unlinked'],
    [po.id, 'December order', 'different', true, 'unlinked'], [unnamed.id, null, 'missing', true, 'unlinked'],
    [other.id, 'Different desk', 'different', true, 'otherCredential'],
    [split.id, '246 A', 'different', true, 'thisCredential'], [second.id, '246 B', 'different', true, 'thisCredential'],
  ])
  assert.equal(checked.candidates.find(b => b.id === other.id).status, 'draft')
  assert.equal(checked.candidates.find(b => b.id === exact.id).credited, 1500)
  assert.deepEqual(await snapshot(h), prior)
  const third = await write(next, 'third')
  const legacyBill = i => ({ id: i.id, number: i.number, date: i.issue_date, total: i.total_cents, status: 'issued' })
  assert.deepEqual(third, { ...await call('/invoices/' + third.id),
    sameReference: [legacyBill(older), { ...legacyBill(exact), credited: 1500 }], sameQuantityAndRate: [legacyBill(unnamed)],
    check: 'A recent bill of this customer has the same quantities and rates: see sameQuantityAndRate. If it is the same work, tell the owner, so that only one of the two is billed.' })
  assert.deepEqual(await write(next, 'third'), third)
  const after = (await h.view('sales')).invoices
  assert.ok(hints(after, third.id).includes(po.id))
  assert.ok(hints(after, po.id).includes(third.id))
  assert.ok(hints(after, third.id).includes(unnamed.id))
  assert.ok(hints(after, unnamed.id).includes(third.id))
  assert.ok(after.find(i => i.id === exact.id).other_bills.sameReference.some(b => b.id === third.id))
  assert.ok(after.find(i => i.id === third.id).other_bills.sameReference.some(b => b.id === exact.id))

  // An intervening manual draft changes the next check. The first check gave no reservation.
  const fresh = { ...proposal, customerId: await customer('Larch Shop') }
  assert.deepEqual((await check(fresh, 'later')).candidates, [])
  const intervening = await h.command('invoice.save-draft', { ...hand, customerId: fresh.customerId })
  assert.deepEqual((await check(fresh, 'later')).candidates.map(b => b.id), [intervening.id])

  // The actual item price and waiting hours are part of preparation. Only the write takes the hours.
  const service = await h.command('item.save', { name: 'Packing', kind: 'service', rate: '20', accountId: acct['4000'], taxCategory: 'non-taxable' })
  const project = await h.command('time-project.save', { customerId: fresh.customerId, name: 'Repacking' })
  const matching = await manual({ ...hand, customerId: fresh.customerId, lines: [{ itemId: service.id, quantity: '1.5' }, ...hand.lines] })
  await h.command('time.save', { customerId: fresh.customerId, projectId: project.id, itemId: service.id, date: hand.issueDate, hours: '1.5' })
  const waiting = await snapshot(h)
  const withHours = await check(fresh, 'later')
  assert.deepEqual([withHours.total, withHours.candidates.map(b => b.id)], [6000, [matching.id]])
  assert.deepEqual(await snapshot(h), waiting)
  const written = await write(fresh, 'later')
  assert.equal(written.total_cents, withHours.total)
  assert.deepEqual((await snapshot(h)).hours.map(row => row.invoice_id), [written.id])
  assert.deepEqual(await write(fresh, 'later'), written)

  await h.db.prepare("INSERT INTO pt_periods (id,start_date,end_date,status,revision) VALUES ('2026-11','2026-11-01','2026-11-30','locked','locked')").run()
  const saved = await snapshot(h)
  assert.equal((await h.send(base + path, proposal, { cookie: h.owner })).status, 401)
  await call(path, hand, undefined, 403, reader)
  await call(path, proposal, undefined, 403, writer)
  await call(path, hand, undefined, 200, writer)
  for (const [change, status] of [
    [{ kind: 'credit' }, 400], [{ post: 'true' }, 400], [{ lines: [null] }, 400],
    [{ lines: [{ ...proposal.lines[0], quantity: '0' }] }, 400], [{ lines: [{ ...proposal.lines[0], taxCode: null }] }, 409],
    [{ issueDate: '2026-11-30' }, 409], [{ number: split.number }, 409],
  ]) await call(path, { ...proposal, ...change }, 'unused', status)
  assert.deepEqual(await snapshot(h), saved)
  await h.command('integration.revoke', { id: sender.id })
  assert.equal((await h.send(base + path, proposal, { headers: { authorization: `Bearer ${sender.token}` } })).status, 401)
  assert.equal(h.mail.length, 0)
}

// API shards use the harness entry. Run this file directly after building for the emitted Worker.
if (import.meta.main) test('Invoice preflight on the emitted Worker', t => invoicePreflight(t, 'dist/server/index.js'))
