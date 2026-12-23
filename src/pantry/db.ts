// D1 access: every write is one atomic batch. Conditions that must still hold
// when the batch commits (current authority, unchanged revisions, open periods)
// go in as guard rows; one false guard rolls the whole batch back.
import { auditDimensionStatements } from './dimensions/audit'
import { Fault, longDay, monthName, uid, now, type Data } from './core'

type AuditEvent = { id: string; at: string; actor: AuditActor; action: string; subjectKind: string; subjectId: string; detail: Data }
type DelegatedBatch = (guard: Sql, dependents: D1PreparedStatement[]) => Promise<D1Result[]>
export type Sql = { sql: string; params: unknown[]; delegatedBatch?: DelegatedBatch; auditEvent?: AuditEvent; auditBefore?: Sql; auditVersion?: Sql; auditAfter?: Sql[] }
export const q = (sql: string, ...params: unknown[]): Sql => ({ sql, params })

/** json_object over any number of key/value pairs. D1 refuses a SQL function with more than 32 arguments
 *  (16 pairs); the pairs past the first 15 go in through json_set, which keeps a NULL value as JSON null. */
export function wideJsonObject(pairs: readonly (readonly [key: string, expression: string])[]): string {
  const object = (list: typeof pairs) => `json_object(${list.map(([key, expression]) => `'${key}', ${expression}`).join(', ')})`
  let sql = object(pairs.slice(0, 15))
  for (let i = 15; i < pairs.length; i += 15) sql = `json_set(${sql}, ${pairs.slice(i, i + 15).map(([key, expression]) => `'$.${key}', ${expression}`).join(', ')})`
  return sql
}

export const guard = (condition: string, ...params: unknown[]): Sql =>
  q(`INSERT INTO pt_guard SELECT CASE WHEN (${condition}) THEN 1 ELSE 0 END`, ...params)

/** The statement just before this one changed exactly `n` rows. */
export const changed = (n = 1) => q(`INSERT INTO pt_guard SELECT CASE WHEN changes() = ${n} THEN 1 ELSE 0 END`)

export function faultFrom(error: unknown): Fault | null {
  const message = String((error as Error)?.message ?? error)
  if (message.includes('Voided invoice is retained')) return new Fault(409, 'This invoice is voided and its original record is retained')
  if (message.includes('PANTRY_REFUND_AVAILABLE')) return new Fault(409, 'Customer balance is already applied or reserved for a refund; reload')
  if (message.includes('PANTRY_REFUND_RETAINED')) return new Fault(409, 'A refund depends on this payment; retain its original receipt')
  if (message.includes('Asset depreciation plan is retained') || message.includes('Asset source reversed or disposed')) return new Fault(409, 'The retained asset plan or source changed; review the asset before posting')
  if (message.includes('PANTRY_ASSET_DISPOSAL')) return new Fault(409, 'The asset, its depreciation or the prepared disposal changed; review the asset and prepare the disposal again')
  if (message.includes('PANTRY_DIMENSION_REQUIRED_OR_UNKNOWN')) return new Fault(409, 'A required dimension is missing or a dimension value is inactive or unknown; review the line coding')
  if (message.includes('PANTRY_PERIOD_LOCKED')) return new Fault(409, 'That date is in a locked period; ask for the period to be reopened first')
  if (message.includes('PANTRY_FX_REVALUATION_SOURCE')) return new Fault(409, 'A posted exchange revaluation depends on the bill being fully open on that date. Ask your accountant to review the revaluation before backdating this change.')
  if (message.includes('PANTRY_ADJUSTING_YEAR_END')) return new Fault(409, 'Adjusting entries must be dated at fiscal year end; review the business fiscal year setting')
  if (message.includes('PANTRY_SALE_DEPOSIT_ACTIVE')) return new Fault(409, 'Reverse the sales deposit before reversing a receipt in it')
  if (message.includes('PANTRY_UNBALANCED')) return new Fault(400, 'Entry does not balance: debits must equal credits')
  if (message.includes('PANTRY_POSTED_IMMUTABLE')) return new Fault(409, 'Posted entries cannot change; reverse the entry to correct it')
  if (message.includes('CHECK constraint failed: ok = 1')) return new Fault(409, 'The books or your access changed while you worked; reload and try again')
  if (message.includes('pt_match_bank_line_once') || message.includes('pt_match_bank_lines.bank_line_id')) return new Fault(409, 'A statement line is already matched')
  if (message.includes('pt_match_posting_once') || message.includes('pt_match_postings.journal_line_id')) return new Fault(409, 'A ledger posting is already matched')
  if (message.includes('pt_invoice_lines.billable_expense_id')) return new Fault(409, 'This expense is already on an invoice')
  if (message.includes('UNIQUE constraint failed')) return new Fault(409, 'That record already exists: ' + message.replace(/.*UNIQUE constraint failed: /, '').split(':')[0])
  if (message.includes('FOREIGN KEY constraint failed')) return new Fault(409, 'Another record still refers to this one')
  return null
}

