import { authority, who } from './access'
import { bankAuthority } from './access-policy/banks'
import { cents, requireThat, scale, text, uid, type Data } from './core'
import { all, assertOpen, audit, changed, guard, one, periodOpen, q, run, type Sql } from './db'
import type { Command, Context } from './context'

function canUseExpenseSources(c: Pick<Context, 'actor'>) {
  return c.actor.kind === 'person' && ['owner', 'bookkeeper', 'accountant', 'viewer'].includes(c.actor.role)
}

const activeCustomer = "kind = 'customer' AND active = 1 AND erased_at IS NULL"

function sourceFence(source: Data) {
  if (source.bill_line_id) return guard(
    'EXISTS (SELECT 1 FROM pt_billable_bill_sources WHERE id = ? AND cost_cents = ?)', source.bill_line_id, source.cost_cents)
  return guard('EXISTS (SELECT 1 FROM pt_billable_bank_expenses WHERE id = ? AND match_id = ? AND cost_cents = ?)',
    source.bank_line_id, source.bank_match_id, source.cost_cents)
}

function mark(bank: boolean): Command {
  return { need: 'record', async run(c, b) {
    requireThat(canUseExpenseSources(c), 'Expense sources are outside your role', 403)
    const sourceId = text(b.id, bank ? 'Bank line' : 'Bill line')
    const key = bank ? 'bank_line_id' : 'bill_line_id'
    const source = await one(c.db, bank
      ? 'SELECT s.*, l.posted_date AS source_date FROM pt_billable_bank_expenses s JOIN pt_bank_lines l ON l.id = s.id WHERE s.id = ?'
      : `SELECT s.*, b.bill_date AS source_date FROM pt_billable_bill_sources s
        JOIN pt_bill_lines l ON l.id = s.id JOIN pt_bills b ON b.id = l.bill_id WHERE s.id = ?`, sourceId)
    requireThat(source, bank ? 'File this bank outflow to an expense category first' : 'Record the bill before marking its line billable', 409)
    const bankScope = bank ? bankAuthority(c.actor, [source.bank_account_id]) : []
    await assertOpen(c.db, source.source_date)
    const previous = await one(c.db, `SELECT e.*, l.invoice_id FROM pt_billable_expenses e
      LEFT JOIN pt_invoice_lines l ON l.billable_expense_id = e.id WHERE e.${key} = ?`, sourceId)
    requireThat(!previous?.invoice_id, 'This expense is already on an invoice', 409)
    requireThat((previous?.revision ?? null) === (b.revision ?? null), 'The billable expense changed; reload', 409)

    const project = b.projectId ? await one(c.db, 'SELECT id, customer_id, revision FROM pt_time_projects WHERE id = ? AND active = 1', text(b.projectId, 'Project')) : null
    requireThat(!b.projectId || project, 'Choose an active project')
    const customerId = b.customerId ? text(b.customerId, 'Customer') : project?.customer_id
    requireThat(customerId && (!project || project.customer_id === customerId), 'Choose a customer or a project of that customer')
    requireThat(await one(c.db, `SELECT 1 FROM pt_contacts WHERE id = ? AND ${activeCustomer}`, customerId), 'Choose an active customer')

    const markup = cents(b.markup || '0', 'Markup percent', { zero: true })
    const cost = source.cost_cents
    const charge = cost + scale(cost, markup, 10000)
    cents((charge / 100).toFixed(2), 'Charge')
    const description = text(b.description ?? 'Reimbursable expense', 'Invoice description', 500)
    const id = previous?.id ?? uid(), revision = uid()
    const sourceFields = { bill_line_id: bank ? null : sourceId, bank_line_id: bank ? sourceId : null, bank_match_id: source.match_id ?? null, cost_cents: cost }
    const fields = [sourceFields.bank_match_id, customerId, project?.id ?? null, description, cost, markup, charge, revision]
    await run(c.db, [authority(c.actor, 'record'), ...bankScope, periodOpen(source.source_date), sourceFence(sourceFields),
      guard(`EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND ${activeCustomer})`, customerId),
      ...(project ? [guard('EXISTS (SELECT 1 FROM pt_time_projects WHERE id = ? AND revision = ? AND active = 1)', project.id, project.revision)] : []),
      previous ? q(`UPDATE pt_billable_expenses SET bank_match_id = ?, customer_id = ?, project_id = ?, description = ?,
        cost_cents = ?, markup_bps = ?, charge_cents = ?, revision = ? WHERE id = ? AND revision = ?
        AND NOT EXISTS (SELECT 1 FROM pt_invoice_lines WHERE billable_expense_id = pt_billable_expenses.id)`, ...fields, id, previous.revision)
        : q(`INSERT INTO pt_billable_expenses (id, bill_line_id, bank_line_id, bank_match_id, customer_id, project_id,
          description, cost_cents, markup_bps, charge_cents, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, sourceFields.bill_line_id, sourceFields.bank_line_id, ...fields),
      changed(), audit(who(c.actor), 'billable-expense.mark', bank ? 'bank-line' : 'bill-line', sourceId,
        { expenseId: id, customerId, projectId: project?.id ?? null, cost, markup, charge })])
    return { id, revision, cost_cents: cost, charge_cents: charge }
  } }
}

export const billableExpenseCommands = {
  'bill.mark-line-billable': mark(false),
  'bank-line.mark-billable': mark(true),
}

// Native customer projects and ledger dimensions have separate catalogues.
const projectDimension = `CASE WHEN (SELECT projects_enabled FROM pt_dimension_settings WHERE id = 1) = 0
  OR EXISTS (SELECT 1 FROM pt_dimensions WHERE kind = 'project' AND name = p.name AND active = 1) THEN p.name END`

const expenseDetails = `SELECT e.*, ${projectDimension} AS project_dimension, s.bank_account_id, b.id AS eligible_bill_line_id, l.invoice_id
  FROM pt_billable_expenses e LEFT JOIN pt_time_projects p ON p.id = e.project_id
  LEFT JOIN pt_invoice_lines l ON l.billable_expense_id = e.id
  LEFT JOIN pt_billable_bill_sources b ON b.id = e.bill_line_id AND b.cost_cents = e.cost_cents
  LEFT JOIN pt_billable_bank_expenses s ON s.id = e.bank_line_id AND s.match_id = e.bank_match_id AND s.cost_cents = e.cost_cents`

export async function billableExpensesView(c: Context, customerId?: string) {
  requireThat(canUseExpenseSources(c), 'Expense sources are outside your role', 403)
  if (!customerId) return { projects: await all(c.db, `SELECT p.id, p.customer_id, p.name FROM pt_time_projects p
    WHERE p.active = 1 AND p.customer_id IN (SELECT id FROM pt_contacts WHERE ${activeCustomer}) ORDER BY p.name, p.id`) }
  const banks = c.actor.kind === 'person' ? c.actor.policy?.bankAccounts ?? null : []
  const expenses = await all(c.db, `SELECT e.id, e.revision, e.description, e.cost_cents, e.markup_bps, e.charge_cents, p.name AS project_name,
    ${projectDimension} AS project_dimension
    FROM pt_billable_expenses e LEFT JOIN pt_time_projects p ON p.id = e.project_id
    LEFT JOIN pt_billable_bill_sources b ON b.id = e.bill_line_id AND b.cost_cents = e.cost_cents
    LEFT JOIN pt_billable_bank_expenses s ON s.id = e.bank_line_id AND s.match_id = e.bank_match_id AND s.cost_cents = e.cost_cents
    WHERE e.customer_id = ? AND e.customer_id IN (SELECT id FROM pt_contacts WHERE ${activeCustomer})
      AND NOT EXISTS (SELECT 1 FROM pt_invoice_lines WHERE billable_expense_id = e.id)
      AND (b.id IS NOT NULL OR (s.id IS NOT NULL AND (? IS NULL OR s.bank_account_id IN (SELECT value FROM json_each(?)))))
    ORDER BY e.description, e.id`, customerId, banks === null ? null : JSON.stringify(banks), JSON.stringify(banks ?? []))
  return { expenses }
}

export async function invoiceExpenses(c: Context, b: Data, previous: Data | null) {
  const ids = (Array.isArray(b.lines) ? b.lines : []).map((l: Data) => l?.billableExpenseId ? text(l.billableExpenseId, 'Billable expense', 100) : null)
  const selected = ids.filter((id: string | null): id is string => id !== null)
  const kept = new Set(selected)
  const released: string[] = (previous?.lines ?? []).flatMap((l: Data) =>
    l.billable_expense_id && !kept.has(l.billable_expense_id) ? [l.billable_expense_id] : [])
  requireThat(!released.length || (Array.isArray(b.releaseExpenseIds) && released.every(id => b.releaseExpenseIds.includes(id))),
    'Remove linked expenses explicitly to release them from this draft', 409)
  const audit = { ...(selected.length ? { billableExpenseIds: selected } : {}), ...(released.length ? { releasedExpenseIds: released } : {}) }
  if (!selected.length) return { body: b, ids, guards: [], audit }
  const guards: Sql[] = [guard(`EXISTS (SELECT 1 FROM pt_contacts WHERE id = ? AND ${activeCustomer})`, b.customerId)]
  requireThat(b.kind !== 'credit' && previous?.kind !== 'credit', 'Billable expenses belong on customer invoices')
  requireThat(selected.length <= 100 && kept.size === selected.length, 'Choose each billable expense only once')
  const expenses = await all(c.db, `${expenseDetails} WHERE e.id IN (SELECT value FROM json_each(?))`, JSON.stringify(selected))
  const byId = new Map(expenses.map(e => [e.id, e]))
  const lines = b.lines.map((l: Data, i: number) => {
    if (!ids[i]) return l
    const e = byId.get(ids[i])
    requireThat(e && e.customer_id === b.customerId, 'This billable expense does not belong to the invoice customer', 409)
    requireThat(!e.invoice_id || e.invoice_id === previous?.id, 'This expense is already on an invoice', 409)
    if (!e.invoice_id) {
      requireThat(canUseExpenseSources(c), 'Expense sources are outside your role', 403)
      requireThat(e.revision === l.expenseRevision, 'The billable expense changed; reload and add it again', 409)
      if (e.bank_account_id) guards.push(...bankAuthority(c.actor, [e.bank_account_id]))
    }
    requireThat(e.bank_account_id || e.eligible_bill_line_id, 'The expense posting changed; remove it from the draft and review its source', 409)
    guards.push(sourceFence(e), guard('EXISTS (SELECT 1 FROM pt_billable_expenses WHERE id = ? AND revision = ?)', e.id, e.revision))
    return { ...l, kind: 'item', itemId: null, description: e.description, quantity: '1', rate: (e.charge_cents / 100).toFixed(2),
      projectName: l.projectName ?? e.project_dimension }
  })
  return { body: { ...b, lines }, ids, guards, audit }
}

export async function invoiceExpenseFences(db: D1Database, invoiceId: string, lines: { billable_expense_id?: string | null }[]) {
  if (!lines.some(l => l.billable_expense_id)) return []
  const expenses = await all(db, `${expenseDetails} WHERE l.invoice_id = ?`, invoiceId)
  return expenses.map(e => {
    requireThat(e.bank_account_id || e.eligible_bill_line_id, 'An expense posting changed; remove the linked expense and review its source', 409)
    return sourceFence(e)
  })
}
