// Only facts with a reproducible negative finding are routine. A comparison
// needs actual postings and retained sources. A waiver is never a source.
import { addDays, sha256, type Data } from './core'
import { all } from './db'
import { flagsBlockRoutine } from './continuous/run'
import { recurringJournalsView } from './recurring-journals'
import { reconciliationFingerprint, reconciliationState } from './reconcile'
import { closeDocuments } from './receipts/attachments'

export async function closeEvidence(db: D1Database, state: Data) {
  // The saved proposal includes only the digest, findings and references.
  return (await evidenceSources(db, state))?.routine ?? null
}

async function evidenceSources(db: D1Database, state: Data) {
  const { start, end, requests, questions } = state
  // The packet itself enters the queue. Keep the evidence digest stable as
  // proposals are decided. The live month checklist gates use of the finding.
  const checks = state.checks.filter((c: Data) => c.key !== 'proposals' && c.key !== 'routine-evidence')
  if (state.status !== 'open' || checks.some((c: Data) => !c.ok) || requests.length) return null
  const from = addDays(start, -1).slice(0, 7) + '-01'
  const lines = await all(db, `SELECT j.id, j.revision, j.entry_date, j.source_kind, j.adjusting,
    j.reverses_id, j.reversed_by_id, a.revision AS account_revision, a.suspense, a.active, a.subtype,
    l.id AS line_id, l.account_id, l.debit_cents, l.credit_cents, l.contact_id,
    l.class_name, l.location_name, l.project_name
    FROM pt_journal_entries j JOIN pt_journal_lines l ON l.entry_id = j.id
    JOIN pt_accounts a ON a.id = l.account_id
    WHERE j.status = 'posted' AND j.entry_date BETWEEN ? AND ? ORDER BY j.entry_date, j.id, l.line_no`, from, end)
  const current = lines.filter(l => l.entry_date >= start), prior = lines.filter(l => l.entry_date < start)
  if (!current.length || lines.some(l => l.suspense || !l.active || l.adjusting || l.reverses_id || l.reversed_by_id)) return null
  const documents = await closeDocuments(db, from, end)
  const documented = new Set(documents.map(d => d.entry_id))
  const statements = await all(db, `SELECT s.id, s.end_date, r.id AS proof FROM pt_statements s
    LEFT JOIN pt_reconciliations r ON r.statement_id = s.id WHERE s.end_date <= ? ORDER BY s.id`, end)
  if (statements.some(s => !s.proof) || await flagsBlockRoutine(db, end)) return null
  // A completed statement can support a deposit. Recheck live blockers and
  // matches, including later bank changes. Spending still needs a document.
  const deposits = new Set<string>()
  for (const statement of statements.filter(s => s.end_date >= from)) {
    const r = await reconciliationState(db, statement.id)
    if (!r.completed || r.blockers.length || r.outstanding.length) return null
    statement.fingerprint = await reconciliationFingerprint(r)
    const matched = new Set(r.lines.map((l: Data) => l.match_id))
    for (const p of r.postings) {
      if (p.amount > 0 && p.match_id && matched.has(p.match_id)) deposits.add(p.id)
    }
  }
  const cleared = new Set(lines.filter(l => deposits.has(l.line_id)).map(l => l.id))
  if (lines.some(l => !documented.has(l.id) && (!cleared.has(l.id) || (l.subtype === 'bank' && l.credit_cents)))) return null

  const schedules = await all(db, 'SELECT id, revision FROM pt_recognition_schedules ORDER BY id')
  const recurring = await recurringJournalsView(db, end)
  if (recurring.exceptions.length) return null

  // Compare whole postings, including dimensions and both sides. Offsetting
  // changes can leave net income and even per-account totals unchanged.
  function postings(rows: Data[]) {
    const groups = new Map<string, unknown[]>()
    for (const l of rows) {
      if (!groups.has(l.id)) groups.set(l.id, [l.source_kind])
      groups.get(l.id)!.push([l.account_id, l.debit_cents, l.credit_cents, l.contact_id, l.class_name, l.location_name, l.project_name])
    }
    return JSON.stringify([...groups.values()].map(group => JSON.stringify(group)).sort())
  }
  const same = postings(current) === postings(prior)
  const findings = [
    ...(same ? [
      { kind: 'materiality', fact: 'No change in posted amounts by account from the previous month.' },
      { kind: 'reclassification', fact: 'The same posting splits, account coding and dimensions recur without adjustments or reversals.' },
    ] : []),
    ...(!schedules.length ? [{ kind: 'estimates', fact: 'No recognition schedules or schedule exceptions to review.' }] : []),
    { kind: 'reopening', fact: 'The month is open with no reopening requests or decisions.' },
  ]
  const digest = await sha256(JSON.stringify([state.id, state.period, checks, lines, documents, statements, schedules,
    recurring.templates.map(t => [t.id, t.revision]), questions, requests, state.approvals]))
  const routine = { digest, findings, entries: [...new Set(current.map(l => l.id))], priorEntries: [...new Set(prior.map(l => l.id))] }
  return { routine, lines, documented }
}

