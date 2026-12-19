import type { Person, ResourceContext, ResourceDefinition } from '../../modules/agent-door/index.ts'
import { bankLineRecords } from '../bank-lines'
import { periodState } from '../close'
import { Fault, period, type Data } from '../core'
import { all, one } from '../db'
import { invoice } from '../invoices'
import { paymentsView } from '../payables'
import { reconciliationForBankLine, reconciliationRecord } from '../reconcile'

const scopes = {
  invoice: 'invoices:read',
  payment: 'payments:read',
  refund: 'refunds:read',
  fee: 'fees:read',
  'bank-line': 'bank-lines:read',
  reconciliation: 'reconciliations:read',
  period: 'periods:read',
}
type Kind = keyof typeof scopes
type Link = { rel: Kind; uri: string }
type Evidence = { record: Data; links: Link[] }

export function isInstallationOwner(person: Person | null): person is Person {
  return person?.active === true && person.role === 'owner'
}

const prefix = (kind: Kind) => `pantry://${kind}/`
const link = (rel: Kind, id: string): Link => ({ rel, uri: prefix(rel) + encodeURIComponent(id) })

// A manual match need not name a payment. Follow its active posting on the same bank account.
const matchedPostings = `
  FROM pt_journal_lines j
  JOIN pt_bank_accounts b ON b.account_id = j.account_id
  JOIN pt_match_postings mp ON mp.journal_line_id = j.id AND mp.active = 1
  JOIN pt_matches m ON m.id = mp.match_id AND m.bank_account_id = b.id AND m.status = 'approved'
  JOIN pt_match_bank_lines mb ON mb.match_id = m.id AND mb.active = 1
  JOIN pt_bank_lines l ON l.id = mb.bank_line_id AND l.bank_account_id = b.id`

async function bankLinks(ctx: ResourceContext, record: Data) {
  if (!ctx.scopes.includes(scopes['bank-line']) || record.reversal_id) return []
  // An applied advance reached the bank on the original deposit's journal.
  const deposit = record.customer_deposit_id && await one(ctx.db,
    'SELECT journal_id FROM pt_customer_deposits WHERE id = ?', record.customer_deposit_id)
  const lines = await all(ctx.db, `SELECT DISTINCT l.id, l.posted_date ${matchedPostings}
    WHERE j.entry_id = ? AND b.id = ? ORDER BY l.posted_date, l.id`, deposit?.journal_id ?? record.journal_id, record.bank_account_id)
  return lines.map(line => link('bank-line', line.id))
}

// Discovery and direct reads must agree on which credits have actually been refunded.
function creditRefunds(db: D1Database, key: 'invoice_id' | 'id', id: string) {
  return all(db, `SELECT r.id, r.refund_date, r.amount_cents, r.status, r.journal_id, r.bank_account_id,
      c.id AS credit_id, c.number AS credit_number
    FROM pt_customer_refunds r
    JOIN pt_invoices c ON c.id = r.source_id AND c.kind = 'credit' AND c.credit_for = r.invoice_id
    JOIN pt_journal_entries e ON e.id = r.journal_id AND e.status = 'posted' AND e.reversed_by_id IS NULL
    WHERE r.${key} = ? AND r.source_kind = 'credit' AND r.status = 'succeeded'
      AND c.status = 'issued' AND c.early_reversal_id IS NULL
    ORDER BY r.refund_date, r.id`, id)
}

// Only expense deductions created by the approved deposit match are fee evidence.
// Group split bank postings per entry and line so a shared fee is counted once.
function depositFees(db: D1Database, key: 'line' | 'entry', id: string) {
  return all(db, `SELECT e.id, e.number, e.entry_date, expense.account_id, l.id AS bank_line_id,
      SUM(j.credit_cents - j.debit_cents) AS amount_cents
    ${matchedPostings}
    JOIN pt_match_created_entries x ON x.match_id = m.id AND x.entry_id = j.entry_id AND x.payment_id IS NULL
    JOIN pt_journal_entries e ON e.id = x.entry_id AND e.source_kind = 'bank' AND e.status = 'posted' AND e.reversed_by_id IS NULL
    JOIN pt_journal_lines expense ON expense.entry_id = e.id AND expense.debit_cents > 0
    JOIN pt_accounts a ON a.id = expense.account_id AND a.type = 'expense'
    WHERE ${key === 'line' ? 'l.id' : 'e.id'} = ? AND l.amount_cents > 0
    GROUP BY e.id, l.id HAVING SUM(j.credit_cents - j.debit_cents) > 0
    ORDER BY e.entry_date, e.id, l.posted_date, l.id`, id)
}

function evidenceResource(
  kind: Kind, name: string, description: string, fields: string[],
  readRecord: (id: string, ctx: ResourceContext) => Promise<Evidence | null>,
): ResourceDefinition {
  return {
    uriTemplate: prefix(kind) + '{id}', name, description, mimeType: 'application/json', scope: scopes[kind],
    classes: ['sensitive'],
    classify: () => [{ class: 'sensitive', facts: { measure: 1, kind } }],
    async read(uri, ctx) {
      // The authenticated sponsor must still hold the native owner role.
      if (!isInstallationOwner(ctx.person)) return null
      try {
        const id = decodeURIComponent(uri.slice(prefix(kind).length))
        if (uri !== link(kind, id).uri) return null
        const evidence = await readRecord(id, ctx)
        if (!evidence) return null
        const record = Object.fromEntries(fields.map(field => [field, evidence.record[field]]))
        return { json: { record, links: evidence.links }, untrusted: true }
      } catch (error) {
        if (error instanceof URIError || error instanceof Fault && [400, 404].includes(error.status)) return null
        throw error
      }
    },
  }
}