export async function batchStatements(db: D1Database, statements: Sql[]): Promise<Sql[]> {
  const enriched = await Promise.all(statements.map(s => s.auditEvent ? auditStatement(db, s.auditEvent) : s))
  const events = enriched.filter(s => s.auditEvent)
  const before = events.flatMap(s => s.auditBefore ? [s.auditBefore] : [])
  const writes = enriched.filter(s => !s.auditEvent)
  const history = events.flatMap(s => s.auditVersion ? [s.auditVersion, s, ...(s.auditAfter ?? [])] : [s, ...(s.auditAfter ?? [])])
  const cleanup = events.filter(s => s.auditBefore).map(s => q('DELETE FROM pt_audit_before WHERE event_id = ?', s.auditEvent!.id))
  return [...before, ...writes, ...history, ...cleanup, q('DELETE FROM pt_guard')]
}
export async function run(db: D1Database, statements: Sql[]) {
  try {
    const prepare = (s: Sql) => db.prepare(s.sql).bind(...s.params)
    // A Business command spends its one-row delegation guard first.
    // Audit before-images, every native write, changed() checks and cleanup
    // stay in that transaction. Never retry a failed batch on the ordinary path.
    if (statements.some((s, index) => index > 0 && s.delegatedBatch)) {
      throw new Fault(409, 'The delegation must guard the entire command')
    }
    const primary = statements[0]
    if (primary?.delegatedBatch) {
      const rest = await batchStatements(db, statements.slice(1))
      return await primary.delegatedBatch(primary, rest.map(prepare))
    }
    return await db.batch((await batchStatements(db, statements)).map(prepare))
  }
  catch (error) { throw faultFrom(error) ?? error }
}

export async function all<T = Data>(db: D1Database, sql: string, ...params: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...params).all<T>()).results
}

export async function one<T = Data>(db: D1Database, sql: string, ...params: unknown[]): Promise<T | null> {
  return await db.prepare(sql).bind(...params).first<T>()
}

export type AuditActor = {
  email: string; kind: 'person' | 'agent' | 'system' | 'integration'
  business?: { operation: string; sponsor: string; policySequence: number; approvers: string[] }
}

