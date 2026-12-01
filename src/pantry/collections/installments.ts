import { authority, who } from '../access'
import type { Command, Context } from '../context'
import { date, list, requireThat, text, uid } from '../core'
import { all, approval, assertOpen, audit, changed, guard, one, periodOpen, q, run } from '../db'
import { businessDay, sendingSettings } from '../delivery'

type Source = {
  invoiceId: string
  caseRevision: string
  invoiceRevision: string
  openCents: number
  settlements: string
  proposal: string | null
  eligible: number
  approvedBy: string | null
  approvedAt: string | null
}
type Proposal = Pick<Source, 'caseRevision' | 'invoiceRevision' | 'openCents' | 'settlements'> & {
  revision: string
  installments: { dueDate: string; amountCents: number }[]
}
const maxInstallments = 12
const approvalKind = 'collection-installments'

// Keep reversed and voided settlements in the snapshot so a change followed
// by a reversal still requires review, even when the open balance is restored.
function sources(today: string, id?: string) {
  return q(`SELECT i.id AS invoiceId, c.revision AS caseRevision, i.revision AS invoiceRevision,
    i.total_cents - COALESCE(s.applied, 0) AS openCents,
    COALESCE(s.snapshot, '[]') AS settlements, c.installment_proposal AS proposal,
    approval.actor_email AS approvedBy, approval.at AS approvedAt,
    (i.kind = 'invoice' AND i.status = 'issued' AND i.void_date IS NULL AND i.due_date < ? AND customer.erased_at IS NULL
      AND c.status NOT IN ('disputed','stopped','paid') AND (c.promise_date IS NULL OR c.promise_date < ?)
      AND NOT EXISTS (SELECT 1 FROM pt_stripe_payments WHERE invoice_id = i.id AND (status = 'processing' OR disputed_cents > 0))
      AND NOT EXISTS (SELECT 1 FROM pt_integration_requests WHERE target_id = i.id AND target_kind = 'invoice')) AS eligible
    FROM pt_collection_cases c JOIN pt_invoices i ON i.id = c.invoice_id
    JOIN pt_contacts customer ON customer.id = i.customer_id
    LEFT JOIN pt_approvals approval ON c.installment_proposal IS NOT NULL AND approval.rowid = (
      SELECT rowid FROM pt_approvals WHERE subject_kind = ? AND subject_id = i.id
        AND subject_revision = json_extract(c.installment_proposal, '$.revision') AND decision = 'approved'
      ORDER BY rowid DESC LIMIT 1
    )
    LEFT JOIN (
      SELECT a.target_id,
        SUM(CASE WHEN a.allocation_date <= '9999-12-31' AND (a.source_kind = 'credit' OR p.reversal_id IS NULL)
          AND (a.voided_on IS NULL OR a.voided_on > '9999-12-31') THEN a.amount_cents ELSE 0 END) AS applied,
        json_group_array(json_array(a.id, a.amount_cents, a.allocation_date, a.voided_on, p.reversal_id) ORDER BY a.id) AS snapshot
      FROM pt_allocations a LEFT JOIN pt_payments p ON a.source_kind = 'payment' AND p.id = a.source_id
      WHERE a.target_kind = 'invoice'${id ? ' AND a.target_id = ?' : ' AND a.target_id IN (SELECT invoice_id FROM pt_collection_cases)'}
      GROUP BY a.target_id
    ) s ON s.target_id = i.id${id ? ' WHERE i.id = ?' : ''}`, today, today, approvalKind, ...(id ? [id, id] : []))
}

const eligible = (s: Source) => Boolean(s.eligible) && s.openCents >= 2
const matches = (s: Source, p: Proposal) =>
  eligible(s) && p.invoiceRevision === s.invoiceRevision && p.caseRevision === s.caseRevision
  && p.openCents === s.openCents && p.settlements === s.settlements

export async function installmentViews(db: D1Database, today: string) {
  const query = sources(today)
  const rows = await all<Source>(db, query.sql, ...query.params)
  return new Map(rows.map(s => {
    const p: Proposal | null = s.proposal ? JSON.parse(s.proposal) : null
    return [s.invoiceId, {
      maxCount: eligible(s) ? Math.min(maxInstallments, s.openCents) : 0,
      proposal: p && {
        revision: p.revision, installments: p.installments, openCents: p.openCents,
        approvedBy: s.approvedBy ?? undefined, approvedAt: s.approvedAt ?? undefined,
        needsReview: !matches(s, p) || (!s.approvedAt && p.installments[0].dueDate < today),
      },
    }]
  }))
}

