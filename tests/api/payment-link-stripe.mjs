// Stripe's edge for invented businesses that sell by payment links. A story says
// what happens at Stripe in the last full month. Only the network edge is faked.
// The course business's story: sixteen card sales, three refunds, one dispute,
// one invoice paid on Pantry's card page, one paid by payment link and partly
// returned, and two payouts.
import assert from 'node:assert/strict'

const today = new Date()
const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
export const month = first.toISOString().slice(0, 7)
export const on = n => month + '-' + String(n).padStart(2, '0')
/** A day of the month at 17:00 UTC, or the instant a story names. */
const epoch = at => Date.parse(typeof at === 'number' ? on(at) + 'T17:00:00Z' : at) / 1000
const fee = cents => Math.round(cents * 29 / 1000) + 30

// Day of the month and dollars, written down by hand.
export const links = [[3, 120], [4, 120], [5, 85], [6, 240], [7, 60], [9, 120], [11, 150], [12, 95],
  [13, 240], [14, 310], [16, 75], [17, 60], [19, 180], [20, 85], [23, 45], [27, 130]]
const refunds = [[8, 5, 85], [15, 13, 60], [22, 16, 75]]
const disputes = [[21, 11, 150]]
export const sale = day => 'txn_link_' + day

function courseStory({ charge, refund, dispute, payOut, event }) {
  for (const [day, dollars] of links) {
    charge('link_' + day, day, dollars * 100)
    event('checkout.session.completed', 'cs_link_' + day, day)
  }
  for (const [day, of, dollars] of refunds) refund('refund_' + day, 'link_' + of, day, dollars * 100)
  for (const [day, of, dollars] of disputes) dispute('dispute_' + day, 'link_' + of, day, dollars * 100)
  // A client settles a Pantry invoice through a payment link of the company's own, and gets part of it back.
  charge('client', 18, 64000)
  event('checkout.session.completed', 'cs_client', 18)
  refund('client_refund', 'client', 25, 10000, 're_client')
  return () => {
    payOut(12, 10)
    payOut(26, 24)
  }
}

