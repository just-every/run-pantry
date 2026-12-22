import assert from 'node:assert/strict'
import { accessToken, autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { packetBook } from './close-packet.mjs'
import { approvalPolicy, decide, error, result } from './close-routine.mjs'

const period = '2026-03'
const refused = (response, code) => {
  assert.equal(error(response)?.code, code)
  assert.equal(response.value.result?.structuredContent, undefined)
}

async function shared(t, currency, symbol) {
  const book = await packetBook(t, { period, currency })
  const { share, packet, close, read, prior, current, company } = book
  await share()
  const native = await close()
  const frozen = packet.payload.monthClose
  const trial = frozen.mechanical.find(c => c.key === 'trial-balance')
  assert.equal(trial.detail, `Debits ${symbol}50.00, credits ${symbol}50.00`)
  const controls = frozen.mechanical.find(c => c.key === 'subledgers')
  assert.equal(controls.detail, `Receivables ${symbol}0.00 vs ${symbol}0.00; payables ${symbol}0.00 vs ${symbol}0.00`)
  assert.ok(native.tasks.every(t => t.routine.digest === frozen.routine.digest && t.status === 'open'))
  const expected = result(await read())
  assert.deepEqual(expected.findings.map(f => [f.id, f.revision, f.evidence]),
    native.tasks.map(t => [t.id, t.revision, t.routine.evidence]))
  assert.deepEqual(expected.findings.map(f => f.kind), ['estimates', 'materiality', 'reclassification', 'reopening'])
  assert.deepEqual(expected.citations.map(c => [c.id, c.currency, c.lines.map(l => [l.debitCents, l.creditCents])]),
    [prior, current].map(entry => [entry.id, currency, [[2500, 0], [0, 2500]]]))
  const aging = await accessToken(company, { scope: 'receivables-aging:read' })
  return { ...book, native, expected, currency, aging }
}

async function coldBooks(t) {
  const cad = await shared(t, 'CAD', 'CA$')
  const usd = await shared(t, 'USD', '$')
  const books = [cad, usd]
  await Promise.all(books.map(b => b.h.restart()))
  // Nothing through the native API between restart and either inspection.
  const first = await Promise.all(books.map(b => b.read()))
  for (const [i, book] of books.entries()) {
    const { currency, aging, call, read, grant, broad, inspect, close, expected, native, audit } = book
    const aged = result(await call('receivables.aging', { asOf: '2026-03-31' }, aging))
    assert.equal(aged.currency, currency)
    const again = await read()
    const checklist = await inspect(broad)
    assert.deepEqual(await close(), native)
    const warm = await read()
    assert.deepEqual([first[i], again, warm].map(r => error(r)?.code), [undefined, undefined, undefined], currency)
    for (const response of [first[i], again, warm]) {
      assert.deepEqual(result(response), expected)
      assert.equal(response.value.result._meta['com.runeditrun/decision'].classes[0].facts.measure, 10)
    }
    assert.deepEqual(checklist.tasks.map(t => t.routine.evidence), expected.findings.map(f => f.evidence))
    const other = books[1 - i]
    refused(await read(other.target), 'native_denied')
    assert.equal((await read({}, other.grant)).status, 401)
    refused(await read({}, aging), 'insufficient_scope')
    refused(await call('period.lock', { period, idempotency_key: 'no-lock' }, grant), 'insufficient_scope')
    assert.deepEqual(await audit(), [])
  }

  // Even with all four verified facts, only a separate lock decision closes this book.
  await cad.h.restart()
  for (const f of cad.expected.findings) assert.equal(result(await cad.write(cad.check(f), f.kind)).status, 'done')
  const ready = await cad.close()
  assert.deepEqual([ready.status, ready.ready], ['open', true])
  refused(await cad.call('period.lock', { period, idempotency_key: 'ready' }, cad.grant), 'insufficient_scope')
  assert.equal((await cad.h.command('period.lock', { period })).status, 'locked')
  await cad.h.restart()
  refused(await cad.read(), 'native_denied')
  assert.deepEqual(result(await usd.read()), usd.expected)
}

async function coldReview(t) {
  const { h, read, write, check, target, mcp, company, act, grant, broad, expected, adopt, pair, audit, close } = await shared(t, 'CAD', 'CA$')
  await adopt(approvalPolicy())
  await h.restart()
  const pending = await read()
  refused(pending, 'approval_required')
  const retry = bearer => mcp('tools/call', { name: 'pantry.close.packet.inspect', arguments: target,
    requestState: pending.value.result.requestState }, bearer)
  await h.restart()
  assert.equal((await decide(h, pending, 'approve')).state, 'executed')
  assert.deepEqual(result(await retry(grant)), expected)
  refused(await retry(await accessToken(company, { scope: 'close:packet' })), 'invalid_arguments')
  refused(await retry(broad), 'insufficient_scope')
  const other = await accessToken(company, { act, scope: 'close:packet', consent: 'separate-consent' })
  // A later bearer carries a consent of its own. It collects this review, and can also request its own.
  assert.deepEqual(result(await retry(other)), expected)
  const separate = await read({}, other)
  refused(separate, 'approval_required')
  assert.notEqual(error(separate).approval.id, error(pending).approval.id)
  assert.equal((await decide(h, separate, 'reject')).state, 'rejected')
  assert.deepEqual(result(await retry(grant)), expected)
  const waiting = await read()
  await adopt(approvalPolicy())
  // The same rules adopted again keep a waiting review. The review approved earlier is not handed out again: it asks.
  assert.equal((await decide(h, waiting, 'approve')).state, 'executed')
  for (const bearer of [grant, other]) refused(await retry(bearer), 'approval_required')
  assert.deepEqual(await audit(), [])

  const args = check(expected.findings.find(f => f.kind === 'materiality'))
  await h.restart()
  const held = await write(args, 'compare')
  refused(held, 'approval_required')
  await h.restart()
  assert.equal((await decide(h, held, 'approve')).state, 'executed')
  const receipt = result(await write(args, 'compare'))
  assert.equal(receipt.status, 'done')
  await h.restart()
  assert.deepEqual(result(await write(args, 'compare')), receipt)
  const [event] = await audit()
  assert.equal(event.actor_email, 'agent:packet-manager')
  assert.equal(JSON.parse(event.detail).evidence, args.evidence)
  await adopt(autonomousPolicy(), { revoked: { agents: [], consents: [company.consent] } })
  await h.restart()
  for (const r of [await read(), await retry(grant), await write(args, 'compare')]) assert.equal(r.status, 401)
  const remaining = result(await read({}, other)).findings
  assert.deepEqual(remaining, expected.findings.filter(f => f.id !== args.id))
  await pair(true)
  await h.restart()
  assert.equal((await read({}, other)).status, 401)
  assert.equal((await write(check(remaining[0]), 'stopped', other)).status, 401)
  assert.equal((await audit()).length, 1)
  assert.equal((await close()).status, 'open')
}

export const currencyJourneys = [
  ['AGENT-005 cold March packet inspections match frozen CAD and USD evidence in separate books', coldBooks],
  ['AGENT-005 cold CAD packet reviews enforce identity, policy, replay, revocation and Stop', coldReview],
]