const reviewAgain = 'Invoice, draft or proposal changed; preview installments for a fresh review'

async function current(c: Context, id: unknown) {
  const today = businessDay((await sendingSettings(c.db)).time_zone)
  const query = sources(today, text(id, 'Invoice'))
  const s = await one<Source>(c.db, query.sql, ...query.params)
  requireThat(s, 'Prepare a collection draft first', 404)
  return { s, today }
}

async function reviewGuards(c: Context, s: Source, today: string, p: Proposal) {
  const dates = p.installments.map(installment => installment.dueDate)
  await Promise.all(dates.map(due => assertOpen(c.db, due)))
  const query = sources(today, s.invoiceId)
  return [
    authority(c.actor, 'owner'),
    ...dates.map(periodOpen),
    guard(`EXISTS (SELECT 1 FROM (${query.sql})
      WHERE eligible = 1 AND caseRevision = ? AND invoiceRevision = ? AND openCents = ? AND settlements = ?
        AND proposal IS ? AND approvedAt IS ?)`,
    ...query.params, p.caseRevision, p.invoiceRevision, p.openCents, p.settlements, s.proposal, s.approvedAt),
  ]
}

const preview: Command = {
  need: 'owner',
  async run(c, b) {
    const { s, today } = await current(c, b.id)
    requireThat(s.caseRevision === b.revision, reviewAgain, 409)
    requireThat(eligible(s), 'This invoice is unavailable for an installment proposal', 409)
    const dates = list<unknown>(b.dates, 'Installment dates', maxInstallments).map((value, i) => {
      const label = `Installment ${i + 1} due date`
      requireThat(typeof value === 'string' && Number.isFinite(Date.parse(value + 'T00:00:00Z')), `${label} must be a real date`)
      return date(value, label)
    })
    requireThat(dates.length >= 2 && dates.length <= s.openCents, 'Choose at least two installments of one cent or more')
    requireThat(dates[0] >= today && dates.every((due, i) => i === 0 || due > dates[i - 1]),
      'Choose due dates in increasing order, starting today or later')
    const each = Math.floor(s.openCents / dates.length), remainder = s.openCents % dates.length
    const p: Proposal = {
      revision: uid(), caseRevision: s.caseRevision, invoiceRevision: s.invoiceRevision,
      openCents: s.openCents, settlements: s.settlements,
      installments: dates.map((dueDate, i) => ({ dueDate, amountCents: each + Number(i < remainder) })),
    }
    await run(c.db, [
      ...await reviewGuards(c, s, today, p),
      q('UPDATE pt_collection_cases SET installment_proposal = ? WHERE invoice_id = ?', JSON.stringify(p), s.invoiceId),
      changed(),
    ])
    return { revision: p.revision }
  },
}

const approve: Command = {
  need: 'owner',
  async run(c, b) {
    const { s, today } = await current(c, b.id)
    const p: Proposal | null = s.proposal ? JSON.parse(s.proposal) : null
    requireThat(p && p.revision === b.revision && matches(s, p) && p.installments[0].dueDate >= today, reviewAgain, 409)
    requireThat(!s.approvedAt, 'This installment proposal is already approved', 409)
    const actor = who(c.actor)
    await run(c.db, [
      ...await reviewGuards(c, s, today, p),
      approval(actor, approvalKind, s.invoiceId, p.revision, 'approve', 'approved'),
      audit(actor, 'collections.installments.approve', approvalKind, s.invoiceId,
        { revision: p.revision, invoiceId: s.invoiceId, openCents: p.openCents, installments: p.installments }),
    ])
    const decision = await one<{ at: string }>(c.db, `SELECT at FROM pt_approvals
      WHERE subject_kind = ? AND subject_id = ? AND subject_revision = ? AND decision = 'approved'`,
    approvalKind, s.invoiceId, p.revision)
    return { revision: p.revision, approvedAt: decision!.at }
  },
}

export const installmentCommands = {
  'collections.installments.preview': preview,
  'collections.installments.approve': approve,
}
