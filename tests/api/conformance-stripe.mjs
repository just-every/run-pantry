// Stripe's edge for the declared agent journey. A payment intent's ID carries
// its amount and invoice, so every answer follows from the request alone.
const empty = { data: [], has_more: false }

export default { async fetch(request) {
  const { pathname } = new URL(request.url), [, , kind, id] = pathname.split('/')
  if (kind === 'account') return Response.json({ id: 'synthetic-pantry-account', country: 'US', default_currency: 'usd' })
  if (kind === 'balance') return Response.json({ available: [], pending: [] })
  if (kind === 'payment_intents') {
    const [, , cents, ...invoice] = id.split('_'), amount = Number(cents)
    return Response.json({ id, status: 'succeeded', currency: 'usd', amount_received: amount, metadata: { pantry_invoice: invoice.join('_') },
      latest_charge: { id: 'synthetic-pantry-charge', amount, amount_refunded: 0, disputed: false } })
  }
  // Each comparison finds one new payment link sale, named by the second it was asked in.
  if (kind === 'events') {
    const second = id?.split('_').at(-1) ?? new URL(request.url).searchParams.get('created[lte]')
    const event = { id: 'evt_link_' + second, type: 'charge.succeeded', created: Number(second), livemode: false, data: { object: { id: 'ch_link_' + second } } }
    return Response.json(id ? event : { data: [event], has_more: false })
  }
  if (kind === 'charges') return Response.json({ id, payment_intent: id.replace('ch_', 'pi_'), amount: 700, currency: 'usd', status: 'succeeded',
    balance_transaction: { id: id.replace('ch_', 'txn_'), type: 'charge', reporting_category: 'charge', currency: 'usd', amount: 700, fee: 50, net: 650, created: Date.parse('2026-10-05T12:00:00Z') / 1000 } })
  if (kind === 'refunds' && request.method === 'POST') {
    const body = new URLSearchParams(await request.text())
    return Response.json({ id: 'synthetic-' + request.headers.get('idempotency-key'), status: 'succeeded', currency: 'usd',
      amount: Number(body.get('amount')), created: Math.floor(Date.now() / 1000) })
  }
  return Response.json(empty)
} }
