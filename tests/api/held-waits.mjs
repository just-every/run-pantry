// A held customer email, and a held record of a shop's sale, wait for the owner
// for as long as company policy says, not for as long as the five-minute bearer
// that asked. The clock is moved at the test transport; a journey run on a built
// entry without that clock cannot use this.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'

const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000

/** `studio` is a fresh company whose mail relay records into `relayed`. */
export async function heldWaits({ h, company, pair, contact, sell, acct }, relayed) {
  const start = Date.now()
  let now = start, cookie = h.owner, sales = 0
  const at = () => now === start ? {} : { 'x-synthetic-pantry-clock': new Date(now).toISOString() }
  const post = (path, body) => h.send(path, body, { cookie, headers: at() })
  const policy = (wait, ...rules) => ({ ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'approval', approver: ['sponsor'], wait }, ...rules] })
  const month = policy('P30D')
  async function adopt(document, options) {
    const { policy: signed, payload } = await policyEnvelope({ ...company, now }, document, options)
    assert.equal((await post('/api/rer/agent-policy', { policy: signed })).status, 200)
    company.seq = payload.seq
    company.revision = payload.revision
  }
  /** Each call uses a new five-minute bearer with a consent of its own, as Business issues them. */
  async function call({ tool, args }, claims) {
    const bearer = await accessToken({ ...company, now }, { consent: randomUUID(), ...claims })
    const { value } = await h.send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } },
      { headers: { ...at(), authorization: 'Bearer ' + bearer, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } })
    const meta = value.result?._meta ?? {}, error = value.error?.data ?? meta['com.runeditrun/error']
    return { code: error?.code, approval: meta['com.runeditrun/approval'] ?? error?.approval, receipt: meta['com.runeditrun/receipt'] }
  }
  async function hold(claims, wait = 30 * DAY) {
    const name = 'Waiting Customer ' + ++sales, address = name.toLowerCase().replaceAll(' ', '.') + '@customer.example'
    const sale = await sell(await contact('customer', name), '2026-07-10', ['Design', '100', 'exempt'])
    const args = { invoiceId: sale.id, idempotency_key: 'wait-' + sales }
    return { tool: 'pantry.invoice.send', args, address, wait, claims }
  }
  async function request(item) {
    const held = await call(item, item.claims)
    assert.equal(held.code, 'approval_required')
    item.id = held.approval.id
    assert.ok(Math.abs(Date.parse(held.approval.expires_at) - now - item.wait) < 5 * MINUTE, 'the rule sets the deadline')
    return item
  }
  async function decide(item, action = 'approve') {
    const path = '/agents/api/approvals/' + item.id
    const view = await h.send(path, undefined, { cookie, headers: at() })
    assert.equal(view.status, 200)
    const { revision, summary_sha256 } = view.value.approval
    const { value } = await post(path + '/' + action, { revision, summary_sha256 })
    return value.approval ? [value.approval.state, value.approval.code].filter(Boolean).join(':') : value.code
  }
  const emails = item => relayed.filter(message => message.to === item.address).length
  /** A yes, a second yes and a repeated call give one receipt, and the act happens once. */
  async function doneOnce(item, done = emails) {
    assert.equal(await done(item), 0)
    assert.equal(await decide(item), 'executed')
    assert.equal(await decide(item), 'executed', 'a second yes')
    const first = await call(item, item.claims), again = await call(item, item.claims)
    assert.equal(first.receipt.approval_id, item.id)
    assert.deepEqual(again.receipt, first.receipt)
    assert.equal(await done(item), 1)
  }
  const booked = async () => (await h.db.prepare("SELECT COUNT(*) AS n FROM pt_invoices WHERE number='STALL-1'").first()).n
  async function move(offset) {
    now = start + offset
    if (offset > DAY * 6) {
      // The native session lasts a week: the owner signs in again by email.
      assert.equal((await h.send('/auth/magic-link', { email: 'owner@example.test' }, { headers: at() })).status, 202)
      const link = relayed.findLast(message => message.text?.includes('/auth/confirm?token='))
      const token = new URL(link.text.match(/http:\/\/\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
      const confirmed = await h.send('/auth/confirm', { token }, { headers: at() })
      assert.equal(confirmed.status, 303)
      cookie = confirmed.cookie
    }
    // The signed policy envelope lasts five minutes; Business renews the same revision or a new one.
    await adopt(month, { revoked })
  }

  const jti = randomUUID(), exp = Math.floor(start / 1000) + 300, consent = randomUUID()
  let revoked = { agents: [], consents: [] }
  const items = {}
  for (const name of ['minutes', 'day', 'weeks', 'late', 'no', 'forbidden']) items[name] = await hold()
  items.retired = await hold({ jti, exp })
  items.consent = await hold({ consent })
  items.agent = await hold({ act: { sub: 'withdrawn-agent', name: 'Withdrawn', specialist: 'bookkeeper' } })
  items.company = await hold(undefined, HOUR)
  const paused = await hold(), unpaired = await hold()
  const shop = { id: 'S-1', number: 'STALL-1', date: '2026-07-12', currency: 'EUR', payment: null, total: 4000,
    lines: [{ kind: 'goods', description: 'Print', quantity: 1, gross: 4000, tax: 0, taxRate: null }] }
  const sale = { tool: 'pantry.sales.record', wait: 30 * DAY, args: { customerId: await contact('customer', 'Stall shoppers'),
    accounts: { goods: acct['4000'] }, taxCodes: { other: 'exempt' }, idempotency_key: 'wait-sale',
    sales: { format: 'rer-sales/1', unit: 'minor', seller: 'stall', sales: [shop], refunds: [] } } }
  await adopt(month)
  await request(sale)
  for (const [name, item] of Object.entries(items)) if (name !== 'company') await request(item)
  await adopt(policy('PT1H'))
  await request(items.company)

  await move(6 * MINUTE)
  assert.equal((await call(items.minutes)).approval.id, items.minutes.id, 'the same key under a later bearer')
  await doneOnce(items.minutes)
  assert.equal(await decide(items.no, 'reject'), 'rejected')
  assert.equal(await decide(items.no), 'rejected')
  // The bearer that asked has expired, and retiring it still ends its request.
  const iat = seconds(now), { signer, business, origin } = company
  const revocation = await signJws(signer.privateKey, signer.kid, 'rer-agent-access-revocation+jwt', { iss: signer.issuer, aud: origin,
    business, installation_id: signer.installationId, token_id: jti, token_exp: exp, iat, exp: iat + 60 })
  assert.equal((await post('/api/rer/agent-access/revoke', { revocation })).status, 200)
  revoked = { agents: ['withdrawn-agent'], consents: [consent] }
  await adopt({ ...month, rules: [...month.rules, { id: 'no-mail', class: 'external', do: 'blocked' }] }, { revoked })
  assert.equal(await decide(items.forbidden), 'refused:policy_blocked')
  for (const name of ['retired', 'consent', 'agent']) assert.equal(await decide(items[name]), 'refused:approval_authority_lost', name)

  await move(2 * HOUR)
  assert.equal(await decide(items.company), 'approval_expired', 'a shorter wait the company chose')
  await move(25 * HOUR)
  await doneOnce(items.day)
  await move(29 * DAY)
  await doneOnce(items.weeks)
  await doneOnce(sale, booked)
  await move(31 * DAY)
  assert.equal(await decide(items.late), 'approval_expired')
  assert.equal((await call(items.late)).code, 'approval_expired')
  // With the whole month left, Pause and then unpairing each end a waiting request at once.
  await request(paused)
  assert.equal((await post('/agents/api/pause', { paused: true })).status, 200)
  assert.equal(await decide(paused), 'refused:approval_authority_lost')
  assert.equal((await post('/agents/api/pause', { paused: false })).status, 200)
  assert.equal(await decide(paused), 'refused:approval_authority_lost')
  await request(unpaired)
  // Business signs the unpairing at the real time, so the Worker reads it at that time.
  await pair(true)
  assert.equal(await decide(unpaired), 'refused:sponsor_unavailable')
  const sent = [items.minutes, items.day, items.weeks]
  for (const item of [...Object.values(items), paused, unpaired]) assert.equal(emails(item), sent.includes(item) ? 1 : 0, item.address)
}
