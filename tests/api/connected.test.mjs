import { terminalJourney, terminalVoidJourney, terminalErasureJourney } from './terminal-journey.mjs'
// Connected: a Stripe payout split into gross sales, Stripe fees and refunds
// and matched to its bank deposit; a Gusto payroll posted as one balanced entry
// and matched to its bank debits. Stripe and Gusto are faked only at their HTTP
// edge with responses in their documented shapes (fixtures/stripe, fixtures/gusto);
// everything else is the real Worker, D1 and public routes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { at, books, fixture, harness } from './harness.mjs'
import { clearingProvider } from '../providers/stripe-clearing.mjs'

const MANAGED = { RER_INSTALLATION_ID: 'inst_test', RER_MANAGEMENT_ORIGIN: 'https://manage.runeditrun.example' }
const json = async name => JSON.parse(await fixture(name))
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const csvOf = rows => ['Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #', ...rows.map(([d, desc, amount, balance]) => `${amount < 0 ? 'DEBIT' : 'CREDIT'},${d},"${desc}",${amount.toFixed(2)},${amount < 0 ? 'ACH_DEBIT' : 'ACH_CREDIT'},${balance.toFixed(2)},`)].join('\n') + '\n'
const net = (tb, name) => tb.rows.find(r => r.name === name)?.net ?? 0
const entriesFor = async (h, sourceId) => (await h.view('journal')).entries.filter(e => e.source_id === sourceId && e.status === 'posted')
const lines = e => e.lines.map(l => [l.account_name, l.debit_cents, l.credit_cents]).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1] || a[2] - b[2])

test('Terminal collection refuses invoice voids without changing the reader or books', terminalVoidJourney)
test('Terminal erasure removes personal receipt copies and keeps financial records', terminalErasureJourney)

