// Stripe's edge for the invented course business: card pages a learner opens and
// pays, refunds asked for here or made in the dashboard, and a lost answer.
import assert from 'node:assert/strict'

const list = data => Response.json({ data, has_more: false })
const seconds = () => Math.floor(Date.now() / 1000)

export function courseStripe() {
  const sessions = new Map(), refunds = new Map(), events = new Map(), balances = new Map(), asked = []
  let silent = false
  const intents = () => [...sessions.values()].map(s => s.payment_intent).filter(Boolean)
  const intent = id => intents().find(pi => pi.id === id)
  const charge = id => intents().find(pi => pi.latest_charge.id === id).latest_charge
  function refund(pi, cents, metadata = {}) {
    const n = refunds.size + 1, made = { id: 're_course_' + n, status: 'succeeded', currency: 'usd', amount: cents, charge: pi.latest_charge.id,
      payment_intent: pi.id, created: seconds(), metadata, balance_transaction: 'txn_course_refund_' + n }
    pi.latest_charge.amount_refunded += cents
    balances.set(made.balance_transaction, { id: made.balance_transaction, amount: -cents, currency: 'usd', created: made.created })
    refunds.set(made.id, made)
    return made
  }
  return {
    sessions, refunds, asked,
    /** The learner pays on the page they opened. */
    pay(id, created = seconds()) {
      const s = sessions.get(id), n = id.split('_').at(-1)
      assert.equal(s.status, 'open', 'an ended page takes no money')
      s.status = 'complete'
      s.payment_intent = { id: 'pi_course_' + n, status: 'succeeded', currency: 'usd', amount_received: s.amount, latest_charge: { id: 'ch_course_' + n, payment_intent: 'pi_course_' + n,
        amount: s.amount, amount_refunded: 0, disputed: false, balance_transaction: { id: 'txn_course_' + n, currency: 'usd', fee: s.amount * 3 / 100, created } } }
    },
    /** Someone refunds in Stripe's own dashboard. */
    dashboardRefund(id, cents) {
      const made = refund(sessions.get(id).payment_intent, cents), event = { id: 'evt_course_' + made.id, type: 'refund.created', created: seconds() - 5, livemode: false, data: { object: { id: made.id } } }
      events.set(event.id, event)
    },
    /** Refund requests reach Stripe while its answers are lost. */
    loseAnswers: lost => { silent = lost },
    async outbound(request) {
      const url = new URL(request.url), path = url.pathname.replace('/v1', ''), [, kind, id, action] = path.split('/'), post = request.method === 'POST'
      assert.equal(url.hostname, 'api.stripe.com')
      if (path === '/account') return Response.json({ id: 'synthetic-pantry-account', country: 'US', default_currency: 'usd' })
      if (path === '/checkout/sessions' && post) {
        const form = new URLSearchParams(await request.text()), key = 'cs_course_' + (sessions.size + 1)
        sessions.set(key, { id: key, status: 'open', payment_intent: null, amount: Number(form.get('line_items[0][price_data][unit_amount]')) })
        return Response.json({ id: key, url: 'https://checkout.stripe.com/c/pay/' + key })
      }
      if (kind === 'checkout') {
        const session = sessions.get(path.split('/')[3])
        if (path.endsWith('/expire')) { assert.equal(session.status, 'open'); session.status = 'expired' }
        return Response.json(session)
      }
      if (kind === 'payment_intents') return Response.json(intent(id))
      if (kind === 'charges') return Response.json(charge(id))
      if (kind === 'balance_transactions' && id) return Response.json(balances.get(id))
      if (kind === 'refunds') {
        if (post) {
          const form = new URLSearchParams(await request.text()), made = form.get('metadata[pantry_refund]')
          asked.push({ key: request.headers.get('idempotency-key'), amount: Number(form.get('amount')) })
          const held = [...refunds.values()].find(r => r.metadata.pantry_refund === made)
          const answer = held ?? refund(intent(form.get('payment_intent')), Number(form.get('amount')), { pantry_refund: made })
          return silent ? new Response('', { status: 504 }) : Response.json(answer)
        }
        if (silent) return new Response('', { status: 504 })
        return id ? Response.json(refunds.get(id)) : list([...refunds.values()].filter(r => r.payment_intent === url.searchParams.get('payment_intent')))
      }
      if (kind === 'events') return id ? Response.json(events.get(id)) : list([...events.values()])
      if (kind === 'balance') return Response.json({ available: [], pending: [] })
      assert.ok(!post && !action, `Unexpected Stripe request ${request.method} ${path}`)
      return list([])
    },
  }
}