export const invoiceEvidenceResources = [
  evidenceResource('invoice', 'Invoice', 'Find an invoice by ID or number and follow applied payments and refunded credits.',
    ['id', 'number', 'issue_date', 'due_date', 'status', 'total_cents', 'open_cents', 'revision'],
    async (key, { db, scopes: granted }) => {
      const found = await one<{ id: string }>(db, `
        SELECT id FROM pt_invoices WHERE kind = 'invoice' AND (id = ? OR number = ?)
        ORDER BY id <> ? LIMIT 1`, key, key, key)
      if (!found) return null
      const record = await invoice(db, found.id)
      const payments = granted.includes(scopes.payment) ? await all(db, `
        SELECT p.id, SUM(a.amount_cents) AS applied_cents
        FROM pt_allocations a JOIN pt_payments p ON p.id = a.source_id
        WHERE a.target_kind = 'invoice' AND a.target_id = ? AND a.source_kind = 'payment'
          AND a.voided_by IS NULL AND p.reversal_id IS NULL
        GROUP BY p.id ORDER BY p.payment_date, p.id`, record.id) : []
      const refunds = granted.includes(scopes.refund) ? await creditRefunds(db, 'invoice_id', record.id) : []
      return { record, links: [
        ...payments.map(p => ({ ...link('payment', p.id), applied_cents: p.applied_cents })),
        ...refunds.map(r => ({ ...link('refund', r.id), credit_id: r.credit_id, credit_number: r.credit_number })),
      ] }
    }),
  evidenceResource('payment', 'Payment', 'Read a payment and follow the bank lines matched to the payment or its source advance.',
    ['id', 'payment_date', 'direction', 'amount_cents', 'unallocated_cents', 'bank_account_id', 'bank_name', 'journal_id', 'reversal_id'],
    async (id, ctx) => {
      const [record] = await paymentsView(ctx.db, id)
      if (!record) return null
      return { record, links: await bankLinks(ctx, record) }
    }),
  evidenceResource('refund', 'Credit refund', 'Read a successful credit refund and follow its own matched bank lines.',
    ['id', 'refund_date', 'amount_cents', 'status', 'journal_id'],
    async (id, ctx) => {
      const [record] = await creditRefunds(ctx.db, 'id', id)
      if (!record) return null
      return { record, links: await bankLinks(ctx, record) }
    }),
  evidenceResource('fee', 'Deposit fee', 'Read a fee deducted in a deposit match and follow the matched deposit.',
    ['id', 'number', 'entry_date', 'account_id', 'amount_cents'],
    async (id, { db, scopes: granted }) => {
      const fees = await depositFees(db, 'entry', id)
      if (!fees.length) return null
      const links = granted.includes(scopes['bank-line']) ? fees.map(f => link('bank-line', f.bank_line_id)) : []
      return { record: fees[0], links }
    }),
  evidenceResource('bank-line', 'Bank line', 'Read a bank transaction and follow its deposit fees and completed reconciliation.',
    ['id', 'bank_account_id', 'bank_name', 'posted_date', 'amount_cents', 'source', 'statement_id', 'match_id', 'removed_at'],
    async (id, { db, scopes: granted }) => {
      const [record] = await bankLineRecords(db, id)
      if (!record) return null
      const reconciliation = record.match_id && granted.includes(scopes.reconciliation)
        ? await reconciliationForBankLine(db, record.bank_account_id, record.posted_date, record.id, record.match_id) : null
      const fees = record.match_id && granted.includes(scopes.fee) ? await depositFees(db, 'line', id) : []
      const links = fees.map(f => link('fee', f.id))
      if (reconciliation) links.push(link('reconciliation', reconciliation.id))
      return { record, links }
    }),
  evidenceResource('reconciliation', 'Reconciliation', 'Read the completed statement proof totals and follow its closing month.',
    ['id', 'statement_id', 'bank_account_id', 'end_date', 'opening_cents', 'closing_cents', 'book_cents', 'outstanding_cents', 'completed_at'],
    async (id, { db, scopes: granted }) => {
      const record = await reconciliationRecord(db, id)
      if (!record) return null
      const links = granted.includes(scopes.period) ? [link('period', period(record.end_date))] : []
      return { record, links }
    }),
  evidenceResource('period', 'Period lock', 'Read the open or locked state of a bookkeeping month (YYYY-MM).',
    ['id', 'start_date', 'end_date', 'status', 'locked_at', 'revision'],
    async (id, { db }) => {
      const state = await periodState(db, id)
      const record = {
        id, start_date: state.start, end_date: state.end, status: state.status,
        locked_at: state.period?.locked_at ?? null, revision: state.period?.revision ?? null,
      }
      return { record, links: [] }
    }),
]
