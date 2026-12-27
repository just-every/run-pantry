import type { PayoutLine } from './shape'

/** A local Stripe ID is useful for lookup, but two accounts can carry the same ID. */
export function stripeId(ref: string) {
  const full = ref.trim(), match = /^(?:stripe:([^:]+):)?((?:re|pi)_[\w-]+)$/.exec(full)
  return match && { full, account: match[1] || undefined, local: match[2] }
}

// Expand only for lookup. Matching keeps the account supplied on each line.
export const refundRefs = (refs: string[]) => [...new Set(refs.flatMap(ref => {
  const id = stripeId(ref)
  return id ? [id.full, id.local] : [ref]
}))]

/** Older imports kept padding around the payment. Find candidates, then check the whole field with shopRecord. */
export function shopReference(memo: string, ref: string) {
  const marker = "' · payment '"
  const tail = `substr(${memo}, instr(${memo}, ${marker}) + length(${marker}))`
  const field = `trim(substr(${tail}, 1, instr(${tail} || ' · ', ' · ') - 1), char(9,10,11,12,13,32,160))`
  return `((${ref} GLOB 're_?*' OR ${ref} GLOB 'pi_?*') AND instr(${memo}, ${ref}) > 0 AND instr(${memo}, ${marker}) > 0
    AND (${field} = ${ref} OR substr(${field}, -length(${ref}) - 1) = ':' || ${ref}))`
}

export function refundIdentity(refs: string[]) {
  const ids = refs.flatMap(ref => stripeId(ref) ?? [])
  const refunds = ids.filter(id => id.local.startsWith('re_')), intents = ids.filter(id => id.local.startsWith('pi_'))
  // Strengthen the original ID only with a scope for that same ID. A new
  // conflicting local ID belongs in the evidence, never in its place.
  const refund = refunds.find(id => id.account && id.local === refunds[0].local) ?? refunds.at(0)
  const intent = intents.find(id => id.account && id.local === intents[0].local) ?? intents.at(0)
  const account = refund?.account ?? intent?.account
  const conflict = ids.some(id => id.account && id.account !== account)
    || refunds.some(id => id.local !== refund?.local) || intents.some(id => id.local !== intent?.local)
  return { refund, intent, account, conflict }
}

/** A record that names this seller is proof. Records that name no seller count only when none does. */
export function ofSeller<T>(records: T[], sellerOf: (record: T) => string | undefined, account?: string): T[] {
  if (!account) return records
  const own = records.filter(r => sellerOf(r) === account)
  return own.length ? own : records.filter(r => !sellerOf(r))
}

/** sales-import writes the whole shop ID before the first separator, then the payment, then the reason. */
export function shopRecord(memo: string, kind: 'sale' | 'refund') {
  const [head, field] = memo.split(' · ', 2)
  const marker = ' ' + kind + ' ', at = head.indexOf(marker)
  if (at < 1) return
  const reference = field?.startsWith('payment ') ? field.slice(8).trim() : ''
  return { seller: head.slice(0, at), id: head.slice(at + marker.length), reference, payment: stripeId(reference) }
}

export const reviewRefund = 'Conflicting refund references. Check the seller, refund ID and original payment with the bookkeeper.'
export const reviewSale = 'Conflicting charge references. Check the seller, original payment and invoice with the bookkeeper.'

/** The refund each line of a payout stands for, including lines beyond the current batch. */
export function refundClaims(lines: PayoutLine[]) {
  return lines.flatMap(line => line.type === 'refund' ? claimOf(line.id, line.refs) : [])
}
export type Claim = { id: string; local: string; account?: string }
export function claimOf(id: string, refs: string[]): Claim[] {
  const { account, conflict } = refundIdentity(refs)
  return refs.flatMap(ref => {
    const value = stripeId(ref)
    return value?.local.startsWith('re_') ? [{ id, local: value.local, account: conflict ? value.account : account }] : []
  })
}
