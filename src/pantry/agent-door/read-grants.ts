import { ToolRefusal } from '../../modules/agent-door/index.ts'

// The grant behind each record link and what it is for. agent-surface.json
// publishes the same grants as resourceGrants.
export const reads = {
  journal: { scope: 'journals:read', for: 'journal entries, and the posting IDs a bank match needs' },
  statement: { scope: 'statements:read', for: 'imported statements, their balances and what still blocks reconciliation' },
  invoice: { scope: 'invoices:read', for: 'issued invoices and credits, and what each still has open' },
  payment: { scope: 'payments:read', for: 'receipts and payments, and the invoice each one paid' },
  refund: { scope: 'refunds:read', for: 'customer refunds and whether the money moved' },
  fee: { scope: 'fees:read', for: 'fees taken from a matched deposit' },
  'bank-line': { scope: 'bank-lines:read', for: 'statement lines and the line IDs a bank match needs' },
  reconciliation: { scope: 'reconciliations:read', for: 'completed reconciliations and the IDs an undo needs' },
  period: { scope: 'periods:read', for: 'whether a month is open or locked' },
  bill: { scope: 'bills:read', for: 'supplier bills, their lines, what is still open and the payments applied' },
}
export type Kind = keyof typeof reads
export type Grant = { scope: string; for: string }

/** Names what the grant lacks. It never depends on the records, so it cannot tell whether any were left out. */
export function missingGrants(granted: readonly string[], needed: (Kind | Grant)[]): { missingGrants?: Grant[] } {
  const missing = needed.map(need => typeof need === 'string' ? reads[need] : need).filter(({ scope }) => !granted.includes(scope))
  return missing.length ? { missingGrants: missing } : {}
}

export const askFor = (missing: Grant[]) => `This agent lacks a grant this needs. Ask the owner for ${missing.map(g => `${g.scope} (${g.for})`).join('; ')}.`

/** For an agent whose access is older than the draft tools, or that was given only the others. */
export const ASK_TO_DRAFT = 'To leave one invoice for the owner to read before it goes out, this agent needs the grant invoices:draft, which also lets it correct the draft and take it back. Ask the owner to add it to this agent’s access on their Business. Do not make a schedule for work billed once.'

const mentioned = /pantry:\/\/([a-z-]+)\//g
const idRefusals = ['record_unavailable', 'invalid_record', 'books_conflict']

/** Adds to a refusal the read grants its next step needs: those behind the IDs the call takes and any record it names. */
export async function namingGrants<T>(granted: readonly string[], needed: (Kind | Grant)[], work: () => Promise<T>) {
  try { return await work() } catch (error) {
    if (!(error instanceof ToolRefusal) || typeof error.details.next !== 'string') throw error
    const named = [...error.details.next.matchAll(mentioned)].map(([, kind]) => kind).filter((kind): kind is Kind => Object.hasOwn(reads, kind))
    const missing = missingGrants(granted, [...new Set([...idRefusals.includes(error.code) ? needed : [], ...named])])
    if (!missing.missingGrants) throw error
    throw new ToolRefusal(error.code, error.message, { ...error.details, ...missing,
      next: `${error.details.next} ${askFor(missing.missingGrants)}` })
  }
}

export const recordLinks = Object.entries(reads).map(([kind, { scope }]) => `pantry://${kind}/{id} needs ${scope}`).join(', ')