test('REPORT-005 / PROC-003 / PAYOUT-001 Stripe activity posts gross sales, fees and refunds through clearing, transfers the payout, matches the deposit and never books twice', async t => {
  await terminalJourney()
  for (const invoiceFirst of [true, false]) {
  const KEY = 'synthetic-pantry-34'
  const payouts = await json('stripe/payouts.json'), items = await json('stripe/balance-transactions-po_1TestAutomatic.json')
  const calls = [], sessions = new Map()
  const outbound = async request => {
    const url = new URL(request.url)
    assert.equal(url.host, 'api.stripe.com', `unexpected outbound ${request.method} ${request.url}`)
    assert.equal(request.headers.get('authorization'), `Bearer ${KEY}`)
    calls.push(`${request.method} ${url.pathname}`)
    if (url.pathname === '/v1/account') return Response.json({ id: 'acct_1TestUS', country: 'US', default_currency: 'usd', settings: { dashboard: { display_name: 'Juniper Lane Design' } } })
    if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') { const id = `cs_test_${sessions.size + 1}`; sessions.set(id, { status: 'open', pi: null }); return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` }) }
    const session = url.pathname.match(/^\/v1\/checkout\/sessions\/(cs_test_\d+)$/)
    if (session) { const s = sessions.get(session[1]); return Response.json({ id: session[1], object: 'checkout.session', status: s.status, payment_intent: s.pi }) }
    if (url.pathname === '/v1/balance') return Response.json({ object: 'balance', available: [{currency:'usd',amount:0}], pending: [{currency:'usd',amount:0}] })
    if (url.pathname === '/v1/payouts') {
      assert.equal(url.searchParams.get('status'), 'paid')
      assert.equal(url.searchParams.get('arrival_date[gte]'), String(Date.parse('2026-10-01T00:00:00Z') / 1000))
      return Response.json(payouts)
    }
    if (url.pathname === '/v1/balance_transactions') {
      if (url.searchParams.has('payout')) assert.equal(url.searchParams.get('payout'), 'po_1TestAutomatic', 'only automatic payouts are itemized')
      assert.equal(url.searchParams.get('expand[0]'), 'data.source')
      return Response.json(items)
    }
    throw new Error(`unexpected Stripe call ${request.method} ${url.pathname}`)
  }
  const h = await harness({ outbound }); t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-01-01', openingBalance: '0.00' })

  const dimensionState=await h.view('dimensions')
  await h.command('dimensions.settings',{revision:dimensionState.settings.revision,class:true,location:true,project:true})
  for(const [kind,name] of [['class','Studio processor'],['class','Other processor'],['location','New York processor'],['project','Cedar processor']])await h.command('dimension.save',{kind,name})
  const coding={className:'Studio processor',locationName:'New York processor',projectName:'Cedar processor'}
  for(const role of ['sales','refunds','fees','clearing','bank','receivable'])await h.command('dimension.processor',{role,...coding})

  // One of the payout's 23 charges is an invoice the customer paid from its link, already in the books.
  const cedar = await h.command('contact.save', { kind: 'customer', name: 'Cedar Studio', email: 'ap@cedar.example', termsDays: 30 })
  const draft = await h.command('invoice.save-draft', { customerId: cedar.id, issueDate: '2026-10-01', dueDate: '2026-10-31', lines: [{ description: 'Design services', quantity: '1', rate: '2400.00', accountId: acct['4000'], taxCode: 'exempt',...coding }] })
  const inv = await h.command('invoice.issue', { id: (await h.command('invoice.approve', { id: draft.id, revision: draft.revision })).id })
  await h.command('invoice.send', { id: inv.id })
  const link = new URL(h.mail.at(-1).text.match(/http:\/\/[^\s]+\/i\/[A-Za-z0-9_-]{32}/)[0]).pathname
  assert.equal((await h.view('connected')).payouts.available, false, 'payouts need Stripe connected first')
  await h.command('stripe.connect', { secretKey: KEY })
  await h.send(link + '/pay', undefined, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: 'method=card' })
  Object.assign(sessions.get('cs_test_1'), { status: 'complete', pi: { id: 'pi_card', status: 'succeeded', amount_received: 240000, latest_charge: { id: 'ch_3TestCharge23', balance_transaction: { id: 'txn_3TestCharge23', amount: 240000, currency: 'usd', fee: 6990, exchange_rate: null } } } })
  if (invoiceFirst) await h.send(link + '?checkout=cs_test_1')

  // The owner says where payouts land and where sales go; Pantry reads and books them.
  const stripeBalance = at((await h.view('bank')).accounts, a => a.name === 'Stripe balance')
  await h.command('stripe.payouts', { bankAccountId: stripeBalance.id, salesAccountId: acct['4000'], from: '2026-10-01' }, h.owner, 400)
  const first = await h.command('stripe.payouts', { bankAccountId: bank.id, salesAccountId: acct['4000'], from: '2026-10-01' })
  assert.deepEqual([first.sync.read, first.sync.booked, first.sync.held, first.sync.matched], [2, 1, 1, 0])
  const view = first.payouts
  const auto = at(view.payouts, p => p.id === 'po_1TestAutomatic'), manual = at(view.payouts, p => p.id === 'po_1TestManual')
  assert.deepEqual([auto.status, auto.arrival_date, auto.amount_cents, auto.charges, auto.gross_cents, auto.invoiced_cents, auto.fee_cents, auto.refund_cents, auto.refunds], ['booked', '2026-10-09', 482848, 23, 503798, 240000, 16450, 4500, 1])
  assert.equal(auto.match, null, 'no deposit yet')
  assert.equal(manual.status, 'held'); assert.match(manual.reason, /only automatic payouts/)

  // Event-time recognition is separate from the two-line payout transfer.
  const [entry] = await entriesFor(h, 'po_1TestAutomatic')
  assert.equal(entry.entry_date, new Date(payouts.data.find(p=>p.id==='po_1TestAutomatic').created*1000).toISOString().slice(0,10))
  assert.deepEqual(lines(entry), [['Operating checking',482848,0],['Stripe balance',0,482848]])
  const payoutSource = await h.view(`reports/record/entry/${entry.id}`)
  assert.ok(payoutSource.providerEvents.some(e => e.provider === 'Stripe' && e.kind === 'payout' && e.id === auto.id))
  const invoiceSource = await h.view(`reports/record/invoice/${inv.id}`)
  assert.ok(invoiceSource.providerEvents.some(e => e.kind === 'checkout' && e.evidence.payment_intent === 'pi_card'))
  assert.ok(!JSON.stringify(payoutSource).includes(KEY)); assert.ok(!JSON.stringify(invoiceSource).includes(KEY))

  const clearing = await h.view('stripe/clearing')
  assert.equal(clearing.differenceCents,0); assert.ok(clearing.ok)
  assert.equal(at(clearing.items,i=>i.id==='txn_3TestCharge23').status,'adopted',invoiceFirst?'checkout-first receipt is adopted':'importer confirms checkout before recognizing the charge')
  assert.equal((await h.view('sales')).payments.filter(p=>p.reference==='pi_card').length,1)
  assert.equal(clearing.items.length,items.data.length)
  const reader=await h.command('integration.create',{name:'Processor observation reader',scopes:['processor-payments:read','processor-payouts:read','processor-clearing:read','processor-balances:read']})
  for(const path of ['processor-payments','processor-payouts','processor-clearing','processor-balances']) {
    const response=await h.send('/api/pantry/integration/v1/'+path,undefined,{headers:{authorization:`Bearer ${reader.token}`}})
    assert.equal(response.status,200);assert.ok(response.value.records.length,'populated '+path)
    const serialized=JSON.stringify(response.value)
    for(const privateField of ['sealed','payment_intent','checkout_url','last_error','source_json','token_hash'])assert.ok(!serialized.includes('"'+privateField+'"'))
    assert.ok(!serialized.includes(KEY))
  }

  assert.ok(clearing.items.every(i=>['posted','adopted'].includes(i.status)))
  const providerEntries=(await h.view('journal')).entries.filter(e=>['payment','bank'].includes(e.source_kind))
  assert.ok(providerEntries.length)
  for(const e of providerEntries)for(const l of e.lines)assert.deepEqual([l.class_name,l.location_name,l.project_name],Object.values(coding),'checkout receipt/fees and processor event/control lines use the reviewed mapping')
  const feeMapping=(await h.view('dimensions')).processor.find(p=>p.role==='fees')
  await h.command('dimension.processor',{role:'fees',...coding,className:'Other processor',revision:feeMapping.revision})
  await h.command('dimension.processor',{role:'fees',...coding,revision:feeMapping.revision},h.owner,409)
  await h.command('stripe.payouts-sync',{})
  const replayed=(await h.view('journal')).entries
  for(const e of providerEntries)assert.deepEqual(replayed.find(r=>r.id===e.id),e,'changing future mapping never recodes an existing provider posting')

  const charge = clearing.items.find(i => i.status === 'posted' && i.entryId)
  const chargeSource = await h.view(`reports/record/entry/${charge.entryId}`)
  assert.ok(chargeSource.providerEvents.some(e => e.kind === 'balance-transaction' && e.id === charge.id))
  assert.ok(chargeSource.audit.some(e => e.subject_kind === 'stripe-item' && e.subject_id === charge.id && e.action === 'stripe.clearing'))


  // The deposit arrives on the statement and meets the payout by itself.
  const csv = csvOf([['10/08/2026', 'ACH DEPOSIT NORTHSTAR CONSULTING', 300, 300], ['10/09/2026', 'STRIPE TRANSFER ST-K7Q2M9X4 JUNIPER LANE', 4828.48, 5128.48]])
  await h.command('statement.import', { bankAccountId: bank.id, fileName: 'checking-2026-10.csv', content: csv, opening: '0.00', closing: '5128.48', start: '2026-10-01', end: '2026-10-31', confirmLast4: '4821' })
  const matched = at((await h.view('connected')).payouts.payouts, p => p.id === 'po_1TestAutomatic').match
  assert.ok(matched?.automatic); assert.deepEqual(matched.lines.map(l => [l.posted_date, l.amount_cents]), [['2026-10-09', 482848]])

  // Reading again (by a person and by due work) books nothing twice.
  const tb = await h.view(`reports/trial-balance?to=${today()}&basis=accrual`)
  await h.command('stripe.payouts-sync', {}); await h.cron()
  assert.equal((await entriesFor(h, 'po_1TestAutomatic')).length, 1)
  assert.deepEqual(await h.view(`reports/trial-balance?to=${today()}&basis=accrual`), tb)
  assert.ok(tb.balanced)
  assert.equal(net(tb, 'Stripe balance'), 0, 'the invoice payment left Stripe balance with the payout')
  assert.equal(net(tb, 'Service revenue'), -(240000 + 263798))
  assert.equal(net(tb, 'Stripe fees'), 16450)
  assert.ok(calls.includes('GET /v1/balance'), 'the comparison uses Stripe’s reported balance')
  assert.deepEqual((await h.view('stripe/clearing')).items.map(i=>[i.id,i.entryId]).sort(),clearing.items.map(i=>[i.id,i.entryId]).sort(),'provider items keep their posting identities on replay')

  // RER Managed cannot reach Stripe yet: one plain line, and nothing to configure.
  const m = await harness({ bindings: MANAGED }); t.after(() => m.close())
  const mb = await books(m)
  const mp = (await m.view('connected')).payouts
  assert.equal(mp.available, false); assert.match(mp.reason, /not available yet on RER Managed/)
  await m.command('stripe.payouts', { bankAccountId: 'x', salesAccountId: mb.acct['4000'], from: '2026-10-01' }, m.owner, 409)
  }
})

