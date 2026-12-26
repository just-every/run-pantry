import { documentCoding,documentCorrectionFence } from './dimensions/corrections'
// The general journal: every posting in Pantry is a balanced entry written here.
// Drafts may change; posted entries are immutable (the schema's triggers refuse
// edits) and are corrected only by a linked reversal.
import { dimensionTags } from './dimensions'
import { nativeApprovalAuthority } from './access-policy/approvals'
import { bankAuthority, ledgerBankAuthority } from './access-policy/banks'
import { authority, who, type Actor } from './access'
import { cents, date, now, optionalText, requireThat, text, uid, type Data } from './core'
import { all, approval, assertOpen, audit, changed, guard, one, q, run, type AuditActor, type Sql } from './db'
import type { Command } from './context'
import { entryDocuments } from './receipts/attachments'
import { reverseEarlyDiscounts } from './early-payment'
import { checkLineTax, lineTax, type LineTax } from './journal-tax'

export type Line = { accountId: string; debit: number; credit: number; memo?: string; contactId?: string | null; className?: string; locationName?: string; projectName?: string } & Partial<LineTax>
export type Entry = {
  id: string; date: string; memo: string; sourceKind: string; sourceId?: string | null
  preparedBy: string; preparedKind: 'person' | 'agent' | 'import'; proposalId?: string | null; documentId?: string | null; revision?: string
  adjusting?: boolean
  lines: Line[]
}

