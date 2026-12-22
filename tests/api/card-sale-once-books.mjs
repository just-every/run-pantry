// An invented company that takes cards through Stripe, bills with a tool called
// Nectar and sells in a Stall shop. Pantry's own Stripe connection is set up,
// its automatic booking still off. A signed bookkeeper has only the tools.
import assert from 'node:assert/strict'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { businessInstallation } from './business-installation.mjs'
import { month, on } from './payment-link-stripe.mjs'

export const errorOf = r => r.value.error?.data ?? r.value.result?._meta?.['com.runeditrun/error']
export const monthEnd = on(new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate())
export const today = new Date().toISOString().slice(0, 10)

export async function cardBusiness(t, stripe) {
  const { h, pair, adopt, mcp } = await businessInstallation(t, { entry: t.entry, outbound: stripe.outbound })
  await pair()
  await adopt(autonomousPolicy())
  const { command, view } = h
  await command('entity.save', { legalName: 'Harbour Lane Prints LLC', entityType: 'single-member-llc', state: 'NY', fiscalYearStart: 1, taxMethod: 'accrual', booksStart: on(1) })
  await command('chart.start', {})
  const chart = Object.fromEntries((await view('state')).accounts.map(a => [a.code, a.id]))
  await command('bank-account.save', { name: 'Checking', institution: 'Mill Bank', accountId: chart['1000'], numberLast4: '3301', openingDate: on(1), openingBalance: '0' })
  await command('stripe.connect', { secretKey: 'synthetic-pantry-2020' })

  let key = 0
  const ask = (name, args = {}) => mcp('tools/call', { name: 'pantry.' + name, arguments: args })
  const read = async (name, args) => {
    const r = await ask(name, args)
    assert.equal(errorOf(r)?.code, undefined, name + ' ' + JSON.stringify(errorOf(r) ?? r.value.error))
    return r.value.result.structuredContent
  }
  const write = (name, args) => read(name, { ...args, idempotency_key: 'once-' + ++key })

  const { accounts, banks } = await read('books.inspect')
  const income = accounts.find(a => a.code === '4000').id, checking = accounts.find(a => a.code === '1000').id
  const fees = accounts.find(a => a.name === 'Stripe fees').id, bank = banks.find(b => b.number_last4 === '3301').id
  const contact = async (kind, name) => (await write('contact.record', { kind, name })).id
  const booking = { bankAccountId: bank, salesAccountId: income }

  // Cents by account name, income and money owed negative. Nothing at zero.
  const balances = async (asOf = today) => Object.fromEntries((await view('reports/trial-balance?to=' + asOf)).rows.filter(r => r.net).map(r => [r.name, r.net]))
  const entries = () => h.db.prepare("SELECT count(*) AS n FROM pt_journal_entries WHERE status='posted'").first('n')
  // Due work reads Stripe every few hours; this makes the next read due now.
  const later = async () => {
    await h.db.prepare('UPDATE pt_stripe SET payouts_synced_at=NULL').run()
    await h.cron()
    await command('stripe.events-compare', {})
  }
  const open = async numbers => {
    const { invoices } = await view('sales')
    return Object.fromEntries(numbers.map(n => [n, invoices.find(i => i.number === n)?.open_cents]))
  }
  return { h, command, view, ask, read, write, income, checking, fees, bank, booking, contact, balances, entries, later, open,
    ...await nectar(h, { income, bank }), ...shop(write, income) }
}

/** Nectar speaks sales-ledger/1 with a credential of its own, and pays into Checking. */
async function nectar(h, { income, bank }) {
  const { token } = await h.command('integration.create', { name: 'Nectar', scopes: ['contacts:write', 'invoices:write', 'payments:write', 'post'] })
  const entry = (id, kind, day, more) => ({ id, kind, date: on(day), currency: 'USD', customer: { id: 'c1', name: 'Marlow School' }, ...more })
  const line = cents => [{ description: 'Print workshop', net: cents, tax: null }]
  return {
    bill: (n, day, cents) => entry('n' + n, 'invoice', day, { number: 'N-' + n, due: on(day), total: cents, lines: line(cents) }),
    paid: (n, day, cents, reference) => entry('p' + n, 'payment', day, { amount: cents, reference, applied: [{ invoice: 'n' + n, amount: cents }] }),
    creditOf: (n, day, cents) => entry('k' + n, 'credit', day, { number: 'N-C' + n, invoice: 'n' + n, total: cents, lines: line(cents), reason: 'One seat missed' }),
    refundOf: (n, day, cents) => entry('r' + n, 'refund', day, { of: 'k' + n, amount: cents, reason: 'One seat missed' }),
    /** What Pantry answers for each entry: its status, or why it was refused. */
    async nectarSends(list, more = {}) {
      const r = await h.send('/api/pantry/integration/v1/sales-ledger', { shape: 'sales-ledger/1', source: 'nectar', startedBy: 'agent', accounts: { income, bank }, ...more, entries: list },
        { headers: { authorization: `Bearer ${token}` } })
      assert.equal(r.status, 200, JSON.stringify(r.value))
      return r.value.results.map(x => x.code ?? x.status)
    },
  }
}

/** The Stall shop's export, carried to pantry.sales.record unchanged. */
function shop(write, income) {
  const uuid = (kind, n) => `${kind}a000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const line = cents => [{ kind: 'goods', description: 'Art print', quantity: 1, gross: cents, tax: null, taxRate: null }]
  const record = (number, day, cents, reference) => ({ number, date: on(day), currency: 'USD', payment: { provider: 'stripe', reference }, lines: line(cents), total: cents })
  return {
    shopSale: (n, day, cents, reference) => ({ id: uuid('5', n), ...record('S-' + n, day, cents, reference) }),
    shopRefund: (n, day, cents, reference) => ({ id: uuid('6', n), saleNumber: 'S-' + n, ...record('S-' + n + '-R', day, cents, reference) }),
    shopSends: (customerId, sales, refunds = []) => write('sales.record', { customerId, accounts: { goods: income }, taxCodes: { other: 'exempt' },
      sales: { format: 'rer-sales/1', unit: 'minor', seller: 'stall', sales, refunds, leftOut: [], next: null } }),
  }
}