test('REPORT-005 / CLOSE-005 / CLOSE-004 / PAYROLL-001 a Gusto payroll posts as one balanced entry (wages, employer taxes, withholdings, net pay) matched to its bank debits, once', async t => {
  const [token, info, company, payrolls] = await Promise.all(['gusto/oauth-token.json', 'gusto/token-info.json', 'gusto/company.json', 'gusto/payrolls.json'].map(json))
  const GUSTO = { GUSTO_CLIENT_ID: 'demo-client-id', GUSTO_CLIENT_SECRET: 'demo-client-secret', GUSTO_ENV: 'demo' }
  const refreshes = [], live = new Set([token.access_token])
  let refreshToken = token.refresh_token, n = 1
  const outbound = async request => {
    const url = new URL(request.url)
    assert.equal(url.origin, 'https://api.gusto-demo.com', `unexpected outbound ${request.method} ${request.url}`)
    assert.equal(request.headers.get('x-gusto-api-version'), '2026-06-15')
    if (url.pathname === '/oauth/token') {
      const body = await request.json()
      assert.deepEqual([body.client_id, body.client_secret, body.redirect_uri], [GUSTO.GUSTO_CLIENT_ID, GUSTO.GUSTO_CLIENT_SECRET, `${h.origin}/api/pantry/gusto/callback`])
      if (body.grant_type === 'authorization_code') { assert.equal(body.code, 'demo-authorization-code'); return Response.json({ ...token, expires_in: 30 }) }
      refreshes.push(body.refresh_token)
      // Each refresh token works once.
      if (body.grant_type !== 'refresh_token' || body.refresh_token !== refreshToken) return Response.json({ error: 'invalid_grant', error_description: 'The provided authorization grant is invalid, expired or revoked' }, { status: 400 })
      n++; refreshToken = `demo-refresh-token-${n}`; live.add(`demo-access-token-${n}`)
      return Response.json({ ...token, access_token: `demo-access-token-${n}`, refresh_token: refreshToken, expires_in: 30 })
    }
    assert.ok(live.has(request.headers.get('authorization')?.replace('Bearer ', '')), 'a current access token')
    if (url.pathname === '/v1/token_info') return Response.json(info)
    if (url.pathname === `/v1/companies/${company.uuid}`) return Response.json(company)
    if (url.pathname === `/v1/companies/${company.uuid}/payrolls`) {
      const q = Object.fromEntries(url.searchParams)
      assert.deepEqual([q.processing_statuses, q.include, q.per], ['processed', 'totals', '100'])
      return Response.json(q.page === '1' && q.start_date <= '2026-09-14' && q.end_date >= '2026-10-16' ? payrolls : [])
    }
    throw new Error(`unexpected Gusto call ${request.method} ${url.pathname}`)
  }
  const h = await harness({ bindings: GUSTO, outbound }); t.after(() => h.close())
  const { acct } = await books(h)
  const dimensions=(await h.view('dimensions')).settings
  await h.command('dimensions.settings',{revision:dimensions.revision,class:true,location:true,project:true})
  for(const [kind,name] of [['class','Studio payroll'],['location','New York payroll'],['project','Cedar payroll']])await h.command('dimension.save',{kind,name})
  for(const role of ['wages','taxes','benefits','reimbursements','bank','liabilities'])await h.command('dimension.payroll',{role,className:'Studio payroll',locationName:'New York payroll',projectName:'Cedar payroll'})
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-01-01', openingBalance: '30000.00' })
  // September's statement already holds Gusto's four debits for the payroll paid on the 30th.
  const september = csvOf([['09/28/2026', 'GUSTO NET 8F3A1C', -7126.58, 22873.42], ['09/28/2026', 'GUSTO TAX 8F3A1C', -2651.85, 20221.57], ['09/28/2026', 'GUSTO REIMB 8F3A1C', -125, 20096.57], ['09/28/2026', 'GUSTO CHILD SUP 8F3A1C', -100, 19996.57]])
  await h.command('statement.import', { bankAccountId: bank.id, fileName: 'checking-2026-09.csv', content: september, opening: '30000.00', closing: '19996.57', start: '2026-09-01', end: '2026-09-30', confirmLast4: '4821' })

  // The owner starts Gusto's sign-in from Settings and comes back with the company chosen.
  const { url } = await h.command('gusto.connect', {})
  const authorize = new URL(url)
  assert.equal(authorize.origin + authorize.pathname, 'https://api.gusto-demo.com/oauth/authorize')
  assert.deepEqual([authorize.searchParams.get('client_id'), authorize.searchParams.get('redirect_uri'), authorize.searchParams.get('response_type')], ['demo-client-id', `${h.origin}/api/pantry/gusto/callback`, 'code'])
  const state = authorize.searchParams.get('state')
  const back = await h.send(`/api/pantry/gusto/callback?code=demo-authorization-code&state=${state}`, undefined, { cookie: h.owner })
  assert.equal(back.status, 303); assert.equal(back.headers.get('location'), '/app/settings/payroll?gusto=connected')
  const replay = await h.send(`/api/pantry/gusto/callback?code=demo-authorization-code&state=${state}`, undefined, { cookie: h.owner })
  assert.match(decodeURIComponent(replay.headers.get('location')), /expired or was not started here/)

  const g = (await h.view('connected')).gusto
  assert.deepEqual([g.connected.company, g.connected.bank.name, g.connected.from], ['Juniper Lane Design', 'Operating checking', '2026-01-01'])
  const p1 = at(g.payrolls, p => p.check_date === '2026-09-30'), p2 = at(g.payrolls, p => p.check_date === '2026-10-15'), p3 = at(g.payrolls, p => p.check_date === '2026-10-16')
  assert.equal(g.payrolls.length, 3, 'the external payroll is not posted')
  assert.deepEqual([p1.status, p1.gross_cents, p1.employer_tax_cents, p1.withheld_cents, p1.net_cents, p1.debit_cents], ['booked', 945000, 77843, 232342, 712658, 1000343])
  assert.equal(p3.status, 'held'); assert.match(p3.reason, /tax debit of \$300\.00/)
  // CLOSE-004: the daily run flags the payroll the books could not tie, citing it and the reason.
  await h.command('continuous-check.run', {})
  const payrollFlag = (await h.view('continuous-checks')).flags.find(f => f.rule === 'payroll' && f.status === 'open')
  assert.deepEqual([payrollFlag.lines.map(l => [l.kind, l.id]), payrollFlag.subject], [[['payroll', p3.uuid]], p3.uuid]); assert.match(payrollFlag.detail, /tax debit of \$300\.00/)

  // One balanced entry on the check date, matched to the four debits by itself.
  const [entry] = await entriesFor(h, p1.uuid)
  assert.equal(entry.entry_date, '2026-09-30')
  assert.ok(entry.lines.every(l=>l.class_name==='Studio payroll'&&l.location_name==='New York payroll'&&l.project_name==='Cedar payroll'),'every mapped payroll line retains owner-selected dimensions')
  await h.command('dimension.payroll',{role:'wages',className:'Studio payroll',locationName:'New York payroll',projectName:'Cedar payroll'})
  assert.deepEqual((await entriesFor(h,p1.uuid))[0].lines,entry.lines,'changing future payroll mapping never rewrites a posted payroll')
  assert.deepEqual(lines(entry), [
    ['Employee benefits', 45000, 0], ['Employee reimbursements', 12500, 0],
    ['Operating checking', 0, 10000], ['Operating checking', 0, 12500], ['Operating checking', 0, 77843], ['Operating checking', 0, 187342], ['Operating checking', 0, 712658],
    ['Payroll liabilities', 0, 5000], ['Payroll liabilities', 0, 30000], ['Payroll liabilities', 0, 45000],
    ['Payroll taxes', 77843, 0], ['Wages and salaries', 945000, 0],
  ])
  assert.deepEqual(p1.match.lines.map(l => l.amount_cents).sort((a, b) => a - b), [-712658, -265185, -12500, -10000])
  assert.equal(p2.status, 'booked'); assert.equal(p2.match, null)

  // October's combined debit arrives later and meets the second payroll.
  const october = csvOf([['10/13/2026', 'GUSTO PAYROLL E7F0C2', -8576.5, 11420.07]])
  await h.command('statement.import', { bankAccountId: bank.id, fileName: 'checking-2026-10.csv', content: october, opening: '19996.57', closing: '11420.07', start: '2026-10-01', end: '2026-10-31', confirmLast4: '4821' })
  assert.deepEqual(at((await h.view('connected')).gusto.payrolls, p => p.uuid === p2.uuid).match.lines.map(l => l.amount_cents), [-857650])

  // Reading again refreshes the two-hour token (each refresh token once) and posts nothing twice.
  const tb = await h.view('reports/trial-balance?to=2026-10-31&basis=accrual')
  await h.command('gusto.sync', {}); await h.command('gusto.sync', {}); await h.cron()
  assert.deepEqual(refreshes.slice(0, 2), ['demo-refresh-token-1', 'demo-refresh-token-2'])
  assert.equal((await entriesFor(h, p1.uuid)).length, 1); assert.equal((await entriesFor(h, p2.uuid)).length, 1)
  assert.deepEqual(await h.view('reports/trial-balance?to=2026-10-31&basis=accrual'), tb)
  assert.ok(tb.balanced)
  assert.equal(net(tb, 'Wages and salaries'), 945000 + 820000)
  assert.equal(net(tb, 'Payroll taxes'), 77843 + 67650)
  assert.equal(net(tb, 'Operating checking'), -(1000343 + 857650), 'the two debits, against no opening entry in this test')
  assert.equal((await h.view('connected')).gusto.connected.error, '')

  const payrollSource = await h.view(`reports/record/entry/${p2.entry_id}`)
  assert.ok(payrollSource.providerEvents.some(e => e.provider === 'Gusto' && e.kind === 'payroll' && e.id === p2.uuid && e.evidence.gross_cents === 820000))
  assert.ok(payrollSource.audit.some(e => e.subject_kind === 'gusto-payroll' && e.subject_id === p2.uuid && e.action === 'gusto.payroll'))
  const yearEnd = await h.view('year-end/2026')
  assert.deepEqual(yearEnd.payroll.map(p => [p.uuid, p.ties]).sort(), [[p1.uuid, true], [p2.uuid, true], [p3.uuid, false]].sort())
  assert.equal(yearEnd.payrollTotals.gross, payrolls.filter(p => p.processed && !p.external).reduce((sum, p) => sum + Math.round(Number(p.totals.gross_pay) * 100), 0))
  assert.equal(yearEnd.checks.find(c => c.key === 'year-end-payroll').ok, false)
  assert.ok(yearEnd.checks.find(c => c.key === 'year-end-payroll').items.some(p => p.id === p3.uuid))
  const payrollMatch = (await h.view('connected')).gusto.payrolls.find(p => p.uuid === p2.uuid).match
  await h.command('match.undo', { id: payrollMatch.id, reason: 'Review payroll correction' })
  await h.command('journal.reverse', { id: p2.entry_id, date: '2026-10-31', memo: 'Correct imported payroll' })
  const reversedPayroll = await h.view('year-end/2026')
  assert.equal(reversedPayroll.payroll.find(p => p.uuid === p2.uuid).ties, false)
  assert.ok(reversedPayroll.checks.find(c => c.key === 'year-end-payroll').items.some(p => p.id === p2.uuid))

  // RER Managed cannot reach Gusto yet: one plain line, and connecting is refused.
  const m = await harness({ bindings: { ...GUSTO, ...MANAGED } }); t.after(() => m.close())
  await books(m)
  const mg = (await m.view('connected')).gusto
  assert.equal(mg.availability.available, false); assert.match(mg.availability.reason, /not available yet on RER Managed/)
  await m.command('gusto.connect', {}, m.owner, 503)
})