const lineStatements = (entryId: string, lines: Line[]): Sql[] => lines.map((l, i) =>
  q('INSERT INTO pt_journal_lines (id, entry_id, line_no, account_id, debit_cents, credit_cents, memo, contact_id, class_name, location_name, project_name, tax_code, tax_side, tax_net_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    uid(), entryId, i + 1, l.accountId, l.debit, l.credit, l.memo ?? '', l.contactId ?? null, l.className ?? '', l.locationName ?? '', l.projectName ?? '', l.taxCode ?? null, l.taxSide ?? null, l.taxNet ?? null))
/** A stored line's tax, as a line carries it. */
const storedTax = (l: Data): Partial<LineTax> => l.tax_code ? { taxCode: l.tax_code, taxSide: l.tax_side, taxNet: l.tax_net_cents } : {}

/** Insert an entry as a draft; with `postedBy`, post it in the same batch (the trigger checks balance and locks). */
export function entryStatements(e: Entry, postedBy?: string): Sql[] {
  const statements: Sql[] = [
    q('INSERT INTO pt_journal_entries (id, entry_date, memo, source_kind, source_id, status, prepared_by, prepared_kind, proposal_id, document_id, revision, created_at, adjusting) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      e.id, e.date, e.memo, e.sourceKind, e.sourceId ?? null, 'draft', e.preparedBy, e.preparedKind, e.proposalId ?? null, e.documentId ?? null, e.revision ?? uid(), now(), e.adjusting ? 1 : 0),
    ...lineStatements(e.id, e.lines),
  ]
  if (postedBy) statements.push(...postStatements(e.id, postedBy))
  return statements
}

export const postStatements = (id: string, postedBy: string, revision?: string): Sql[] => [
  q(`UPDATE pt_journal_entries SET status = 'posted', number = (SELECT COALESCE(MAX(number), 0) + 1 FROM pt_journal_entries), posted_by = ?, posted_at = ?, revision = ? WHERE id = ? AND status = 'draft'${revision ? ' AND revision = ?' : ''}`,
    postedBy, now(), uid(), id, ...(revision ? [revision] : [])),
  changed(),
]

export const balanced = (lines: Line[]) => {
  const debit = lines.reduce((s, l) => s + l.debit, 0), credit = lines.reduce((s, l) => s + l.credit, 0)
  return { debit, credit, ok: lines.length >= 2 && debit === credit && debit > 0 }
}

export function balancedLines(raw: unknown) {
  requireThat(Array.isArray(raw) && raw.length >= 2, 'A journal needs at least two lines')
  const lines = raw.map((l: Data, i) => {
    const label = `Line ${i + 1}`
    const debit = l.debit === undefined || l.debit === '' ? 0 : cents(l.debit, `${label} debit`, { zero: true })
    const credit = l.credit === undefined || l.credit === '' ? 0 : cents(l.credit, `${label} credit`, { zero: true })
    requireThat((debit > 0) !== (credit > 0), `${label} needs either a debit or a credit`)
    return { ...dimensionTags(l), accountId: text(l.accountId, `${label} account`), debit, credit, memo: optionalText(l.memo, `${label} memo`, 500), contactId: l.contactId ? text(l.contactId, `${label} contact`) : null, ...lineTax(l, label) }
  })
  const b = balanced(lines)
  requireThat(b.ok, `Entry does not balance: debits ${(b.debit / 100).toFixed(2)}, credits ${(b.credit / 100).toFixed(2)}`)
  return lines
}

/** Parse person- or agent-supplied lines: one side per line, real active accounts. */
export async function parseLines(db: D1Database, raw: unknown, { control = false } = {}): Promise<Line[]> {
  const lines = balancedLines(raw)
  const accounts = new Map((await all(db, 'SELECT id, subtype, active, name FROM pt_accounts')).map(a => [a.id, a]))
  for (const [i, l] of lines.entries()) {
    const a = accounts.get(l.accountId)
    requireThat(a && a.active, `Line ${i + 1}: account not found or inactive`)
    requireThat(control || !['receivable', 'payable'].includes(a.subtype), `Line ${i + 1}: ${a.name} is a control account; record invoices, bills and payments instead`)
    if (l.contactId) requireThat(await one(db, 'SELECT 1 FROM pt_contacts WHERE id = ?', l.contactId), `Line ${i + 1}: contact not found`)
  }
  await checkLineTax(db, lines)
  return lines
}

export async function entry(db: D1Database, id: string) {
  const row = await one(db, 'SELECT * FROM pt_journal_entries WHERE id = ?', id)
  requireThat(row, 'Journal entry not found', 404)
  const entity = await one(db, 'SELECT books_start FROM pt_entity WHERE id = 1')
  row.dateWarning = entity && row.entry_date < entity.books_start ? `This entry is before books start (${entity.books_start}). It carries into opening balances; it is outside the activity of periods starting on that date. Use the day before your first statement for opening balances.` : null
  row.adjusting = Boolean(row.adjusting)
  row.lines = await all(db, 'SELECT l.*, a.code AS account_code, a.name AS account_name FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id WHERE l.entry_id = ? ORDER BY l.line_no', id)
  return row
}

const draftSnapshot = (e: Data) => ({ revision: e.revision, date: e.entry_date, memo: e.memo, documentId: e.document_id, status: e.status, adjusting: Boolean(e.adjusting),
  lines: e.lines.map((l: Data) => ({ accountId: l.account_id, debit: l.debit_cents, credit: l.credit_cents, memo: l.memo, contactId: l.contact_id, className:l.class_name,locationName:l.location_name,projectName:l.project_name, ...storedTax(l) })) })

async function assertAdjustingDate(db: D1Database, day: string) {
  const entity = await one(db, 'SELECT fiscal_year_start FROM pt_entity WHERE id = 1')
  requireThat(entity, 'Set up the business before recording an adjusting entry')
  const endMonth = entity.fiscal_year_start === 1 ? 12 : entity.fiscal_year_start - 1
  const end = new Date(day + 'T00:00:00Z')
  end.setUTCMonth(endMonth, 0)
  const endDay = end.toISOString().slice(0, 10)
  requireThat(day === endDay, `Adjusting entries must be dated on the fiscal year end (${endDay})`)
}

const saveDraft: Command = { need: 'record', async run(c, b) {
  const day = date(b.date, 'Entry date'), memo = text(b.memo, 'Description', 500)
  requireThat(b.adjusting === undefined || typeof b.adjusting === 'boolean', 'Adjusting entry must be true or false')
  const adjusting = b.adjusting ?? false
  if (adjusting) await assertAdjustingDate(c.db, day)
  await assertOpen(c.db, day)
  const lines = await parseLines(c.db, b.lines)
  const scope = await ledgerBankAuthority(c.db, c.actor, lines.map(l => l.accountId))
  const documentId = b.documentId ? text(b.documentId, 'Document') : null
  if (documentId) requireThat(await one(c.db, 'SELECT 1 FROM pt_documents WHERE id = ?', documentId), 'Document not found', 404)
  if (!b.id) {
    const id = uid(), revision = uid()
    await run(c.db, [authority(c.actor, 'record'), ...scope, ...entryStatements({ id, revision, date: day, memo, sourceKind: 'manual', preparedBy: c.actor.email, preparedKind: 'person', documentId, adjusting, lines }), audit(who(c.actor), 'journal.draft', 'journal', id, { date: day, memo, before: null, after: { revision, date: day, memo, documentId, adjusting, status: 'draft', lines } })])
    return entry(c.db, id)
  }
  const current = await entry(c.db, text(b.id, 'Entry'))
  requireThat(current.status === 'draft' && current.source_kind === 'manual', 'Only manual drafts can be edited', 409)
  requireThat(current.revision === b.revision, 'Entry changed; reload', 409)
  const revision = uid()
  await run(c.db, [authority(c.actor, 'record'), ...scope,
    q('UPDATE pt_journal_entries SET entry_date = ?, memo = ?, document_id = ?, adjusting = ?, prepared_by = ?, revision = ? WHERE id = ? AND revision = ? AND status = ?', day, memo, documentId, adjusting ? 1 : 0, c.actor.email, revision, current.id, b.revision, 'draft'), changed(),
    q('DELETE FROM pt_journal_lines WHERE entry_id = ?', current.id),
    ...lineStatements(current.id, lines),
    audit(who(c.actor), 'journal.edit', 'journal', current.id, { date: day, memo, before: draftSnapshot(current), after: { revision, date: day, memo, documentId, adjusting, status: 'draft', lines } })])
  return entry(c.db, current.id)
} }

const deleteDraft: Command = { need: 'record', async run(c, b) {
  const current = await entry(c.db, text(b.id, 'Entry'))
  requireThat(current.status === 'draft' && current.source_kind === 'manual', 'Only manual drafts can be discarded', 409)
  await run(c.db, [authority(c.actor, 'record'), ...await ledgerBankAuthority(c.db, c.actor, current.lines.map((l: Data) => l.account_id)), q('DELETE FROM pt_journal_lines WHERE entry_id = ?', current.id), q("DELETE FROM pt_journal_entries WHERE id = ? AND revision = ? AND status = 'draft'", current.id, b.revision), changed(), audit(who(c.actor), 'journal.discard', 'journal', current.id, { before: draftSnapshot(current), after: null })])
  return { id: current.id }
} }

/** Posting a manual draft is an approval of the exact revision the approver reviewed. */
export async function journalPostingPlan(c: Pick<import('./context').Context, 'db' | 'actor'>, b: Data) {
  const current = await entry(c.db, text(b.id, 'Entry'))
  requireThat(current.status === 'draft', 'Entry is already posted', 409)
  requireThat(current.source_kind === 'manual', 'Opening balances post through the cutover sign-off', 409)
  requireThat(current.revision === b.revision, 'Entry changed since you reviewed it; review it again', 409)
  requireThat(c.actor.kind === 'person' && (c.actor.role === 'owner' || current.prepared_by !== c.actor.email), 'Someone other than the preparer approves this entry', 403)
  if (current.adjusting) await assertAdjustingDate(c.db, current.entry_date)
  await assertOpen(c.db, current.entry_date)
  return { id: current.id, day: current.entry_date, dates: [current.entry_date], statements: [authority(c.actor, 'post'), ...nativeApprovalAuthority(c.actor, 'journal', current.lines.reduce((sum: number, l: Data) => sum + l.debit_cents, 0)), ...await ledgerBankAuthority(c.db, c.actor, current.lines.map((l: Data) => l.account_id), 'post'), approval(who(c.actor), 'journal', current.id, current.revision, 'post', 'approved', optionalText(b.note, 'Note', 500)), ...postStatements(current.id, c.actor.email, current.revision), audit(who(c.actor), 'journal.post', 'journal', current.id, { before: draftSnapshot(current), after: { status: 'posted', postedBy: c.actor.email } })] }
}
const post: Command = { need: 'post', async run(c, b) {
  const plan = await journalPostingPlan(c, b)
  await run(c.db, plan.statements)
  return entry(c.db, plan.id)
} }

/** `unmatching`: the same batch ends the entry's match first (undoing a filing by rule). */
export async function reversalStatements(db: D1Database, actor: AuditActor, original: Data, day: string, memo: string, { unmatching = false, returned = false } = {}) {
  requireThat(original.status === 'posted', 'Only posted entries are reversed; edit or discard a draft', 409)
  requireThat(!original.reversed_by_id, 'Entry is already reversed', 409)
  requireThat(!await one(db,'SELECT 1 FROM pt_reclassifications WHERE correcting_entry_id=? AND document_line_id IS NOT NULL',original.id),'Recode the destination line of this document dimension correction instead of reversing its settlement history',409)
  requireThat(day >= original.entry_date, 'A reversal is dated on or after the original entry')
  await assertOpen(db, day)
  // A payment the bank cleared and returned on a later day did pass through the
  // account: its match stays, and the reversal answers the line that took it back.
  const activeMatch = `SELECT 1 FROM pt_match_postings mp JOIN pt_journal_lines l ON l.id = mp.journal_line_id WHERE l.entry_id = ? AND mp.active = 1${returned
    ? ' AND EXISTS (SELECT 1 FROM pt_match_bank_lines mb JOIN pt_bank_lines bl ON bl.id = mb.bank_line_id WHERE mb.match_id = mp.match_id AND mb.active = 1 AND bl.posted_date >= ?)' : ''}`
  const matchArgs = returned ? [original.id, day] : [original.id]
  const matched = !unmatching && await one(db, activeMatch, ...matchArgs)
  requireThat(!matched, 'This entry is matched to a bank statement line; undo the match first', 409)
  const id = uid()
  const paymentBanks=original.source_kind==='payment'?await all(db,'SELECT bank_account_id FROM pt_payments WHERE journal_id=?',original.id):[]
  const coding=original.source_kind==='bill'?await documentCoding(db):new Map<string,Data>()
  const lines: Line[] = original.lines.map((l: Data) => ({ ...dimensionTags(coding.get(l.id)??l),accountId: l.account_id, debit: l.credit_cents, credit: l.debit_cents, memo: l.memo, contactId: l.contact_id, ...storedTax(l) }))
  return { id, statements: [
    ...(!unmatching ? [guard(`NOT EXISTS (${activeMatch})`, ...matchArgs)] : []),
    ...(original.source_kind==='bill'?[await documentCorrectionFence(db)]:[]),
    ...bankAuthority(actor,paymentBanks.map(p=>p.bank_account_id)),
    ...nativeApprovalAuthority(actor, original.source_kind === 'bill' ? 'bill' : original.source_kind === 'payment' ? 'payment' : 'journal', lines.reduce((sum, l) => sum + l.debit, 0), original.source_kind === 'bank' ? 'record' : undefined),
    ...await ledgerBankAuthority(db, actor, lines.map(l => l.accountId), original.source_kind === 'manual' ? 'post' : 'record'),
    ...entryStatements({ id, date: day, memo, sourceKind: 'reversal', sourceId: original.id, preparedBy: actor.email, preparedKind: actor.kind === 'agent' ? 'agent' : 'person', lines }),
    q('UPDATE pt_journal_entries SET reverses_id = ? WHERE id = ?', original.id, id),
    ...postStatements(id, actor.email),
    q('UPDATE pt_journal_entries SET reversed_by_id = ? WHERE id = ? AND reversed_by_id IS NULL', id, original.id), changed(),
  ] }
}

const reverse: Command = { need: 'post', async run(c, b) {
  const original = await entry(c.db, text(b.id, 'Entry'))
  requireThat(!await one(c.db, 'SELECT 1 FROM pt_customer_refunds WHERE journal_id=?', original.id), 'Refund postings retain their provider or recorded outcome', 409)
  requireThat(!await one(c.db, 'SELECT 1 FROM pt_invoice_refunds WHERE journal_id = ?', original.id), 'Refund receipt postings are retained with the original receipt', 409)
  requireThat(!await one(c.db, `SELECT 1 FROM pt_checks WHERE status <> 'void' AND ((? = 'payment' AND payment_id = ?) OR (? = 'bill' AND expense_bill_id = ?))`, original.source_kind, original.source_id, original.source_kind, original.source_id), 'Void this payment from Checks so its number and reason are retained', 409)
  requireThat(!['invoice', 'credit'].includes(original.source_kind), original.source_kind === 'credit' && await one(c.db, 'SELECT 1 FROM pt_invoices WHERE id = ? AND early_discount = 1', original.source_id)
    ? 'An early-payment discount is reversed with its payment, or by someone with the post grant giving a reason' : 'Correct an issued invoice by issuing a credit for it', 409)
  requireThat(original.source_kind !== 'reversal', 'Reverse the original entry again by posting a new correcting entry', 409)
  const day = date(b.date ?? original.entry_date, 'Reversal date'), memo = optionalText(b.memo, 'Reason', 500) || `Reversal of entry ${original.number}`
  const r = await reversalStatements(c.db, c.actor, original, day, memo, { returned: original.source_kind === 'payment' })
  const extra: Sql[] = []
  if (original.source_kind === 'bank') {
    const chronological = `NOT EXISTS (
      SELECT 1 FROM pt_sales_receipts r JOIN pt_sales_deposit_receipts dr ON dr.receipt_id = r.id
      JOIN pt_sales_deposits d ON d.id = dr.deposit_id JOIN pt_journal_entries j ON j.id = d.journal_id
      JOIN pt_journal_entries reversed ON reversed.id = j.reversed_by_id
      WHERE r.journal_id = ? AND reversed.entry_date > ?
    )`
    requireThat(await one(c.db, `SELECT 1 WHERE ${chronological}`, original.id, day), 'Date the receipt reversal on or after its deposit reversal', 409)
    extra.push(guard(chronological, original.id, day))
  }
  const advance = await one(c.db,'SELECT id FROM pt_customer_deposits WHERE journal_id=?',original.id)
  if(advance){
    const available = `NOT EXISTS(SELECT 1 FROM pt_customer_deposit_applications a JOIN pt_payments p ON p.id=a.payment_id WHERE a.deposit_id=? AND p.reversal_id IS NULL) AND NOT EXISTS(SELECT 1 FROM pt_invoice_deposit_plans x JOIN pt_invoices i ON i.id=x.invoice_id WHERE x.deposit_id=? AND i.status<>'issued')`
    requireThat(await one(c.db,`SELECT 1 WHERE ${available}`,advance.id,advance.id),'Reverse the deposit applications and resolve reserved invoices before reversing the receipt',409)
    extra.push(guard(available,advance.id,advance.id))
  }
  if (original.source_kind === 'bill') {
    const resolved = `NOT EXISTS (SELECT 1 FROM pt_allocations a
      LEFT JOIN pt_payments p ON p.id=a.source_id AND a.source_kind='payment'
      LEFT JOIN pt_journal_entries r ON r.id=p.reversal_id
      WHERE a.target_kind='bill' AND a.target_id=? AND (a.voided_on IS NULL OR a.voided_on>?)
        AND (r.entry_date IS NULL OR r.entry_date>?))`
    requireThat(await one(c.db, `SELECT 1 WHERE ${resolved}`, original.source_id, day, day),
      'This bill has payments or vendor credits allocated; resolve those allocations first and void on or after their corrections', 409)
    extra.push(guard(resolved, original.source_id, day, day))
    extra.push(q("UPDATE pt_bills SET status = 'void', revision = ? WHERE id = ? AND status = 'posted'", uid(), original.source_id), changed())
  }
  if (original.source_kind === 'payment') {
    const uncounted = `NOT EXISTS (SELECT 1 FROM pt_allocations a JOIN pt_currency_documents d ON d.kind=a.target_kind AND d.target_id=a.target_id
      JOIN pt_currency_bill_revaluations x ON x.document_id=d.id WHERE a.source_kind='payment' AND a.source_id=? AND a.allocation_date<=x.as_of AND x.as_of>=?)`
    requireThat(await one(c.db, `SELECT 1 WHERE ${uncounted}`, original.source_id, day), 'A posted exchange revaluation depends on what was open on that date. Use a later date', 409)
    extra.push(guard(uncounted, original.source_id, day))
  }
  if (original.source_kind === 'payment') extra.push(q('UPDATE pt_payments SET reversal_id = ? WHERE journal_id = ? AND reversal_id IS NULL', r.id, original.id), changed(),
    ...await reverseEarlyDiscounts(c.db, who(c.actor), original.source_id, day, memo))
  await run(c.db, [authority(c.actor, 'post'),
    ...(c.actor.kind === 'agent' ? [] : [approval(who(c.actor), 'journal', original.id, original.revision, 'reverse', 'approved', memo)]),
    ...r.statements, ...extra, audit(who(c.actor), 'journal.reverse', 'journal', original.id, { reversal: r.id, date: day, memo })])
  return entry(c.db, r.id)
} }

export const journalCommands: Record<string, Command> = {
  'journal.save-draft': saveDraft,
  'journal.discard': deleteDraft,
  'journal.post': post,
  'journal.reverse': reverse,
}

export async function journalView(db: D1Database) {
  const entries = await all(db, 'SELECT * FROM pt_journal_entries ORDER BY CASE status WHEN \'draft\' THEN 0 ELSE 1 END, entry_date DESC, number DESC, created_at DESC, id LIMIT 300')
  if (!entries.length) return entries
  // Bind the whole window once per query. D1 allows only 100 parameters.
  const ids = JSON.stringify(entries.map(e => e.id))
  const lines = await all(db, `SELECT l.*, a.code AS account_code, a.name AS account_name, a.subtype AS account_subtype,
      (SELECT r.correcting_entry_id FROM pt_reclassifications r WHERE r.original_line_id = l.id) AS reclassified_by,
      (SELECT r.document_line_id FROM pt_reclassifications r WHERE r.correcting_entry_id=l.entry_id) AS document_correction_root
    FROM pt_journal_lines l JOIN pt_accounts a ON a.id = l.account_id WHERE l.entry_id IN (SELECT value FROM json_each(?)) ORDER BY l.line_no`, ids)
  const notes = await all(db, 'SELECT * FROM pt_review_notes WHERE entry_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, id', ids)
  const docs = await entryDocuments(db)
  for (const e of entries) { e.adjusting = Boolean(e.adjusting); e.lines = lines.filter(l => l.entry_id === e.id); e.documents = docs[e.id] ?? []; e.notes = notes.filter(n => n.entry_id === e.id) }
  return entries
}
