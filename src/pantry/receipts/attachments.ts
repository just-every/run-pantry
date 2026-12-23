// Which documents belong to which ledger entry. A document attaches to a bill,
// invoice, payment or journal entry; an entry keeps every document of the
// record it came from, and a bill payment keeps the bill's.
import { type Data } from '../core'
import { all } from '../db'

// D1 limits compound SELECTs, so each path is its own query or EXISTS term.
const directPaths = [
  "SELECT e.id AS entry_id, e.document_id FROM pt_journal_entries e WHERE e.document_id IS NOT NULL",
  "SELECT d.linked_id AS entry_id, d.id AS document_id FROM pt_documents d WHERE d.linked_kind = 'journal'",
  "SELECT p.journal_id AS entry_id, d.id AS document_id FROM pt_payments p JOIN pt_documents d ON d.linked_kind = 'payment' AND d.linked_id = p.id",
  "SELECT b.journal_id AS entry_id, d.id AS document_id FROM pt_bills b JOIN pt_documents d ON d.linked_kind = 'bill' AND d.linked_id = b.id WHERE b.journal_id IS NOT NULL",
  "SELECT i.journal_id AS entry_id, d.id AS document_id FROM pt_invoices i JOIN pt_documents d ON d.linked_kind = 'invoice' AND d.linked_id = i.id WHERE i.journal_id IS NOT NULL",
]
const billPaymentPath = "SELECT p.journal_id AS entry_id, d.id AS document_id FROM pt_payments p JOIN pt_allocations a ON a.source_kind = 'payment' AND a.source_id = p.id AND a.target_kind = 'bill' JOIN pt_documents d ON d.linked_kind = 'bill' AND d.linked_id = a.target_id"
const PATHS = [...directPaths, billPaymentPath]

/** Retained originals behind the two months compared at close. */
export async function closeDocuments(db: D1Database, start: string, end: string) {
  const rows = await Promise.all([...directPaths, billPaymentPath + " WHERE a.voided_by IS NULL"].map(path => all(db, `SELECT DISTINCT x.entry_id, d.id, d.sha256 FROM (${path}) x
    JOIN pt_journal_entries j ON j.id = x.entry_id JOIN pt_documents d ON d.id = x.document_id
    JOIN pt_document_objects o ON o.document_id = d.id
    WHERE j.status = 'posted' AND j.entry_date BETWEEN ? AND ? AND d.erased_at IS NULL
    AND (d.duplicate_of IS NULL OR d.duplicate_decision = 'keep')
    AND o.state IN ('staged', 'ready') ORDER BY x.entry_id, d.id`, start, end)))
  return rows.flat()
}

/** SQL condition: the entry `alias` keeps at least one document. */
export const hasDocument = (alias: string) => '(' + PATHS.map(p => `EXISTS (SELECT 1 FROM (${p}) x WHERE x.entry_id = ${alias}.id)`).join(' OR ') + ')'

// Opening balances buy nothing, though a payment the bank had not taken yet is money out of the bank in them.
const needsReceipt = (entry: string) => `${entry}.status = 'posted' AND ${entry}.source_kind <> 'opening' AND ${entry}.reversed_by_id IS NULL AND ${entry}.reverses_id IS NULL
  AND NOT ${hasDocument(entry)}
  AND NOT EXISTS (SELECT 1 FROM pt_receipt_waivers w WHERE w.entry_id = ${entry}.id)`

export const journalReceiptOutstanding = (id: string) =>
  `EXISTS (SELECT 1 FROM pt_journal_entries e WHERE e.id = ${id} AND ${needsReceipt('e')})`

const expenseDebit = `EXISTS (SELECT 1 FROM pt_journal_lines x JOIN pt_accounts xa ON xa.id = x.account_id
  WHERE x.entry_id = e.id AND x.debit_cents > 0 AND xa.type = 'expense')`
const billPayment = `EXISTS (SELECT 1 FROM pt_payments p JOIN pt_allocations x
  ON x.source_kind = 'payment' AND x.source_id = p.id AND x.target_kind = 'bill' WHERE p.journal_id = e.id)`
const outgoingBankLines = `FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id = e.id
  JOIN pt_accounts a ON a.id = l.account_id AND a.subtype = 'bank'`
const spendingWithoutReceipt = `${needsReceipt('e')} AND l.credit_cents > 0 AND NOT ${billPayment}
  AND EXISTS (SELECT 1 FROM pt_journal_lines o JOIN pt_accounts oa ON oa.id = o.account_id WHERE o.entry_id = e.id AND oa.subtype <> 'bank' AND oa.type <> 'equity')`
const receiptThreshold = '(SELECT receipt_cents FROM pt_books_agent WHERE id = 1)'

export const expenseReceiptOutstanding = (id: string) => `EXISTS (SELECT e.id ${outgoingBankLines}
  WHERE e.id = ${id} AND ${spendingWithoutReceipt} AND ${expenseDebit}
  GROUP BY e.id HAVING SUM(l.credit_cents) > ${receiptThreshold})`