test('PROC-003 / CLOSE-004 omitted refund remains a named dashboard and close exception until event sync is repaired, without a balancing adjustment', async t => {
  const provider=clearingProvider(), h=await harness({outbound:provider.outbound});t.after(()=>h.close())
  const {acct}=await books(h)
  const bank=await h.command('bank-account.save',{name:'Operating checking',institution:'Chase',accountId:acct['1000'],numberLast4:'4821',openingDate:'2026-01-01',openingBalance:'0.00'})
  await h.command('stripe.connect',{secretKey:'sk_test_'+'syntheticclearingfixture0123456789'})
  await h.command('stripe.payouts',{bankAccountId:bank.id,salesAccountId:acct['4000'],from:'2026-09-01'})
  const missing=await h.view('stripe/clearing')
  assert.equal(missing.providerCents,0);assert.equal(missing.ledgerCents,10000);assert.equal(missing.differenceCents,10000);assert.equal(missing.ok,false)
  assert.ok(missing.observedAt);assert.equal(missing.complete,true)
  const refund=at(missing.items,i=>i.id==='txn_refund')
  assert.equal(refund.type,'refund');assert.equal(refund.sourceId,'re_missing');assert.equal(refund.netCents,-10000);assert.notEqual(refund.status,'posted');assert.ok(refund.reason)
  const close=at((await h.view('close/2026-09')).checks,c=>c.key==='stripe-clearing')
  assert.equal(close.ok,false);assert.ok(close.detail.includes('txn_refund'));assert.ok(close.items.some(i=>i.id==='txn_refund'))
  const dashboard=await h.view('dashboard?to=2026-09-30')
  assert.equal(dashboard.clearing.differenceCents,10000);assert.equal(dashboard.clearing.ok,false)
  // CLOSE-004: a difference first seen today is not flagged; the same difference standing for six days is, citing the account and the missing item, then clears once repaired.
  await h.command('continuous-check.run',{})
  assert.deepEqual((await h.view('continuous-checks')).flags.filter(f=>f.rule==='clearing'),[])
  await h.db.prepare("UPDATE pt_check_watch SET since = ? WHERE key LIKE 'clearing:%'").bind(new Date(Date.now()-6*864e5).toISOString().slice(0,10)).run()
  await h.command('continuous-check.run',{})
  const clearingFlag=(await h.view('continuous-checks')).flags.find(f=>f.rule==='clearing'&&f.status==='open')
  assert.ok(clearingFlag.lines.some(l=>l.kind==='account'&&l.amountCents===10000)&&clearingFlag.lines.some(l=>l.id==='txn_refund')); assert.deepEqual(clearingFlag.setting,{clearingDays:3}); assert.match(clearingFlag.detail,/\$100\.00/)
  const before=(await h.view('journal')).entries.filter(e=>e.status==='posted')
  assert.ok(before.every(e=>e.source_id!=='txn_refund'),'the omitted event has not been replaced by a made-up balancing entry')
  provider.repair();await h.command('stripe.payouts-sync',{})
  const repaired=await h.view('stripe/clearing')
  assert.equal(repaired.differenceCents,0);assert.equal(repaired.ok,true);assert.equal(at(repaired.items,i=>i.id==='txn_refund').status,'posted')
  await h.command('continuous-check.run',{})
  assert.deepEqual((await h.view('continuous-checks')).flags.filter(f=>f.rule==='clearing'),[])
  assert.equal(at((await h.view('close/2026-09')).checks,c=>c.key==='stripe-clearing').ok,true)
  assert.equal((await h.view('dashboard?to=2026-09-30')).clearing.ok,true)
  const after=(await h.view('journal')).entries.filter(e=>e.status==='posted')
  assert.equal(after.length,before.length+1)
  const entry=at(after,e=>e.id===at(repaired.items,i=>i.id==='txn_refund').entryId)
  assert.equal(entry.entry_date,'2026-09-06');assert.deepEqual(lines(entry),[['Refunds and disputes',10000,0],['Stripe balance',0,10000]])
  await h.command('stripe.payouts-sync',{});assert.equal((await h.view('journal')).entries.filter(e=>e.status==='posted').length,after.length)
  const viewer=await h.member('clearing@example.test','viewer');assert.equal((await h.view('stripe/clearing',viewer)).differenceCents,0)
  await h.view('stripe/clearing','',401)
  // A correcting reversal changes the live comparison; no stale stored pass can hide it.
  await h.command('journal.reverse',{id:entry.id,date:'2026-09-20'})
  assert.equal((await h.view('stripe/clearing')).ok,false)
})

