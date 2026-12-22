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
  if (kind === 'refunds' && request.method === 'POST') {
    const body = new URLSearchParams(await request.text())
    return Response.json({ id: 'synthetic-' + request.headers.get('idempotency-key'), status: 'succeeded', currency: 'usd',
      amount: Number(body.get('amount')), created: Math.floor(Date.now() / 1000) })
  }
  return Response.json(empty)
} }