/** Metadata is resolved inside the same batch, after the record write. */
export function audit(actor: AuditActor, action: string, subjectKind: string, subjectId: string, detail: Data = {}): Sql {
  if (actor.business) detail = { ...detail, business: actor.business }
  const event = { id: uid(), at: now(), actor, action, subjectKind, subjectId, detail }
  return { ...q('INSERT INTO pt_audit (id, at, actor_email, actor_kind, action, subject_kind, subject_id, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    event.id, event.at, actor.email, actor.kind, action, subjectKind, subjectId, JSON.stringify(detail)), auditEvent: event }
}

// This maps domain records to their storage, not actions to individual writers.
// Unversioned records receive a stored history revision in the same batch.
const AUDIT_RECORDS: Record<string, [string, string?]> = {
  autopay: ['pt_autopay_policies', 'customer_id'],
  'invoice-refund': ['pt_invoice_refunds'],
  'customer-refund': ['pt_customer_refunds'], estimate: ['pt_estimates'], 'customer-deposit': ['pt_customer_deposits'], 'close-task': ['pt_close_tasks'], item: ['pt_items'], check: ['pt_checks'], 'check-batch': ['pt_check_batches'], budget: ['pt_budgets'], recognition: ['pt_recognition_schedules'],
  'recurring-journal': ['pt_recurring_journals'], journal: ['pt_journal_entries'], invoice: ['pt_invoices'], credit: ['pt_invoices'], bill: ['pt_bills'], payment: ['pt_payments'],
  account: ['pt_accounts'], customer: ['pt_contacts'], vendor: ['pt_contacts'], proposal: ['pt_proposals'], member: ['pt_members', 'email'],
  agent: ['pt_agents'], entity: ['pt_entity'], document: ['pt_documents'], statement: ['pt_statements'], period: ['pt_periods'],
  match: ['pt_matches'], 'bank-account': ['pt_bank_accounts'], 'bank-rule': ['pt_bank_rules'], 'receipt-rule': ['pt_receipt_rules'],
  'check-first-payment-settings': ['pt_first_check_settings'],
  recurring: ['pt_recurring'], receipt: ['pt_receipts'], 'vendor-credit': ['pt_vendor_credits'], 'tax-code': ['pt_tax_codes'], 'sales-tax-filing': ['pt_sales_tax_filings'],
  exemption: ['pt_exemption_certificates'], integration: ['pt_integrations'], feed: ['pt_feed_items'], stripe: ['pt_stripe'],
  cutover: ['pt_cutovers'], owner: ['oa_operators'], gusto: ['pt_gusto'], 'payroll-evidence': ['pt_payroll_evidence', 'period'], question: ['pt_questions'], sending: ['pt_sending'], 'books-agent': ['pt_books_agent'], 'capture-draft': ['pt_capture_drafts'], 'capture-approval-rule': ['pt_capture_approval_rules'], 'discount-settings': ['pt_discount_settings'], 'check-flag': ['pt_check_flags'], 'check-settings': ['pt_check_settings'],
}
const auditColumns = new WeakMap<D1Database, Map<string, Promise<string[]>>>()
function columnsFor(db: D1Database, table: string) {
  let cache = auditColumns.get(db)
  if (!cache) { cache = new Map(); auditColumns.set(db, cache) }
  if (!cache.has(table)) cache.set(table, all<{ name: string }>(db, `PRAGMA table_info("${table}")`).then(rows => rows.map(r => r.name)))
  return cache.get(table)!
}
function recordSource(kind: string, id: string) {
  return kind === 'settings' ? id === 'ai-reading' ? ['pt_reader'] : id === 'receipt-address' ? ['pt_receipt_inbox'] : null : AUDIT_RECORDS[kind]
}
async function revisionExpression(db: D1Database, kind: string, id: string): Promise<Sql> {
  const source = recordSource(kind, id)
  if (!source) return q('NULL')
  const [table, key = 'id'] = source, columns = await columnsFor(db, table)
  const revision = columns.includes('revision') ? 'revision' : columns.includes('sha256') ? 'sha256' : null
  return revision ? q(`(SELECT "${revision}" FROM "${table}" WHERE "${key}" = ?)`, kind === 'settings' ? '1' : id) : q('NULL')
}
async function snapshotExpression(db: D1Database, kind: string, id: string): Promise<Sql | null> {
  const source = recordSource(kind, id)
  if (!source) return null
  const [table, key = 'id'] = source
  // An invoice keeps its address for tax review and contact erasure in one place.
  const columns = (await columnsFor(db, table)).filter(c => c !== 'tax_address' && c !== 'follow_up_mail_owner_id' && !/(content|token|key|secret|sealed|password|credential|signature|tin|hash|routing|account_number|endpoint|url|accepted_ip|accepted_name|input|pricing)/i.test(c))
  if (!columns.length) return null
  return q(`(SELECT ${wideJsonObject(columns.map(c => [c, `"${c}"`] as const))} FROM "${table}" WHERE "${key}" = ?)`, kind === 'settings' ? '1' : id)
}
async function auditStatement(db: D1Database, e: AuditEvent): Promise<Sql> {
  const d = e.detail, rule = e.action === 'bank-rule.file' ? d.ruleId : e.action === 'receipt.attach-by-rule' ? d.rule : null
  const scheduledJournal = e.actor.email === 'pantry:recurring-journals' ? d.recurringJournal?.id : null
  const autopayClaim = e.action === 'autopay.claim' && typeof d.customerId === 'string' && typeof d.policyRevision === 'string'
  const authorityKind = autopayClaim ? 'autopay' : rule ? e.action.startsWith('receipt.') ? 'receipt-rule' : 'bank-rule' : e.actor.email === 'pantry:recurring' && e.subjectKind === 'recurring' ? 'recurring' : scheduledJournal ? 'recurring-journal' : null
  const authorityId = autopayClaim ? d.customerId : rule ?? (authorityKind === 'recurring' ? e.subjectId : scheduledJournal)
  const [revision, authorityRevision] = await Promise.all([revisionExpression(db, e.subjectKind, e.subjectId), authorityId ? revisionExpression(db, authorityKind!, authorityId) : Promise.resolve(q('NULL'))])
  const approvedKind = d.proposal ? 'proposal' : e.subjectKind, approvedId = d.proposal ?? e.subjectId
  const reliesOnApproval = !e.actor.business && /\.(post|issue|approve|lock|reverse|reopen|run|price-approve)$/.test(e.action)
  const approvalId = autopayClaim ? q("(SELECT id FROM pt_approvals WHERE subject_kind='autopay' AND subject_id=? AND subject_revision=? AND decision='approved' ORDER BY at DESC,rowid DESC LIMIT 1)", d.customerId,d.policyRevision) : !reliesOnApproval ? q('NULL') : e.subjectKind === 'capture-draft'
    ? q("(SELECT a.id FROM pt_approvals a JOIN pt_capture_drafts d ON a.subject_kind = d.kind AND a.subject_id = COALESCE(d.bill_id, d.id) AND a.subject_revision = d.revision WHERE d.id = ? AND a.decision = 'approved' ORDER BY a.at DESC, a.rowid DESC LIMIT 1)", e.subjectId)
    : q("(SELECT id FROM pt_approvals WHERE subject_kind = ? AND subject_id = ? AND decision = 'approved' ORDER BY at DESC, rowid DESC LIMIT 1)", approvedKind, approvedId)
  const origin = autopayClaim ? 'schedule' : rule ? 'rule' : e.actor.email === 'pantry:recurring' || e.actor.email === 'pantry:recurring-journals' || e.actor.email === 'pantry:reminders' || e.actor.email === 'pantry:checks' ? 'schedule' : e.actor.kind === 'integration' || /^pantry:(stripe|gusto|auto-match)$/.test(e.actor.email) ? 'connection' : e.actor.kind
  const snapshot = !('before' in d || 'after' in d) ? await snapshotExpression(db, e.subjectKind, e.subjectId) : null
  const detailSql = snapshot ? `json_set(?, '$.before', json((SELECT state FROM pt_audit_before WHERE event_id = ?)), '$.after', json(${snapshot.sql}))` : '?'
  const result = q(`INSERT INTO pt_audit (id, at, actor_email, actor_kind, action, subject_kind, subject_id, detail, subject_revision, approval_id, origin_kind, authority_kind, authority_id, authority_revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ${detailSql}, COALESCE(${revision.sql}, ?, ?), ${approvalId.sql}, ?, ?, ?, ${authorityRevision.sql})`,
    e.id, e.at, e.actor.email, e.actor.kind, e.action, e.subjectKind, e.subjectId, JSON.stringify(d), ...(snapshot ? [e.id, ...snapshot.params] : []), ...revision.params,
    d.revision ?? d.after?.revision ?? d.before?.revision ?? null, e.id, ...approvalId.params, origin, authorityKind, authorityId, ...authorityRevision.params)
  return { ...result, auditEvent: e, auditAfter: auditDimensionStatements(e.id, e.subjectKind, e.subjectId, e.detail), auditVersion: q('INSERT INTO pt_record_revisions (subject_kind, subject_id, revision) VALUES (?, ?, ?) ON CONFLICT (subject_kind, subject_id) DO UPDATE SET revision = excluded.revision', e.subjectKind, e.subjectId, e.id), ...(snapshot ? { auditBefore: q(`INSERT INTO pt_audit_before (event_id, state) VALUES (?, ${snapshot.sql})`, e.id, ...snapshot.params) } : {}) }
}

export const approval = (actor: AuditActor, subjectKind: string, subjectId: string, subjectRevision: string, action: string, decision: 'approved' | 'rejected', note = '') =>
  q('INSERT INTO pt_approvals (id, subject_kind, subject_id, subject_revision, action, decision, actor_email, note, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    uid(), subjectKind, subjectId, subjectRevision, action, decision, actor.email, note, now())

/** Writes may not land in a locked period; the triggers repeat this for postings.
 * The view pt_locked_days says which days those are: a day before the books start counts in their first month. */
export const periodOpen = (day: string) => guard('NOT EXISTS (SELECT 1 FROM pt_locked_days WHERE ? BETWEEN start_date AND end_date)', day)

/** Why a day takes nothing more, or null. */
export async function lockedOn(db: D1Database, day: string) {
  const locked = await one(db, 'SELECT id, month_start FROM pt_locked_days WHERE ? BETWEEN start_date AND end_date ORDER BY start_date DESC LIMIT 1', day)
  return locked && `${longDay(day)} is ${day < locked.month_start ? 'before the books start and counts in their first month,' : 'in'} ${monthName(locked.id)}, which is locked`
}

export async function assertOpen(db: D1Database, day: string) {
  const locked = await lockedOn(db, day)
  if (locked) throw new Fault(409, `${locked}; ask for the period to be reopened first`)
}
