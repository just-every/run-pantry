import { requireThat, text, type Data } from './core'

export type Ref = { kind: string; id: string; revision?: string }
export const REF_TABLES: Record<string, { table: string; revision: boolean }> = {
  'bank-line': { table: 'pt_bank_lines', revision: false },
  'journal-line': { table: 'pt_journal_lines', revision: false },
  journal: { table: 'pt_journal_entries', revision: true },
  document: { table: 'pt_documents', revision: false },
  account: { table: 'pt_accounts', revision: true },
  bill: { table: 'pt_bills', revision: true },
  invoice: { table: 'pt_invoices', revision: true },
  statement: { table: 'pt_statements', revision: false },
  payment: { table: 'pt_payments', revision: false },
  'recognition-schedule': { table: 'pt_recognition_schedules', revision: true },
  'recurring-journal': { table: 'pt_recurring_journals', revision: true },
}

export function packetExceptions(payload: Data) {
  requireThat(Array.isArray(payload.exceptions) && payload.exceptions.length <= 100 && payload.exceptions.every((e: unknown) => typeof e === 'string' && e.length > 0 && e.length <= 500), 'List the exceptions as short sentences')
}

export function varianceRefs(payload: Data) {
  text(payload.period, 'Period')
  text(payload.body, 'Explanation', 5000)
  requireThat(Array.isArray(payload.citations) && payload.citations.length > 0, 'Cite the journal entries behind the explanation')
  return payload.citations.map((id: unknown) => ({ kind: 'journal', id: text(id, 'Cited entry') }))
}
