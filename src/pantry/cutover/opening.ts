// What a move opens the books with: each account, the open items and the bank
// against it. The person who signs off compares this with the old books, on the
// Move in page or through their agent, so both read it from here.
import { addDays, type Data } from '../core'
import { all } from '../db'
import { ageing } from '../reports'
import { waitsForStatement } from './opening-bank'

export async function openingBalances(db: D1Database, cut: Data) {
  const lines = await all(db, `SELECT a.id, a.code, a.name, a.subtype, l.debit_cents, l.credit_cents, l.memo FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id WHERE l.entry_id = ? ORDER BY a.code, l.line_no`, cut.opening_entry_id)
  const net = new Map<string, Data>()
  for (const l of lines) { const a = net.get(l.id) ?? { accountId: l.id, code: l.code, name: l.name, net: 0 }; a.net += l.debit_cents - l.credit_cents; net.set(l.id, a) }
  const trialBalance = [...net.values()].map(({ net: n, ...a }) => ({ ...a, debit: Math.max(n, 0), credit: Math.max(-n, 0) }))
  const control = (subtype: string) => lines.filter(l => l.subtype === subtype).reduce((s, l) => s + l.debit_cents - l.credit_cents, 0)
  const side = async (kind: 'receivable' | 'payable') => {
    const r = await ageing(db, kind, cut.cutover_date), opening = kind === 'receivable' ? control(kind) : -control(kind)
    return { items: r.items.length, open: r.itemsTotal, credits: r.unapplied, net: r.subledger, trialBalance: opening, agrees: r.subledger === opening }
  }
  const banks = (await all(db, 'SELECT id, account_id, name, number_last4, opening_date, opening_cents FROM pt_bank_accounts ORDER BY name')).map(b => {
    const waiting = lines.filter(l => l.id === b.account_id && waitsForStatement(l.memo))
    return { id: b.id, name: b.name, last4: b.number_last4, statementDate: b.opening_date, statementBalance: b.opening_cents, itemsToClear: waiting.length, toClear: waiting.reduce((s, l) => s + l.debit_cents - l.credit_cents, 0),
      books: lines.filter(l => l.id === b.account_id).reduce((s, l) => s + l.debit_cents - l.credit_cents, 0), firstStatementStarts: addDays(b.opening_date, 1) }
  })
  const [receivables, payables] = await Promise.all([side('receivable'), side('payable')])
  return { trialBalance, totals: { debit: trialBalance.reduce((s, a) => s + a.debit, 0), credit: trialBalance.reduce((s, a) => s + a.credit, 0) }, receivables, payables, banks }
}