// Only the original revision of a task created by native packet approval
// qualifies. Editing or reopening one elects human review even with the same title.
export async function reviewEvidence(db: D1Database, state: Data) {
  if (!state.tasks.some((t: Data) => t.judgment_kind)) return
  const events = await all(db, `SELECT t.id, t.revision, a.action, json_extract(a.detail, '$.digest') AS digest,
    EXISTS (SELECT 1 FROM pt_proposals p JOIN pt_approvals r
      ON r.subject_kind = 'proposal' AND r.subject_id = p.id AND r.action = 'close-packet' AND r.decision = 'approved'
      WHERE p.id = t.proposal_id AND p.kind = 'close-packet' AND p.status = 'approved'
        AND a.actor_kind = 'person' AND r.actor_email = a.actor_email
        AND json_extract(a.detail, '$.proposal') = p.id AND json_extract(a.detail, '$.period') = t.period
        AND json_extract(a.detail, '$.packetRevision') = r.subject_revision) AS delegated
    FROM pt_close_tasks t JOIN pt_audit a ON a.subject_kind = 'close-task' AND a.subject_id = t.id
      AND a.subject_revision = t.revision AND a.action IN ('close.routine-available', 'close.routine-recorded')
    WHERE t.period = ?`, state.id)
  if (!events.length) return
  // A pending blocker suspends new findings. Still verify recorded evidence
  // independently so that disposing of a proposal cannot hide stale sources.
  const ready = state.checks.every((c: Data) => c.ok)
  if (!ready && !events.some(e => e.action === 'close.routine-recorded')) return
  const sources = await evidenceSources(db, state)
  const live = sources?.routine
  const stale = []
  for (const event of events) {
    const task = state.tasks.find((t: Data) => t.id === event.id && t.revision === event.revision)
    if (!task) continue
    if (event.action === 'close.routine-recorded') task.routineRecorded = true
    if (state.status === 'locked') continue
    const finding = live?.findings.find(f => f.kind === task.judgment_kind)
    if (!finding || !live || event.digest !== live.digest) {
      if (task.routineRecorded) {
        task.evidenceChanged = true
        stale.push({ id: task.id, label: task.title })
      }
    } else if (task.status === 'open' && ready) {
      const evidence = await sha256(JSON.stringify([live.digest, task.proposal_id, task.id, task.revision, finding]))
      task.routine = { digest: live.digest, evidence, fact: finding.fact, entries: live.entries, priorEntries: live.priorEntries }
      if (event.action === 'close.routine-available' && event.delegated) task.packetEligible = true
    }
  }
  if (stale.length) state.checks.push({ key: 'routine-evidence', title: 'Recheck changed close evidence', ok: false,
    detail: 'The evidence changed. Reopen the marked tasks for owner or accountant review.', items: stale })
  return sources
}

// The two comparisons need both sets of postings. A check of schedules
// or reopening history needs just one current citation and no prior month.
export function packetCitations(task: Data) {
  const { entries, priorEntries } = task.routine
  return task.judgment_kind === 'materiality' || task.judgment_kind === 'reclassification'
    ? { entries, priorEntries } : { entries: entries.slice(0, 1), priorEntries: [] }
}
