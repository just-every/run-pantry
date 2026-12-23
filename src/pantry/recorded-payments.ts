// Existing payments are offered before adding another expense or receipt.
import type { Data } from './core'
import { all } from './db'
import { checkPaymentCandidates } from './checks/matching'
import { carriedByPayout } from './processor-payouts/carried'
import { namesBusiness, plain } from './trading-name'

/** Whether a bank line's words carry this reference. A billing tool can send the bank's words with a column Pantry does not keep. */
export function namesMoney(reference: string, words: string) {
  const a = plain(reference), b = plain(words)
  return a.length >= 3 && b.includes(a) || b.length >= 5 && a.includes(b)
}

export async function recordedPaymentCandidates(db: D1Database, lines: Data[]) {
  const offers: Record<string, Data[]> = await checkPaymentCandidates(db, lines)
  const open = lines.filter(l => !l.match_id && !l.removed_at && !l.excluded_at)
  const byId = new Map(open.map(l => [l.id, l]))
  for (let i = 0; i < open.length; i += 90) {
    const chunk = open.slice(i, i + 90)
    const candidates = await all(db, `SELECT x.id AS lineId, x.amount_cents AS amount, p.id AS paymentId,
        p.direction, p.payment_date, p.reference, p.method, p.card_last4,
        c.name AS vendor, c.bank_reference, l.id AS journalLineId
      FROM pt_bank_lines x JOIN pt_payments p ON p.bank_account_id = x.bank_account_id
      JOIN pt_contacts c ON c.id = p.contact_id JOIN pt_bank_accounts b ON b.id = p.bank_account_id
      JOIN pt_journal_lines l ON l.entry_id = p.journal_id AND l.account_id = b.account_id
      JOIN pt_journal_entries e ON e.id = l.entry_id
      WHERE x.id IN (${chunk.map(() => '?').join(',')}) AND x.removed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM pt_checks ch WHERE ch.payment_id = p.id)
        AND p.reversal_id IS NULL AND e.status = 'posted' AND e.reversed_by_id IS NULL
        AND l.debit_cents - l.credit_cents = x.amount_cents
        AND p.payment_date BETWEEN date(x.posted_date, '-7 days') AND date(x.posted_date, '+7 days')
        AND NOT EXISTS (SELECT 1 FROM pt_match_postings mp WHERE mp.journal_line_id = l.id AND mp.active = 1) AND e.id NOT IN (${carriedByPayout})
        AND NOT EXISTS (SELECT 1 FROM pt_match_bank_lines mb WHERE mb.bank_line_id = x.id AND mb.active = 1)
      ORDER BY p.payment_date, p.id`, ...chunk.map(l => l.id))
    for (const p of candidates) {
      const line = byId.get(p.lineId)!, said = `${line.description} ${line.reference ?? ''}`, byReference = namesMoney(p.reference, said)
      const named = byReference || namesBusiness(p.vendor, said) || plain(p.bank_reference ?? '').length >= 3 && plain(said).includes(plain(p.bank_reference))
      ;(offers[line.id] ??= []).push({ ...p, named, byReference })
    }
  }
  for (const list of Object.values(offers)) list.sort((a, b) => Number(b.named) - Number(a.named))
  return offers
}