/** `story` puts the month's activity at Stripe and returns what Stripe pays out when it is released. */
export function paymentLinkStripe(story = courseStory) {
  const items = [], events = [], sessions = new Map(), charges = new Map(), sources = new Map(), payouts = [], reads = []
  let released = false, failing = false
  const object = (kind, value) => { sources.set(value.id, value); return { object: kind, ...value } }
  const event = (type, id, day) => events.push({ id: 'evt_' + type.replaceAll('.', '_') + '_' + id, object: 'event', type, created: epoch(day), livemode: false, data: { object: { id } } })
  function move(id, type, day, amount, cost, source) {
    const bt = { id, object: 'balance_transaction', type, reporting_category: type === 'adjustment' ? 'dispute' : type, currency: 'usd', amount, fee: cost, net: amount - cost, created: epoch(day), source }
    items.push(bt)
    return bt
  }
  function charge(id, day, cents, metadata = {}) {
    const made = object('charge', { id: 'ch_' + id, payment_intent: 'pi_' + id, amount: cents, amount_refunded: 0, status: 'succeeded', currency: 'usd', metadata, created: epoch(day) })
    charges.set(made.id, made)
    const { source: _, ...bt } = move('txn_' + id, 'charge', day, cents, fee(cents), made)
    made.balance_transaction = bt
    event('charge.succeeded', made.id, day)
    event('payment_intent.succeeded', made.payment_intent, day)
    return made
  }
  /** Money returned to the buyer of charge `of`. */
  function refund(id, of, day, cents, refundId = 're_' + id) {
    const back = object('refund', { id: refundId, charge: 'ch_' + of, payment_intent: 'pi_' + of, amount: cents, currency: 'usd', status: 'succeeded', created: epoch(day), balance_transaction: 'txn_' + id })
    move('txn_' + id, 'refund', day, -cents, 0, back)
    event('refund.created', back.id, day)
    event('charge.refunded', 'ch_' + of, day)
  }
  function dispute(id, of, day, cents) {
    const lost = object('dispute', { id: 'dp_' + id, charge: 'ch_' + of, payment_intent: 'pi_' + of, amount: cents, currency: 'usd', status: 'needs_response', created: epoch(day) })
    const { source: _, ...bt } = move('txn_' + id, 'adjustment', day, -cents, 1500, lost)
    lost.balance_transactions = [bt]
    event('charge.dispute.created', lost.id, day)
    event('charge.dispute.funds_withdrawn', lost.id, day)
  }
  /** Stripe pays out everything since the last payout. */
  function payOut(day, through) {
    const id = 'po_link_' + day, paid = items.filter(i => !i.payout && i.type !== 'payout' && i.created <= epoch(through))
    const amount = paid.reduce((sum, i) => sum + i.net, 0)
    const made = object('payout', { id, amount, currency: 'usd', automatic: true, status: 'paid', created: epoch(day), arrival_date: epoch(day), balance_transaction: 'txn_' + id })
    for (const i of paid) i.payout = id
    move('txn_' + id, 'payout', day, -amount, 0, made).payout = id
    payouts.push(made)
    return made
  }
  const payOuts = story({ charge, refund, dispute, payOut, event })
  const seen = () => released ? items : []
  const page = data => Response.json({ object: 'list', data, has_more: false })
  return {
    items, events, payouts, reads,
    fail: on => { failing = on },
    /** The month happens at Stripe. The invoice was paid through Pantry's own card page. */
    release(session, invoiceId, at = 10) {
      if (session) {
        const paid = sessions.get(session), made = charge('invoice', at, paid.amount, { pantry_invoice: invoiceId })
        paid.status = 'complete'
        paid.payment_intent = { id: made.payment_intent, status: 'succeeded', currency: 'usd', amount_received: paid.amount, latest_charge: made }
        event('checkout.session.completed', session, at)
      }
      payOuts()
      released = true
    },
    async outbound(request) {
      const url = new URL(request.url), path = url.pathname.replace('/v1', ''), [, kind, id] = path.split('/'), post = request.method === 'POST'
      assert.equal(url.hostname, 'api.stripe.com')
      reads.push(request.method + ' ' + path)
      if (path === '/account') return Response.json({ id: 'acct_payment_links', country: 'US', default_currency: 'usd' })
      if (failing) return Response.json({ error: { message: 'Synthetic outage' } }, { status: 503 })
      if (path === '/checkout/sessions' && post) {
        const form = new URLSearchParams(await request.text()), key = 'cs_invoice_' + (sessions.size + 1)
        sessions.set(key, { id: key, status: 'open', payment_intent: null, amount: Number(form.get('line_items[0][price_data][unit_amount]')) })
        return Response.json({ id: key, url: 'https://checkout.stripe.com/c/pay/' + key })
      }
      assert.ok(!post, `Unexpected Stripe request ${request.method} ${path}`)
      if (path === '/checkout/sessions') return page([...sessions.values()].filter(s => s.payment_intent?.id === url.searchParams.get('payment_intent')))
      if (kind === 'checkout') return Response.json(sessions.get(path.split('/')[3]))
      if (kind === 'payment_intents') return Response.json({ id, status: 'succeeded', latest_charge: charges.get(id.replace('pi_', 'ch_')) })
      if (kind === 'charges') return Response.json(charges.get(id))
      if (kind === 'refunds') return id ? Response.json(sources.get(id)) : page([...sources.values()].filter(s => s.id.startsWith('re_') && s.charge === url.searchParams.get('charge')))
      if (kind === 'disputes') return Response.json(sources.get(id))
      if (kind === 'balance_transactions') {
        if (id) return Response.json(items.find(i => i.id === id))
        const payout = url.searchParams.get('payout'), since = Number(url.searchParams.get('created[gte]') ?? 0)
        return page(seen().filter(i => (!payout || i.payout === payout) && i.created >= since))
      }
      if (kind === 'payouts') return page(released ? payouts : [])
      if (kind === 'events') return id ? Response.json(events.find(e => e.id === id)) : page(released ? events : [])
      if (kind === 'balance') return Response.json({ available: [{ currency: 'usd', amount: seen().reduce((sum, i) => sum + i.net, 0) }], pending: [] })
      assert.fail(`Unexpected Stripe request ${request.method} ${path}`)
    },
  }
}
