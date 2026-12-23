import type { Data } from '../core'
import type { Split } from '../opening-splits/store'

export type Destination = 'qbo' | 'xero'
export type ExportOptions = { destination: Destination; year?: number; asOf?: string }
export type Blocker = { source: string; reason: string }
/** A reference is resolved from an actual create and read response, never a Pantry ID. */
export type Reference = { $ref: string }
export const ref = (key: string): Reference => ({ $ref: key })
export type Operation = {
  key: string; method: 'POST'; path: string; payload: Data
  responseId: string; journalIds: string[]; source: string
  /** From before the cutover. Books that go back to the company they came from have it already. */
  opening?: true
}
/** A blocker stops the import. A note names something a person completes, and stops nothing. */
export type Plan = { operations: Operation[]; blockers: Blocker[]; notes: Blocker[]; mappings: { key: string; reason: string }[] }
export type Snapshot = {
  destination: Destination; entity: Data; year: number; start: string; end: string; periods: Data[]
  accounts: Data[]; contacts: Data[]; items: Data[]; entries: Data[]; lines: Data[]
  invoices: Data[]; invoiceLines: Data[]; bills: Data[]; billLines: Data[]
  salesReceipts: Data[]; salesReceiptLines: Data[]; salesDeposits: Data[]; salesDepositReceipts: Data[]
  payments: Data[]; vendorCredits: Data[]; allocations: Data[]; banks: Data[]
  documents: Data[]; entryDocuments: Record<string, Data[]>; receivables: Data; payables: Data
  opening: Data; closing: Data
  taxCodes: Data[]; cutovers: Data[]; splits: Map<string, Split>
}

export function operation(plan: Plan, resource: string, id: string, path: string, payload: Data, responseId: string, journalIds: string[] = [], opening = false) {
  const key = `${resource}:${id}`
  plan.operations.push({ key, method: 'POST', path, payload, responseId, journalIds, source: key, ...(opening ? { opening: true as const } : {}) })
  return key
}
export const emptyPlan = (): Plan => ({ operations: [], blockers: [], notes: [], mappings: [] })
export function block(plan: Plan, source: string, reason: string) { plan.blockers.push({ source, reason }) }
export function mapping(plan: Plan, key: string, reason: string) {
  if (!plan.mappings.some(m => m.key === key)) plan.mappings.push({ key, reason })
  return ref(key)
}
