// Only load the fields needed to establish the dates and identity of pending
// work. Group by record type across the queue, including repeated citations.
import { Fault, requireThat, text, type Data } from './core'
import { REF_TABLES, type Ref } from './proposal-input'
import { all } from './db'

const sources: Record<string, string> = {
  journal: 'SELECT id, revision, entry_date, status, source_kind, document_id FROM pt_journal_entries',
  document: 'SELECT id, linked_kind, linked_id FROM pt_documents',
  account: 'SELECT id, revision, active, subtype FROM pt_accounts',
  bill: 'SELECT id, revision, bill_date, status, vendor_id, opening FROM pt_bills',
  payment: 'SELECT id, payment_date, contact_id, direction, reversal_id, amount_cents FROM pt_payments',
  invoice: `SELECT i.id, i.revision, i.issue_date, i.kind, i.status, i.customer_id, i.deposit, i.approved_revision,
      original.issue_date AS credit_date, plan.deposit_id, deposit.date AS deposit_date,
      EXISTS (SELECT 1 FROM pt_invoice_lines l WHERE l.invoice_id = i.id AND l.billable_expense_id IS NOT NULL) AS rebilled
    FROM pt_invoices i LEFT JOIN pt_invoices original ON original.id = i.credit_for
    LEFT JOIN pt_invoice_deposit_plans plan ON plan.invoice_id = i.id
    LEFT JOIN pt_customer_deposits deposit ON deposit.id = plan.deposit_id`,
  'bank-line': `SELECT l.id, l.posted_date, l.amount_cents, l.removed_at, l.excluded_at, b.account_id, b.id AS bank
    FROM pt_bank_lines l JOIN pt_bank_accounts b ON b.id = l.bank_account_id`,
  'journal-line': `SELECT l.id, l.account_id, l.debit_cents - l.credit_cents AS amount, j.entry_date, j.status, j.reversed_by_id
    FROM pt_journal_lines l JOIN pt_journal_entries j ON j.id = l.entry_id`,
  // Completion also marks the matches behind a statement. One match
  // can include several dates on either side of the bank reconciliation.
  statement: `SELECT s.id, s.start_date, s.end_date, b.account_id,
      (SELECT min(j.entry_date) FROM pt_bank_lines l
       JOIN pt_match_bank_lines m ON m.bank_line_id = l.id AND m.active = 1
       JOIN pt_match_postings mp ON mp.match_id = m.match_id AND mp.active = 1
       JOIN pt_journal_lines jl ON jl.id = mp.journal_line_id JOIN pt_journal_entries j ON j.id = jl.entry_id
       WHERE l.bank_account_id = b.id AND l.posted_date BETWEEN s.start_date AND s.end_date) AS earliest_posting,
      (SELECT min(other.posted_date) FROM pt_bank_lines l
       JOIN pt_match_bank_lines m ON m.bank_line_id = l.id AND m.active = 1
       JOIN pt_match_bank_lines mb ON mb.match_id = m.match_id AND mb.active = 1
       JOIN pt_bank_lines other ON other.id = mb.bank_line_id
       WHERE l.bank_account_id = b.id AND l.posted_date BETWEEN s.start_date AND s.end_date) AS earliest_line
    FROM pt_statements s
    JOIN pt_bank_accounts b ON b.id = s.bank_account_id`,
  contact: 'SELECT id, active, kind FROM pt_contacts',
  bank: 'SELECT id FROM pt_bank_accounts',
  tax: 'SELECT id, active FROM pt_tax_codes',
}

export function invalidProposal(error: unknown) {
  if (!(error instanceof Fault || error instanceof SyntaxError || error instanceof RangeError || error instanceof TypeError)) throw error
}

export async function pendingRecords(db: D1Database) {
  const rows = await all(db, "SELECT id, summary, kind, payload, refs FROM pt_proposals WHERE status = 'proposed' ORDER BY id")
  const ids = new Map<string, Set<string>>()
  function collect(kind: string, id: unknown) {
    if (typeof id !== 'string' || !id) return
    if (!ids.has(kind)) ids.set(kind, new Set())
    ids.get(kind)!.add(id)
  }
  for (const row of rows) {
    try {
      const refs = JSON.parse(row.refs), p = JSON.parse(row.payload)
      requireThat(Array.isArray(refs) && p && typeof p === 'object' && !Array.isArray(p), 'Invalid proposal')
      for (const ref of refs) {
        requireThat(typeof ref.kind === 'string' && Object.hasOwn(REF_TABLES, ref.kind), 'Unknown citation')
        collect(ref.kind, text(ref.id, 'Citation'))
      }
      // These optional inputs are not revisioned citations at filing.
      if (Array.isArray(p.lines)) for (const line of p.lines) collect('contact', line?.contactId)
      if (Array.isArray(p.create)) for (const item of p.create) {
        collect('account', item?.accountId)
        collect('bank', item?.otherBankAccountId)
        collect('tax', item?.taxCodeId)
        collect('contact', item?.contactId)
        collect('document', item?.documentId)
      }
      row.input = { refs, payload: p }
    } catch (error) { invalidProposal(error) }
  }
  const records = new Map<string, Map<string, Data>>()
  for (const [kind, keys] of ids) {
    const sql = sources[kind] ?? `SELECT id, revision FROM ${REF_TABLES[kind].table}`
    const found = await all(db, `SELECT * FROM (${sql}) WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify([...keys]))
    records.set(kind, new Map(found.map(r => [r.id, r])))
  }
  function lookup(kind: string, id: string) {
    const record = records.get(kind)?.get(id)
    requireThat(record, 'Missing source')
    return record
  }
  function citations(refs: Ref[]) {
    const cited = new Set<string>()
    for (const r of refs) {
      const source = lookup(r.kind, r.id)
      requireThat(REF_TABLES[r.kind].revision ? !!r.revision && r.revision === source.revision : r.revision === undefined, 'Invalid revision')
      cited.add(r.kind + ':' + r.id)
    }
    return (kind: string, id: string) => {
      requireThat(cited.has(kind + ':' + text(id, 'Source')), 'Missing citation')
      return lookup(kind, id)
    }
  }
  return { rows, lookup, citations }
}
