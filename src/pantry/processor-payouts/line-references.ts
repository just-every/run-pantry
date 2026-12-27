// The clearing row indexes a single processor identity. Keep the complete set of
// references beside it in the payout audit, including references to future orders.
import type { Data } from '../core'
import { all, guard } from '../db'
import { refundIdentity, reviewRefund, stripeId } from './refund-identity'
import type { PayoutLine } from './shape'

export type LineReferences = { line: string; references: string[]; refundHints?: string[] }
const distinct = (refs: string[]) => [...new Set(refs.filter(Boolean))]

export async function savedReferences(db: D1Database, payoutId: string) {
  const saved = new Map<string, string[]>(), hints = new Map<string, string[]>(), complete = new Set<string>()
  const where = "action = 'payout.record' AND subject_kind = 'stripe-payout' AND subject_id = ?"
  const audits = await all(db, `SELECT detail FROM pt_audit WHERE ${where} ORDER BY rowid`, payoutId)
  for (const { detail } of audits) {
    const { refundReferences = [], lineReferences = [] } = JSON.parse(detail)
    for (const { line, references } of [...refundReferences, ...lineReferences])
      saved.set(line, distinct([...(saved.get(line) ?? []), ...references]))
    for (const { line, refundHints } of lineReferences) {
      complete.add(line)
      if (refundHints) hints.set(line, distinct([...(hints.get(line) ?? []), ...refundHints]))
    }
  }
  // A simultaneous retry can add a conflicting name without posting any money.
  const fence = guard(`(SELECT COUNT(*) FROM pt_audit WHERE ${where}) = ?`, payoutId, audits.length)
  return { saved, hints, complete, fence }
}
type History = Awaited<ReturnType<typeof savedReferences>>

/** Old waits sometimes have only a reason. A new, even empty, list is evidence
 *  that we saw all the original references. Never infer that for a legacy row. */
export function previousLine(row: Data, history: History) {
  const named = /(?:recorded refund|\(re_…\)) for (.+?)\. Check the processor/.exec(row.reason ?? '')?.slice(1)
  const saved = history.saved.get(row.id) ?? named ?? []
  const indexed = row.type === 'sale' && stripeId(row.source_id ?? '')?.local === row.payment_intent
  const refs = distinct([row.source_id, indexed ? null : row.payment_intent, ...saved])
  const review = row.type === 'refund' && !history.complete.has(row.id) && (row.reason === reviewRefund
    || row.account_id === 'payouts:stripe' && !stripeId(row.source_id ?? '') && !stripeId(row.payment_intent ?? ''))
  return { refs, review }
}

export function retryLine(line: PayoutLine, row: Data | undefined, history: History): PayoutLine & { review?: boolean; weaker?: boolean } {
  if (line.type !== 'sale' && line.type !== 'refund') return line
  const { refs, review } = row ? previousLine(row, history) : { refs: history.saved.get(line.id) ?? [], review: false }
  if (row?.entry_id && !row.reversed_by_id) return { ...line, refs }
  const prior = refundIdentity(refs), next = refundIdentity(line.refs)
  // A weaker refund retry can contribute new evidence, but cannot authorize
  // posting without the original processor identifiers.
  const weaker = line.type === 'refund' && (prior.refund && !next.refund || prior.intent && !next.intent || prior.account && !next.account)
  const hints = distinct([...(history.hints.get(line.id) ?? []), ...(line.refundHints ?? [])])
  const source = prior.refund || next.refund
  return { ...line, refs: distinct([...refs, ...line.refs, ...(source ? hints : [])]),
    refundHints: source || !hints.length ? undefined : hints, review, weaker: !!weaker }
}