test('AGENT-004 a retained Stripe dispute fee explains the exact clearing difference and posts once after approval', async t => {
  const provider = clearingProvider({ missingRefund: false, disputeFee: true })
  let providerAccount = 'acct_clearing'
  const h = await harness({ outbound: request => new URL(request.url).pathname === '/v1/account'
    ? Response.json({ id: providerAccount, country: 'US', default_currency: 'usd' })
    : provider.outbound(request) }); t.after(() => h.close())
  const { acct } = await books(h)
  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-01-01', openingBalance: '0.00' })
  await h.command('stripe.connect', { secretKey: 'sk_test_' + 'syntheticclearingfixture0123456789' })
  await h.command('stripe.payouts', { bankAccountId: bank.id, salesAccountId: acct['4000'], from: '2026-09-01' })
  const clearing = await h.view('stripe/clearing')
  assert.equal(clearing.complete, true)
  assert.equal(clearing.ok, false)
  assert.equal(clearing.differenceCents, 500)
  const fee = clearing.disputeFee
  assert.deepEqual([fee.id, fee.sourceId, fee.date, fee.amountCents, fee.ledgerCents, fee.providerCents],
    ['txn_dispute_fee', 'dp_clearing', '2026-09-07', 500, 500, 0])
  assert.equal(at(clearing.items, item => item.id === fee.id).entryId, null)
  const before = (await h.view('journal')).entries
  assert.ok(before.every(e => e.source_id !== fee.id))
  const agent = await h.agent()
  const observed = (await agent.call('context')).stripeDisputeFee
  assert.deepEqual(observed, fee)
  const input = { id: fee.id, revision: fee.revision }
  const prepare = () => agent.call('proposals', { kind: 'journal',
    payload: { action: 'stripe-dispute-fee', ...input, lines: [{ debit: '999.00' }] } })
  const [p, repeated] = await Promise.all([prepare(), prepare()])
  assert.equal(p.id, repeated.id)
  assert.equal(p.status, 'proposed')
  assert.deepEqual(p.refs[0], { kind: 'stripe-item', ...input })
  assert.deepEqual([p.payload.evidence.id, p.payload.evidence.amountCents], [fee.id, 500])
  assert.deepEqual(p.payload.lines.map(l => [l.accountId, l.debit, l.credit]),
    [[fee.feeAccountId, '5.00', undefined], [fee.clearingAccountId, undefined, '5.00']])
  const viewer = await h.member('dispute-viewer@example.test', 'viewer')
  await h.command('proposal.stripe-dispute-fee', input, viewer, 403)
  const bookkeeper = await h.member('dispute-bookkeeper@example.test', 'bookkeeper')
  const effects = async proposal => (await h.command('proposal.preview', { id: proposal.id, revision: proposal.revision })).effects
  const decision = (proposal, preview) => ({ id: proposal.id, revision: proposal.revision, decision: 'approve', previewToken: preview.token })
  const preview = await effects(p)
  assert.equal(preview.netIncome.after - preview.netIncome.before, -500)
  await h.command('proposal.decide', decision(p, preview), bookkeeper, 403)
  assert.deepEqual((await h.view('journal')).entries, before)

  provider.drop()
  await h.command('stripe.payouts-sync', {})
  assert.equal((await h.view('stripe/clearing')).disputeFee, null)
  await h.command('proposal.decide', decision(p, preview), h.owner, 409)
  assert.equal((await agent.call(`proposals/${p.id}`)).status, 'stale')
  assert.deepEqual((await h.view('journal')).entries, before)
  provider.repair()
  await h.command('stripe.payouts-sync', {})
  // A different Stripe connection cannot see or prepare a fee from the previous one.
  providerAccount = 'acct_other'
  await h.command('stripe.connect', { secretKey: 'synthetic-pantry-35' })
  assert.equal((await h.view('stripe/clearing')).disputeFee, null)
  assert.equal((await agent.call('context')).stripeDisputeFee, null)
  await h.command('proposal.stripe-dispute-fee', input, h.owner, 409)
  providerAccount = 'acct_clearing'
  await h.command('stripe.connect', { secretKey: 'synthetic-pantry-35' })
  assert.equal((await h.view('stripe/clearing')).disputeFee, null)
  await h.command('stripe.payouts-sync', {})
  const refreshed = await prepare()
  assert.notEqual(refreshed.id, p.id)
  await h.command('stripe.payouts-sync', {})
  const approve = decision(refreshed, await effects(refreshed))
  const decisions = await Promise.all([0, 1].map(() => h.send('/api/pantry/command/proposal.decide', approve, { cookie: h.owner })))
  assert.deepEqual(decisions.map(result => result.status).sort(), [200, 409])
  const approved = decisions.find(result => result.status === 200).value
  assert.equal(approved.status, 'approved')
  await h.command('stripe.payouts-sync', {})
  const after = (await h.view('journal')).entries
  assert.equal(after.length, before.length + 1)
  const posted = after.filter(e => e.source_id === fee.id)
  assert.equal(posted.length, 1)
  assert.deepEqual([posted[0].id, posted[0].proposal_id, posted[0].status, posted[0].entry_date],
    [approved.result_id, approved.id, 'posted', fee.date])
  assert.deepEqual(lines(posted[0]), [['Stripe balance', 0, 500], ['Stripe fees', 500, 0]])
  const tied = await h.view('stripe/clearing')
  assert.equal(tied.ok, true)
  assert.equal(tied.differenceCents, 0)
  assert.equal(tied.disputeFee, null)
  assert.equal(at(tied.items, item => item.id === fee.id).entryId, approved.result_id)
  await h.command('proposal.stripe-dispute-fee', input, h.owner, 409)
})

