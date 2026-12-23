// An application starts when the source, its instruction and the target all
// exist. Its end is exclusive. Keep the original dates on the underlying rows.
import { requireThat, type Data } from './core'
import { assertOpen, guard, one, periodOpen, type Sql } from './db'

type Target = 'invoice' | 'bill'

export const cutover = `(SELECT c.cutover_date FROM pt_cutovers c
  JOIN pt_journal_entries j ON j.id=c.opening_entry_id
  WHERE c.status='accepted' AND j.status='posted' AND j.source_kind='opening'
    AND j.source_id=c.id AND j.entry_date=c.cutover_date)`

// A staged opening stays in the native sign-off totals. It cannot absorb a
// settlement until the accepted opening posts, even if the document is older.
function targetStart(kind: Target) {
  const day = kind === 'invoice' ? 't.issue_date' : 't.bill_date'
  return `CASE WHEN t.opening=1 THEN max(${day}, ${cutover}) ELSE ${day} END`
}

export function allocationPeriods(kind: Target) {
  const invoice = kind === 'invoice'
  const party = invoice ? 'customer_id' : 'vendor_id'
  const reversal = invoice ? 'coalesce(p.reversal_id, c.early_reversal_id)' : 'p.reversal_id'
  return `SELECT a.id, a.target_id, a.source_kind, a.source_id, a.amount_cents,
      a.allocation_date, a.created_at, c.journal_id AS credit_journal,
      max(a.allocation_date, ${targetStart(kind)}, coalesce(p.payment_date, c.${invoice ? 'issue_date' : 'credit_date'})) AS starts,
      min(coalesce(a.voided_on,'infinity'),coalesce(r.entry_date,'infinity')) AS ends,
      ${invoice ? 't.void_date' : 'v.entry_date'} AS target_void,
      (${invoice ? "t.kind='invoice' AND t.status='issued'" : "(t.status='posted' OR (t.status='void' AND v.id IS NOT NULL))"}
        AND t.${party}=coalesce(p.contact_id, c.${party})
        AND (${reversal} IS NULL OR r.status='posted')) AS supported
    FROM pt_allocations a
    LEFT JOIN ${invoice ? 'pt_invoices' : 'pt_bills'} t ON t.id=a.target_id
    ${invoice ? '' : 'LEFT JOIN pt_journal_entries j ON j.id=t.journal_id LEFT JOIN pt_journal_entries v ON v.id=j.reversed_by_id'}
    LEFT JOIN pt_payments p ON a.source_kind='payment' AND p.id=a.source_id AND p.direction='${invoice ? 'received' : 'paid'}'
    LEFT JOIN ${invoice ? 'pt_invoices' : 'pt_vendor_credits'} c ON a.source_kind='credit' AND c.id=a.source_id
      ${invoice ? "AND c.kind='credit' AND c.status='issued'" : ''}
    LEFT JOIN pt_journal_entries r ON r.id=${reversal}
    WHERE a.target_kind='${kind}'`
}

// Used for individual balances and the late-fee write fence. The two date
// comparisons also apply when the payment has since been reversed.
export const appliedAmount = (kind: Target) => `(SELECT coalesce(sum(amount_cents),0)
  FROM (${allocationPeriods(kind)} AND a.target_id=?)
  WHERE supported AND starts<=? AND ends>? AND (target_void IS NULL OR target_void>?))`

// A new standing application must fit every day from its effective date,
// including any later, temporary peak. Group same-day starts and ends before
// taking the running sum so a replacement on the reversal date fits exactly.
function peak(kind: Target) {
  return `WITH periods AS (${allocationPeriods(kind)} AND a.target_id=?),
    active AS (SELECT max(starts,?) AS day, ends, amount_cents FROM periods WHERE starts<ends AND ends>?),
    changes AS (SELECT day, amount_cents AS delta FROM active
      UNION ALL SELECT ends, -amount_cents FROM active WHERE ends<>'infinity'),
    daily AS (SELECT sum(sum(delta)) OVER (ORDER BY day) AS used FROM changes GROUP BY day)
    SELECT coalesce(max(used),0) AS used FROM daily`
}

const revalued = `EXISTS (SELECT 1 FROM pt_currency_documents d JOIN pt_currency_bill_revaluations x ON x.document_id=d.id
  WHERE d.kind='invoice' AND d.target_id=? AND x.as_of>=?)`

/** Check the effective date before planning and repeat the limit after every
 * allocation in the batch, covering duplicate targets and concurrent writes. */
export async function allocationRoom(db: D1Database, kind: Target, item: Data, day: string) {
  const invoice = kind === 'invoice'
  // A linked discount can be planned while its invoice is being issued in
  // this same batch. Require issued status in the commit guard below.
  const target = `FROM ${invoice ? 'pt_invoices' : 'pt_bills'} t WHERE t.id=?`
  const eligible = invoice ? "t.kind='invoice' AND t.status='issued' AND t.void_date IS NULL" : "t.status='posted'"
  const params = [item.id, day, day]
  const row = await one<{ start: string | null; used: number }>(db,
    `SELECT ${targetStart(kind)} AS start, (${peak(kind)}) AS used ${target}`, ...params, item.id)
  requireThat(row?.start, 'Apply only to a recorded item or an accepted opening', 409)
  const start = day < row.start ? row.start : day
  const guards: Sql[] = []
  if (start !== day) {
    await assertOpen(db, start)
    guards.push(periodOpen(start))
  }
  guards.push(guard(`EXISTS (SELECT 1 ${target} AND ${eligible} AND ${targetStart(kind)}=?
    AND t.total_cents >= (${peak(kind)}))`, item.id, row.start, ...params))
  // A posted month-end revaluation counted what was open that day. Triggers hold bills to it.
  if (invoice && await one(db, "SELECT 1 FROM pt_currency_documents WHERE kind='invoice' AND target_id=?", item.id)) {
    requireThat(!await one(db, `SELECT 1 WHERE ${revalued}`, item.id, start), 'A posted exchange revaluation depends on what was open on that date. Use a later date', 409)
    guards.push(guard(`NOT ${revalued}`, item.id, start))
  }
  return { available: item.total_cents - row.used, guards }
}

export function requireRoom(available: number, amount: number) {
  requireThat(amount <= available, 'This application overlaps another settlement. Check the allocation and reversal dates.', 409)
}
