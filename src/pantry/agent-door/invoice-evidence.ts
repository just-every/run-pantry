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
  evidenceResource('invoice', 'Invoice', 'Find an invoice by its Pantry record ID or invoice number and follow its applied payments.',
    ['id', 'number', 'customer_name', 'issue_date', 'due_date', 'status', 'total_cents', 'open_cents', 'revision'],
    async (key, { db, scopes: granted }) => {
      const found = await one<{ id: string }>(db, `
        SELECT id FROM pt_invoices WHERE kind = 'invoice' AND (id = ? OR number = ?)
        ORDER BY id <> ? LIMIT 1`, key, key, key)
      if (!found) return null
      const record = await invoice(db, found.id)
      const payments = granted.includes(scopes.payment) ? await all<{ id: string }>(db, `
        SELECT DISTINCT p.id, p.payment_date
        FROM pt_allocations a JOIN pt_payments p ON p.id = a.source_id
        WHERE a.target_kind = 'invoice' AND a.target_id = ? AND a.source_kind = 'payment'
          AND a.voided_by IS NULL AND p.reversal_id IS NULL
        ORDER BY p.payment_date, p.id`, record.id) : []
      return { record, links: payments.map(payment => link('payment', payment.id)) }
    }),
  evidenceResource('payment', 'Payment', 'Read a payment and follow the bank lines matched to the payment or its source advance.',
    ['id', 'contact_name', 'payment_date', 'direction', 'amount_cents', 'unallocated_cents', 'bank_account_id', 'bank_name', 'journal_id', 'reversal_id'],
    async (id, { db, scopes: granted }) => {
      const [record] = await paymentsView(db, id)
      if (!record) return null
      // Manual matches can omit payment_id. Follow the active bank posting,
      // which is on the original receipt for an advance applied to an invoice.
      const lines = !record.reversal_id && granted.includes(scopes['bank-line']) ? await all<{ id: string }>(db, `
        SELECT DISTINCT l.id, l.posted_date
        FROM pt_payments p
        LEFT JOIN pt_customer_deposits d ON d.id = p.customer_deposit_id
        JOIN pt_journal_lines j ON j.entry_id = COALESCE(d.journal_id, p.journal_id)
        JOIN pt_bank_accounts b ON b.account_id = j.account_id AND b.id = p.bank_account_id
        JOIN pt_match_postings mp ON mp.journal_line_id = j.id AND mp.active = 1
        JOIN pt_matches m ON m.id = mp.match_id AND m.bank_account_id = b.id AND m.status = 'approved'
        JOIN pt_match_bank_lines mb ON mb.match_id = m.id AND mb.active = 1
        JOIN pt_bank_lines l ON l.id = mb.bank_line_id AND l.bank_account_id = b.id
        WHERE p.id = ? AND p.reversal_id IS NULL ORDER BY l.posted_date, l.id`, record.id) : []
      return { record, links: lines.map(line => link('bank-line', line.id)) }
    }),
  evidenceResource('bank-line', 'Bank line', 'Read a bank transaction and follow its completed reconciliation.',
    ['id', 'bank_account_id', 'bank_name', 'posted_date', 'amount_cents', 'description', 'source', 'statement_id', 'match_id', 'removed_at'],
    async (id, { db, scopes: granted }) => {
      const [record] = await bankLineRecords(db, id)
      if (!record) return null
      const reconciliation = record.match_id && granted.includes(scopes.reconciliation)
        ? await reconciliationForBankLine(db, record.bank_account_id, record.posted_date, record.id, record.match_id) : null
      return { record, links: reconciliation ? [link('reconciliation', reconciliation.id)] : [] }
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