test('PAN-19 / AGENT-004 supported Stripe dispute fees still post automatically unless their event date is locked', async t => {
  const provider = clearingProvider({ missingRefund: false })
  const feeItem = at(provider.items, item => item.id === 'txn_dispute_fee')
  const h = await harness({ outbound: provider.outbound }); t.after(() => h.close())
  const { acct } = await books(h)
  const { tasks } = await h.command('close.tasks', { period: '2026-08' })
  for (const task of tasks) await h.command('close.task', { id: task.id, revision: task.revision, done: true, note: 'Reviewed empty month' })
  await h.command('period.lock', { period: '2026-08' })

  // The older fee arrives after close. The ordinary dispute fee is still booked on sight.
  Object.assign(feeItem, { reporting_category: 'fee', source: { id: 'dp_current', object: 'dispute' } })
  provider.items.push({ ...feeItem, id: 'txn_late_fee', amount: -200, net: -200,
    created: Date.parse('2026-08-31T23:30:00Z') / 1000, source: { id: 'dp_late', object: 'dispute' } })
  provider.payout.amount -= 200
  const payoutItem = at(provider.items, item => item.id === 'txn_payout')
  payoutItem.amount += 200
  payoutItem.net += 200

  const bank = await h.command('bank-account.save', { name: 'Operating checking', institution: 'Chase', accountId: acct['1000'], numberLast4: '4821', openingDate: '2026-01-01', openingBalance: '0.00' })
  await h.command('stripe.connect', { secretKey: 'synthetic-pantry-35' })
  await h.command('stripe.payouts', { bankAccountId: bank.id, salesAccountId: acct['4000'], from: '2026-08-01' })
  const clearing = await h.view('stripe/clearing')
  const before = (await h.view('journal')).entries
  const current = at(before, entry => entry.source_id === feeItem.id)
  assert.equal(current.entry_date, '2026-09-07')
  assert.deepEqual(lines(current), [['Stripe balance', 0, 500], ['Stripe fees', 500, 0]])
  assert.equal(clearing.differenceCents, 200)
  assert.match(at(clearing.items, item => item.id === 'txn_late_fee').reason, /locked period/)
  const fee = clearing.disputeFee
  assert.deepEqual([fee.id, fee.sourceId, fee.date, fee.amountCents], ['txn_late_fee', 'dp_late', '2026-08-31', 200])

  const p = await h.command('proposal.stripe-dispute-fee', { id: fee.id, revision: fee.revision })
  const preview = async date => (await h.command('proposal.preview', { id: p.id, revision: p.revision, date })).effects
  const decide = effects => ({ id: p.id, revision: p.revision, decision: 'approve', date: effects.date, previewToken: effects.token })
  const locked = await preview(fee.date)
  assert.deepEqual(locked.locks.map(lock => lock.id), ['2026-08'])
  await h.command('proposal.decide', decide(locked), h.owner, 409)
  const open = await preview('2026-09-01')
  assert.deepEqual(open.locks, [])
  assert.deepEqual((await h.view('journal')).entries, before)
  const approved = await h.command('proposal.decide', decide(open))
  await h.command('stripe.payouts-sync', {})
  const after = (await h.view('journal')).entries
  const posted = after.filter(entry => entry.source_id === fee.id)
  assert.equal(posted.length, 1)
  assert.deepEqual([posted[0].id, posted[0].proposal_id, posted[0].entry_date], [approved.result_id, p.id, '2026-09-01'])
  assert.deepEqual(lines(posted[0]), [['Stripe balance', 0, 200], ['Stripe fees', 200, 0]])
  assert.equal((await h.view('stripe/clearing')).ok, true)
})

