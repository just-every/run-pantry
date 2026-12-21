import assert from 'node:assert/strict'
import { lab as billLab } from './mcp-payables.mjs'
import { lab as invoiceLab } from './mcp-receivables.mjs'

export const june = '2026-06-30', july = '2026-07-01', end = '2026-07-31', august = '2026-08-01'
export const detail = (h, report, to, ...line) => h.view('reports/detail?' + new URLSearchParams({
  report, from: '2026-06-01', to, basis: 'accrual', line: JSON.stringify(line),
}))
export const allocation = (target, amount) => ({ targetId: target.id, amount })
export const evidence = async h => (await h.db.prepare(`SELECT
  (SELECT count(*) FROM pt_journal_entries) AS entries, (SELECT count(*) FROM pt_journal_lines) AS lines,
  (SELECT count(*) FROM pt_payments) AS payments, (SELECT count(*) FROM pt_allocations) AS allocations,
  (SELECT count(*) FROM pt_approvals) AS approvals, (SELECT count(*) FROM pt_audit) AS actions,
  (SELECT count(*) FROM pt_notifications) AS notifications`).first())

export async function books(t, report) {
  const ap = report === 'payables'
  const lab = await (ap ? billLab : invoiceLab)(t)
  const { h, read, bank } = lab
  const post = ap ? lab.bill : lab.issue, pay = ap ? lab.payment : lab.receipt
  const kind = ap ? 'bill' : 'invoice', sign = ap ? -1 : 1
  const record = (target, date, amount, allocations = [allocation(target, amount)]) => ({
    direction: ap ? 'paid' : 'received', date, amount, allocations, bankAccountId: bank.id,
    contactId: ap ? target.vendor_id : target.customer_id, reference: 'Private settlement',
  })
  const reverse = payment => h.command('journal.reverse', { id: payment.journal_id, date: august, memo: 'Private correction' })

  // Independently read the posted accrual lines, including a zero closing
  // balance (the trial balance omits zero rows), then compare both reports.
  async function check(asOf, expected, exceptions) {
    const native = await h.view('reports/' + report + '?to=' + asOf)
    const trial = await h.view('reports/trial-balance?basis=accrual&to=' + asOf)
    const ledger = await h.view('reports/general-ledger?' + new URLSearchParams({
      from: '2026-01-01', to: asOf, basis: 'accrual', account: native.control.id,
    }))
    const control = ledger.accounts.flatMap(a => a.rows).reduce((n, l) => n + sign * (l.debit_cents - l.credit_cents), 0)
    assert.equal(trial.balanced, true)
    assert.deepEqual(trial.rows.filter(r => r.subtype === report.slice(0, -1)).map(r => sign * r.net), control ? [control] : [])
    const signed = await read(asOf)
    const items = signed[kind + 's']
    assert.deepEqual([signed.currency, signed.basis, native.basis], ['CAD', 'accrual', 'accrual'])
    assert.deepEqual([signed.openTotal, signed.unappliedPayments, signed.unappliedCredits, control], expected, asOf)
    assert.deepEqual([signed.subledger, native.subledger, signed.controlBalance, native.control.balance],
      [control, control, control, control])
    assert.equal(signed.openTotal - signed.unappliedPayments - signed.unappliedCredits + (signed.valuation ?? 0), control)
    assert.equal(signed.current + signed.overdue + signed.unaged, signed.openTotal)
    assert.equal(native.unapplied, signed.unappliedPayments + signed.unappliedCredits)
    assert.equal(native.itemsTotal, signed.openTotal)
    assert.equal(native.unaged, signed.unaged)
    assert.deepEqual(native.totals, signed.buckets.map(b => b.open))
    assert.deepEqual(native.items.map(i => [i.id, i.bucket, i.open]), items.map(i => [i[kind + 'Id'], i.bucket, i.open]))
    for (const item of items) assert.equal(item.total - item.appliedPayments - item.appliedCredits, item.open)
    assert.deepEqual(signed.missingEvidence, { control: false, postingCount: 0, dueDateCount: 0 })
    assert.deepEqual([signed.unexplained, signed.agrees, native.agrees], [0, !exceptions, !exceptions])
    assert.deepEqual(signed.allocationExceptions, exceptions)
    assert.deepEqual(native.allocationExceptions, exceptions)
    return { signed, items }
  }
  return { ...lab, ap, post, pay, record, reverse, check, kind }
}
