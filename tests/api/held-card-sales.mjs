// A held choice to book card sales, and a held answer about one sale, each
// approved 29 days later, run once. The clock is moved at the test transport,
// so this needs the source entry.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, policyEnvelope } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { on, paymentLinkStripe, sale } from './payment-link-stripe.mjs'

const DAY = 86_400_000, relayUrl = 'https://relay.example.test/send'

export async function heldCardSales(t) {
  const stripe = paymentLinkStripe(), mail = []
  const { h, company, pair, adopt } = await businessInstallation(t, {
    bindings: { MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: relayUrl },
    async outbound(request) {
      if (request.url !== relayUrl) return stripe.outbound(request)
      mail.push(await request.json())
      return Response.json({ messageId: '<one@relay.example.test>' }, { status: 202 })
    },
  })
  const start = Date.now()
  let now = start, cookie = h.owner
  const at = () => now === start ? {} : { 'x-synthetic-pantry-clock': new Date(now).toISOString() }

  /** Each call uses a new five-minute bearer with a consent of its own, as Business issues them. */
  async function call(tool, args) {
    const bearer = await accessToken({ ...company, now }, { consent: randomUUID() })
    const { value } = await h.send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pantry.' + tool, arguments: args } },
      { headers: { ...at(), authorization: 'Bearer ' + bearer, accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } })
    const meta = value.result?._meta ?? {}, error = value.error?.data ?? meta['com.runeditrun/error']
    return { code: error?.code, approval: meta['com.runeditrun/approval'] ?? error?.approval,
      receipt: meta['com.runeditrun/receipt'], content: value.result?.structuredContent }
  }
  async function read(tool, args = {}) {
    const answer = await call(tool, args)
    assert.equal(answer.code, undefined, tool)
    return answer.content
  }
  /** The owner signs in again by email, renews the policy and answers the waiting request. */
  async function approveAfter29Days(id) {
    now += 29 * DAY
    assert.equal((await h.send('/auth/magic-link', { email: 'owner@example.test' }, { headers: at() })).status, 202)
    const token = new URL(mail.at(-1).text.match(/http:\/\/\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
    const confirmed = await h.send('/auth/confirm', { token }, { headers: at() })
    assert.equal(confirmed.status, 303)
    cookie = confirmed.cookie
    const { policy, payload } = await policyEnvelope({ ...company, now }, asking)
    assert.equal((await h.send('/api/rer/agent-policy', { policy }, { headers: at() })).status, 200)
    company.seq = payload.seq
    company.revision = payload.revision
    return async () => {
      const path = '/agents/api/approvals/' + id, options = { cookie, headers: at() }
      const { revision, summary_sha256 } = (await h.send(path, undefined, options)).value.approval
      return (await h.send(path + '/approve', { revision, summary_sha256 }, options)).value.approval.state
    }
  }
  const asking = { ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'approval', approver: ['sponsor'], wait: 'P30D' }] }
  const rows = async sql => (await h.db.prepare(sql).first()).n
  const posted = () => rows("SELECT COUNT(*) AS n FROM pt_journal_entries WHERE status='posted'")
  const audited = action => rows(`SELECT COUNT(*) AS n FROM pt_audit WHERE action='${action}'`)
  const readStripe = async () => {
    await h.db.prepare('UPDATE pt_stripe SET payouts_synced_at=NULL').run()
    await h.cron()
  }
  /** A yes, a second yes, a repeated call and another read of Stripe leave one act. */
  async function runsOnce(tool, args, done) {
    const held = await call(tool, args)
    assert.equal(held.code, 'approval_required', tool)
    assert.ok(Math.abs(Date.parse(held.approval.expires_at) - now - 30 * DAY) < 300_000, 'the rule sets the deadline')
    const before = await done()
    const approve = await approveAfter29Days(held.approval.id)
    assert.deepEqual(await done(), before, 'nothing happened while it waited')
    assert.equal(await approve(), 'executed', tool)
    const after = [await done(), await posted()]
    assert.equal(await approve(), 'executed', 'a second yes')
    const first = await call(tool, args), again = await call(tool, args)
    assert.equal(first.receipt.approval_id, held.approval.id)
    assert.deepEqual(again.receipt, first.receipt)
    await readStripe()
    assert.deepEqual([await done(), await posted()], after, 'once')
    return { before, after: after[0], answer: first.content }
  }

  await pair()
  await adopt(autonomousPolicy())
  await h.command('entity.save', { legalName: 'Fernbrook Evening Courses LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: on(1) })
  await h.command('chart.start', {})
  const chart = Object.fromEntries((await h.view('state')).accounts.map(a => [a.code, a.id]))
  await h.command('bank-account.save', { name: 'Checking', institution: 'Mill Bank', accountId: chart['1000'], numberLast4: '3301', openingDate: on(1), openingBalance: '0' })
  await h.command('stripe.connect', { secretKey: 'synthetic-pantry-1010' })
  const { banks } = await read('books.inspect')
  // A cash sale that looks like one of the card sales.
  const cash = await read('journal.record', { date: on(14), memo: 'Workshop day, paid in cash', idempotency_key: 'cash-sale',
    lines: [{ accountId: chart['1000'], debit: '310' }, { accountId: chart['4000'], credit: '310' }] })
  stripe.release()
  await readStripe()
  await h.command('stripe.events-compare', {})
  await adopt(asking)

  const switched = await runsOnce('card_sales.propose',
    { bankAccountId: banks.find(b => b.number_last4 === '3301').id, salesAccountId: chart['4000'], from: on(3), idempotency_key: 'switch' },
    () => audited('stripe.payouts'))
  assert.deepEqual([switched.before, switched.after, switched.answer.booking], [0, 1, 'on'])
  const entry = () => h.db.prepare('SELECT entry_id FROM pt_stripe_clearing_items WHERE id=?').bind(sale(14)).first('entry_id')
  assert.equal(await entry(), null, 'the look-alike waits for an answer')

  const entries = await posted()
  const decided = await runsOnce('card_sales.decide', { itemId: sale(14), separateFrom: [cash.id], idempotency_key: 'other-money' },
    async () => [await audited('stripe.item-separate'), await entry()])
  assert.deepEqual(decided.before, [0, null])
  assert.deepEqual(decided.after, [1, decided.answer.entryId])
  assert.ok(await posted() > entries, 'the sale is booked')
  assert.equal(await rows("SELECT COUNT(*) - COUNT(DISTINCT entry_id) AS n FROM pt_stripe_clearing_items WHERE entry_id IS NOT NULL AND id LIKE 'txn_link_%'"), 0)
  assert.equal(now - start, 58 * DAY)
}
