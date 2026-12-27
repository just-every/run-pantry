// Exercise the shop and payout commands together, including what survives a restart.
import assert from 'node:assert/strict'

export async function paymentProof({ write, bank, acct, h }, customerId) {
  const date = '2026-08-13', payment = reference => reference ? { provider: 'stripe', reference } : null
  const item = (number, reference, total) => ({ id: 'Shop order ' + number, number, date, currency: 'AUD', total, payment: payment(reference),
    lines: [{ kind: 'goods', description: 'Towels', quantity: 1, gross: total, tax: total / 11, taxRate: '10' }] })
  const credit = (sale, number, reference) => ({ ...item(number, reference, 1100), saleNumber: sale.number, saleId: sale.id })
  const issue = async (seller, sale, ...refunds) => {
    const result = await write('sales.record', { customerId, accounts: { goods: acct['4000'] },
      sales: { format: 'rer-sales/1', unit: 'minor', seller, sales: [sale], refunds } })
    assert.deepEqual(result.refused, [])
    return result.recorded
  }
  const line = (id, gross, ...references) => ({ id, date, type: gross > 0 ? 'sale' : 'refund', gross: String(gross), references })
  const pay = (id, ...lines) => write('payout.record', { bankAccountId: bank.id,
    payout: { id, provider: 'stripe', arrivalDate: date, currency: 'AUD', amount: String(lines.reduce((n, l) => n + Number(l.gross), 0)) }, lines })
  const row = (p, id) => p.lines.find(l => l.id === id)

  // A local refund and payment with the same spelling in another shop are insufficient.
  const pi = 'pi_Twin-012', re = 're_Twin-012', scope = id => 'stripe:acct_Scarf:' + id
  const bare = item('P-B', pi, 4400), scoped = item('P-A', scope(pi), 4400)
  await issue('Towels', bare, credit(bare, 'P-RB', re))
  await pay('po_bare', line('payment_bare', 44, bare.number, pi))
  const request = () => pay('po_before', line('before', -11, scope(re), scope(pi)))
  const first = await request()
  assert.equal(row(first, 'before').status, 'waiting')
  const [parent, right] = await issue('Scarves', scoped, credit(scoped, 'P-RA', scope(re)))
  await pay('po_scarves', line('payment_scoped', 44, scoped.number, scope(pi)))
  await h.restart()
  const later = await request(), match = row(later, 'before').record
  assert.deepEqual([match.invoiceId, match.creditId, later.journalId], [parent.id, right.id, first.journalId])

  // The first payment ID must survive a weaker retry. The second instalment
  // has its own refund capacity, even though the shop named only the first.
  const order = item('P-C', 'pi_First-03', 4400), ids = ['re_P1', 're_P2', 're_P3']
  const part = (...refs) => line('part_one', 11, order.id, ...refs)
  const second = line('part_two', 33, order.number, 'pi_Second-03')
  const one = line('first_return', -11, ids[0], 'pi_First-03'), two = line('second_return', -11, ids[1], 'pi_Second-03')
  const waiting = await pay('po_parts', part('pi_First-03'), second, two, one)
  const [, a, b] = await issue('Towels', order, ...ids.map((ref, i) => credit(order, 'P-C' + i, ref)))
  await h.restart()
  const done = await pay('po_parts', one, two, second, part())
  assert.deepEqual([row(done, one.id).record.creditId, row(done, two.id).record.creditId, done.journalId], [a.id, b.id, waiting.journalId])
  await h.restart()
  const more = await pay('po_more', line('more', -11, ids[2], 'pi_First-03'))
  assert.equal(row(more, 'more').status, 'waiting')
}