/** The documents of each entry, by entry id. */
export async function entryDocuments(db: D1Database) {
  const out: Record<string, Data[]> = {}, seen = new Set<string>()
  for (const path of PATHS) {
    const rows = await all<{ entry_id: string; id: string; name: string; media_type: string; sha256: string }>(db, `SELECT x.entry_id, d.id, d.name, d.media_type, d.sha256 FROM (${path}) x JOIN pt_documents d ON d.id = x.document_id ORDER BY d.uploaded_at, d.id`)
    for (const r of rows) if (!seen.has(r.entry_id + r.id)) { seen.add(r.entry_id + r.id); (out[r.entry_id] ??= []).push({ id: r.id, name: r.name, media_type: r.media_type, sha256: r.sha256 }) }
  }
  return out
}

/**
 * Spending in the period that keeps no receipt: posted entries that take money
 * out of a bank or card account, other than transfers between them, an owner's own draw and bills'
 * payments (the bill holds the receipt; the bill check covers it), with no
 * document and no recorded reason.
 */
export async function missingReceipts(db: D1Database, start: string, end: string, expenseOver?: number) {
  const expensesOnly = expenseOver !== undefined
  const bankDetails = `LEFT JOIN pt_bank_lines bl ON bl.id = (
    SELECT mb.bank_line_id FROM pt_journal_lines jl JOIN pt_match_postings mp ON mp.journal_line_id = jl.id AND mp.active = 1
    JOIN pt_match_bank_lines mb ON mb.match_id = mp.match_id AND mb.active = 1
    WHERE jl.entry_id = e.id ORDER BY mb.bank_line_id LIMIT 1)
    LEFT JOIN pt_bank_accounts ba ON ba.id = bl.bank_account_id`
  return all(db, `SELECT e.id, e.number, e.entry_date, e.memo, e.source_kind, SUM(l.credit_cents) AS amount_cents
    ${expensesOnly ? ', bl.description, bl.payee, ba.name AS bank_name' : ''}
    ${outgoingBankLines}
    ${expensesOnly ? bankDetails : ''}
    WHERE ${spendingWithoutReceipt} AND e.entry_date BETWEEN ? AND ? ${expensesOnly ? `AND ${expenseDebit}` : ''}
    GROUP BY e.id ${expensesOnly ? 'HAVING SUM(l.credit_cents) > ?' : ''}
    ORDER BY e.entry_date, e.number`, start, end, ...(expensesOnly ? [expenseOver] : []))
}

// A liability account linked to Bank is a card account. Match the credited
// card leg of a posted expense, regardless of how it was filed.
export const missingCardCharges = `SELECT e.id, e.entry_date, e.number, e.memo, b.id AS card_id,
    b.name AS card_name, b.number_last4, l.credit_cents AS amount_cents
  FROM pt_journal_entries e JOIN pt_journal_lines l ON l.entry_id = e.id
  JOIN pt_bank_accounts b ON b.account_id = l.account_id
  JOIN pt_accounts a ON a.id = l.account_id AND a.type = 'liability' AND a.subtype = 'bank'
  WHERE ${needsReceipt('e')} AND l.credit_cents > ${receiptThreshold}
    AND ${expenseDebit} AND NOT ${billPayment}`

/** A matched charge must identify one live statement line and exactly one posting. */
export const cardholderCharge = `SELECT charge.*, h.email, h.revision AS assignment_revision
  FROM (${missingCardCharges}) charge JOIN pt_receipt_cardholders h ON h.bank_account_id = charge.card_id
  WHERE h.active = 1 AND NOT EXISTS (SELECT 1 FROM pt_periods p WHERE p.status = 'locked' AND charge.entry_date BETWEEN p.start_date AND p.end_date)
    AND (SELECT COUNT(*) FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id
      WHERE l.entry_id = charge.id AND a.subtype = 'bank' AND l.credit_cents > 0) = 1
    AND NOT EXISTS (SELECT 1 FROM pt_journal_lines l
      JOIN pt_match_postings mp ON mp.journal_line_id = l.id AND mp.active = 1
      WHERE l.entry_id = charge.id AND (
        (SELECT COUNT(*) FROM pt_match_postings x WHERE x.match_id = mp.match_id AND x.active = 1) <> 1
        OR (SELECT COUNT(*) FROM pt_match_bank_lines x WHERE x.match_id = mp.match_id AND x.active = 1) <> 1
        OR NOT EXISTS (SELECT 1 FROM pt_match_bank_lines mb JOIN pt_bank_lines bl ON bl.id = mb.bank_line_id
          WHERE mb.match_id = mp.match_id AND mb.active = 1 AND bl.bank_account_id = charge.card_id
            AND bl.amount_cents = -charge.amount_cents AND bl.removed_at IS NULL AND bl.excluded_at IS NULL)))`

const STOP = new Set(['the', 'inc', 'llc', 'co', 'corp', 'company', 'ltd', 'store', 'shop', 'pos', 'debit', 'purchase', 'card', 'payment', 'online', 'www', 'com'])
const words = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP.has(w) && !/^\d+$/.test(w))

/** 0..1: how well a bank description or record name names the vendor. */
export function vendorLikeness(vendor: string | null, text: string) {
  if (!vendor) return 0
  const v = words(vendor), t = words(text), compact = t.join('')
  if (!v.length) return 0
  if (compact.includes(v.join(''))) return 1
  return v.filter(w => t.includes(w) || (w.length >= 4 && compact.includes(w))).length / v.length
}

export { candidates, type Candidate } from './matches'