test('PROC-003 a locked event and an incomplete Stripe inventory stay named and never claim a clearing tie',async t=>{
  const provider=clearingProvider({missingRefund:false})
  let incomplete=false
  const h=await harness({outbound:request=>{
    const u=new URL(request.url)
    if(incomplete&&u.pathname==='/v1/balance_transactions'&&!u.searchParams.has('payout'))return Response.json({object:'list',has_more:true,data:provider.items})
    return provider.outbound(request)
  }});t.after(()=>h.close())
  const {acct}=await books(h)
  // Lock the empty month, then add a previously unconnected bank and its late Stripe evidence.
  let close=await h.command('close.tasks',{period:'2026-09'})
  for(const task of close.tasks)await h.command('close.task',{id:task.id,revision:task.revision,done:true,note:'Reviewed empty month'})
  await h.command('period.lock',{period:'2026-09'})
  const bank=await h.command('bank-account.save',{name:'Operating checking',institution:'Chase',accountId:acct['1000'],numberLast4:'4821',openingDate:'2026-01-01',openingBalance:'0.00'})
  await h.command('stripe.connect',{secretKey:'sk_test_'+'syntheticclearingfixture0123456789'})
  await h.command('stripe.payouts',{bankAccountId:bank.id,salesAccountId:acct['4000'],from:'2026-09-01'})
  let state=await h.view('stripe/clearing')
  assert.equal(state.ok,false);assert.equal(state.ledgerCents,0)
  assert.ok(state.items.every(i=>i.status==='held'&&/locked/i.test(i.reason)),JSON.stringify(state.items))
  assert.equal((await h.view('journal')).entries.filter(e=>e.status==='posted').length,0)
  const bea=await h.member('bea-clearing@example.test','bookkeeper')
  const reopening=await h.command('period.request-reopen',{period:'2026-09',reason:'Post late Stripe evidence'},bea)
  await h.command('period.decide-reopen',{id:reopening.requests[0].id,decision:'approve',note:'Approved source activity'})
  await h.command('stripe.payouts-sync',{})
  state=await h.view('stripe/clearing');assert.equal(state.ok,true)
  assert.ok(state.items.every(i=>i.status==='posted'))
  incomplete=true;await h.command('stripe.payouts-sync',{})
  state=await h.view('stripe/clearing');assert.equal(state.ok,false);assert.equal(state.complete,false)
  assert.match(state.reason,/incomplete|pagination/i)
  assert.equal(at((await h.view('close/2026-09')).checks,c=>c.key==='stripe-clearing').ok,false)
})

test('PROC-003 the owner activity start holds unowned historical events without inventing opening sales or an adjustment',async t=>{
  const provider=clearingProvider({missingRefund:false}),h=await harness({outbound:provider.outbound});t.after(()=>h.close())
  const {acct}=await books(h)
  const bank=await h.command('bank-account.save',{name:'Operating checking',institution:'Chase',accountId:acct['1000'],numberLast4:'4821',openingDate:'2026-01-01',openingBalance:'0.00'})
  await h.command('stripe.connect',{secretKey:'sk_test_'+'syntheticclearingfixture0123456789'})
  await h.command('stripe.payouts',{bankAccountId:bank.id,salesAccountId:acct['4000'],from:'2026-09-07'})
  const held=await h.view('stripe/clearing')
  assert.equal(held.items.length,4);assert.equal(held.ok,false)
  assert.deepEqual(held.items.filter(i=>i.status==='held').map(i=>i.id).sort(),['txn_charge','txn_refund'])
  assert.ok(held.items.filter(i=>i.status==='held').every(i=>/predates.*2026-09-07/.test(i.reason)))
  assert.equal((await h.view('journal')).entries.filter(e=>e.status==='posted').length,2)
  const tb=await h.view('reports/trial-balance?to=2026-09-30&basis=accrual')
  assert.equal(net(tb,'Service revenue'),0,'no historical sales are inferred')
  await h.command('stripe.payouts',{bankAccountId:bank.id,salesAccountId:acct['4000'],from:'2026-09-01'})
  const included=await h.view('stripe/clearing');assert.equal(included.ok,true);assert.equal(included.differenceCents,0)
  assert.equal((await h.view('journal')).entries.filter(e=>e.status==='posted').length,4,'only the two authorized source events were added')
})

test('DIM-001 processor dimension requirements hold named provider events until owner coding is supplied, without duplicate or partial postings',async t=>{
 const provider=clearingProvider({missingRefund:false}),h=await harness({outbound:provider.outbound});t.after(()=>h.close())
 const {acct}=await books(h),d=await h.view('dimensions')
 await h.command('dimensions.settings',{revision:d.settings.revision,class:true,location:true,project:true})
 for(const [kind,name] of [['class','Processor studio'],['location','Processor office'],['project','Processor project']])await h.command('dimension.save',{kind,name})
 await h.command('dimension.require',{accountId:acct['4000'],kinds:['class']})
 const bank=await h.command('bank-account.save',{name:'Processor bank',institution:'Synthetic bank',numberLast4:'3434',accountId:acct['1000'],openingDate:'2026-01-01',openingBalance:'0'})
 await h.command('stripe.connect',{secretKey:'synthetic-pantry-35'})
 const fee=(await h.view('state')).accounts.find(a=>a.name==='Stripe fees')
 await h.command('dimension.require',{accountId:fee.id,kinds:['class']})
 const first=await h.command('stripe.payouts',{bankAccountId:bank.id,salesAccountId:acct['4000'],from:'2026-09-01'})
 const initial=(await h.view('journal')).entries.filter(e=>e.status==='posted')
 const held=(await h.view('stripe/clearing')).items.filter(i=>i.status==='held')
 assert.ok(held.some(i=>/dimension/i.test(i.reason)));assert.ok(held.every(i=>!i.entryId),'a refused provider item leaves no partial entry')
 const viewer=await h.member('synthetic-pantry-processor-reader@example.test','viewer')
 await h.command('dimension.processor',{role:'sales',className:'Processor studio'},viewer,403)
 await h.command('dimension.processor',{role:'sales',className:'Unknown'},h.owner,409)
 const coding={className:'Processor studio',locationName:'Processor office',projectName:'Processor project'}
 for(const role of ['sales','refunds','fees','clearing','bank','receivable'])await h.command('dimension.processor',{role,...coding})
 const results=await Promise.all([h.send('/api/pantry/command/stripe.payouts-sync',{}, {cookie:h.owner}),h.send('/api/pantry/command/stripe.payouts-sync',{}, {cookie:h.owner})])
 assert.ok(results.some(r=>r.status===200));assert.ok(results.every(r=>r.status===200||r.status===409))
 // The lease admits one reader; a concurrent request may either observe the
 // completed first sync or be refused. Check books through the public read.
 await h.command('stripe.payouts-sync',{})
 const clearing=await h.view('stripe/clearing')
 assert.equal(clearing.ok,true);assert.equal(clearing.differenceCents,0)
 assert.ok(clearing.items.every(i=>['posted','adopted'].includes(i.status)))
 const ids=clearing.items.map(i=>i.entryId);assert.equal(new Set(ids).size,ids.length)
 const entries=(await h.view('journal')).entries.filter(e=>ids.includes(e.id))
 for(const e of entries) {
  const historical=initial.find(i=>i.id===e.id)
  if(historical)assert.deepEqual(e,historical,'earlier permissible postings retain their original Unassigned coding')
  else for(const l of e.lines)assert.deepEqual([l.class_name,l.location_name,l.project_name],Object.values(coding))
 }
 const split=await h.view('reports/profit-and-loss?from=2026-09-01&to=2026-09-30&basis=accrual&columns=class')
 assert.equal(split.totals.find(r=>r.id==='net-income').values[split.columns.findIndex(c=>c.label==='Processor studio')],96500)
 assert.equal(split.totals.find(r=>r.id==='net-income').values.at(-1),86500)
 await h.command('stripe.payouts-sync',{})
 assert.deepEqual((await h.view('journal')).entries.filter(e=>ids.includes(e.id)),entries)
})
