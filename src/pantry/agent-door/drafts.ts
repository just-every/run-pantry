// One plain invoice that somebody wants to read before it goes out. The agent
// prepares it with the command behind the screen, corrects it and takes it back.
// Only a person approves and issues it, so nothing here reaches the books.
import { answered, otherBills, referenceKey, savedBill, type OtherBills } from '../billed-before'
import type { Command } from '../context'
import { addDays, daysBetween, optionalText, requireThat, type Data } from '../core'
import { bookCurrency, decimal, foreignCurrency } from '../currency/foreign'
import { customerRecipients } from '../customer-profile'
import { all, lockedOn, one } from '../db'
import { discountInput } from '../discounts'
import { ORDER_REFERENCE } from '../invoice-fields'
import { invoiceTemplates, invoiceValues, selectedTemplate } from '../invoice-templates'
import { invoice, invoiceCommands, parseInvoice } from '../invoices'
import { invoiceTime } from '../time/invoicing'
import { ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { billedFacts, claimed, namedAsOtherWork, separateFrom } from './billed'
import { missingOnInvoice } from './invoice-prints'
import { documentLines, plain, sum } from './owner-words'
import type { Grant } from './read-grants'
import { amount, day, description, id, readTool, schema, writeTool, type Dispatch, type NextStep } from './tools'

const quantity = { type: 'string', pattern: '^[0-9]{1,9}(\\.[0-9]{1,3})?$' }
const wording = { ...description, description: 'What the customer reads, with the day the work was done where that matters: a line has no date of its own' }
const taxCode = { ...id, description: 'A tax code ID from pantry.books.inspect, or exempt where the owner says no sales tax applies. Leave it out only when nobody has decided: the draft then waits for that answer' }
export const withoutDrafts = 'If you do not have that tool, ask the owner to add the grant invoices:draft to this agent’s access on their Business.'
export const orderReference = { type: 'string', maxLength: 300, description: 'The customer’s own order or reference number, or else your job number, printed near the top of the invoice as Order or reference. Give it wherever there is one: by it Pantry sees work that is billed already' }
const bookIds: Grant = { scope: 'books:inspect', for: 'the account and tax code IDs that lines take, from pantry.books.inspect' }
const memo = { type: 'string', maxLength: 1000, description: 'The note at the foot of this invoice' }
const fields = { type: 'object', additionalProperties: { type: 'string', maxLength: 300 }, description: 'Values for the extra fields of the company’s own invoice template, by key. pantry.invoice.draft.inspect lists the keys under templateFields' }

const WAITS = 'It is not in the books and nobody has sent it. A person reads it in Sales & bills under Invoices, chooses Approve and then Issue, and sends it. No tool approves or issues a draft, whatever this agent is granted. Its dates stay as written, also when a person issues it on a later day.'
const DISTINCT = 'If this is separate work at the same price, say so in a line’s description, such as its date.'

const steps: NextStep[] = [
  [/is locked/, 'That day is in a closed month, or before the books start while their first month is closed. Ask the owner which date in an open month the invoice should carry. The day of the work can stand in the line’s description. A draft that already has the closed date cannot move: discard it and prepare it again with the new date.'],
  [/^Due date is on or after/, 'Give a due date on or after the issue date.'],
  [/^A custom field is not on this template/, 'pantry.invoice.draft.inspect lists the keys of the company’s own fields under templateFields. A customer’s order number goes in reference, and any other note in memo.'],
  [/^(Invoice changed|Draft changed|The books or your access changed)/, 'Somebody changed or approved the draft meanwhile. Nothing was changed now. Read it again with pantry.invoice.draft.inspect.'],
  [/expense/, 'This draft bills an expense that a person linked. Ask the owner to change it in Sales & bills.'],
  [/estimate|late fee|late honor|write-off/, 'Pantry worked this draft out from another record. Ask the owner what to do with it in Sales & bills.'],
  [/billing rate for/, 'This customer has recorded hours waiting to be billed, and Pantry adds them to their next invoice. Ask the owner to set the rate of that service first.'],
]

const plainRate = (l: Data) => decimal(l.unit_cents), plainQuantity = (l: Data) => String(l.quantity_milli / 1000)
const savedValues = (row: Data): Record<string, string> => JSON.parse(row.document_values ?? '{}')

/** What still keeps the draft from being approved or sent, or would leave it wrong for the customer. */
async function needs(db: D1Database, row: Data) {
  const out: string[] = [], untaxed = row.lines.filter((l: Data) => !l.tax_code).map((l: Data) => l.line_no)
  if (untaxed.length) out.push(`Line ${untaxed.join(', ')} has no tax decision, and a person cannot approve the invoice before each line has one. Ask the owner, then give its taxCode with pantry.invoice.draft.correct.`)
  const locked = await lockedOn(db, row.issue_date)
  if (locked) out.push(`${locked} since. Nobody can approve or change this draft now. Ask the owner for a date in an open month, take it back with pantry.invoice.draft.discard, and prepare it again with that date.`)
  const template = JSON.parse(row.document_template), now = await one(db, 'SELECT revision FROM pt_invoice_templates WHERE id = ?', template.id)
  if (now && now.revision !== template.revision) out.push('The company changed its invoice details after this draft was saved. pantry.invoice.draft.correct with only invoiceId and revision takes the new ones.')
  else {
    const missing = missingOnInvoice(template, await all(db, 'SELECT country FROM pt_tax_codes WHERE active = 1'))
    if (missing) out.push(missing + ' Then call pantry.invoice.draft.correct with only invoiceId and revision, so that this draft takes it.')
  }
  const customer = await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', row.customer_id)
  if (customer && !customerRecipients(customer).length) out.push('The customer has no billing email, so nobody can email the invoice yet. Ask the owner to add one under Sales & bills › Customers & vendors.')
  return out
}

const state = (row: Data) => row.void_date ? 'void' : row.sent_at ? 'sent' : row.status

async function draftView(db: D1Database, row: Data, others: OtherBills) {
  const values = savedValues(row), own = JSON.parse(row.document_template).fields.map((f: Data) => ({ key: f.key, label: f.label, value: values[f.key] ?? '' }))
  return { id: row.id, number: row.number, status: state(row), revision: row.revision, customer: row.customer_name, issueDate: row.issue_date, dueDate: row.due_date,
    ...(values[ORDER_REFERENCE.key] ? { reference: values[ORDER_REFERENCE.key] } : {}), ...(row.memo ? { memo: row.memo } : {}), ...(own.length ? { templateFields: own } : {}),
    lines: row.lines.map((l: Data) => ({ line: l.line_no, description: l.description, quantity: plainQuantity(l), rate: plainRate(l), beforeTax: l.amount_cents, tax: l.tax_cents, taxCode: l.tax_code })),
    subtotal: row.subtotal_cents, tax: row.tax_cents, total: row.total_cents, ...answered(others), needs: ['draft', 'approved'].includes(row.status) ? await needs(db, row) : [] }
}

/** The equal bill a customer would get twice. A waiting draft counts on any day, an issued invoice on its own. */
export async function sameWork(db: D1Database, customerId: string, issueDate: string, lines: Data[], waitingOnly = false) {
  const key = (ls: [string, number, number][]) => JSON.stringify(ls.map(l => JSON.stringify(l)).sort())
  const wanted = key(lines.map(l => [l.description, l.qty, l.unit]))
  const rows = await all(db, `SELECT id, number, status FROM pt_invoices WHERE kind = 'invoice' AND customer_id = ? AND void_date IS NULL
    AND (status IN ('draft','approved')${waitingOnly ? '' : " OR status = 'issued' AND issue_date = ?"}) ORDER BY created_at`, customerId, ...(waitingOnly ? [] : [issueDate]))
  for (const row of rows) {
    const held = await all(db, 'SELECT description, quantity_milli, unit_cents FROM pt_invoice_lines WHERE invoice_id = ?', row.id)
    if (key(held.map(l => [l.description, l.quantity_milli, l.unit_cents])) === wanted) return row
  }
  return null
}

/** The draft the agent read, or the true reason it can no longer touch it. */
async function waitingDraft(db: D1Database, invoiceId: string, revision: string) {
  if (!await one(db, "SELECT 1 FROM pt_invoices WHERE id = ? AND kind = 'invoice'", invoiceId)) {
    const gone = await one(db, "SELECT actor_kind, substr(at,1,10) AS day FROM pt_audit WHERE action = 'invoice.discard' AND subject_id = ? ORDER BY rowid DESC LIMIT 1", invoiceId)
    if (gone) throw new ToolRefusal('draft_gone', 'This draft was discarded.', { next: `${gone.actor_kind === 'person' ? 'A person' : 'An agent'} discarded it on ${gone.day}. Prepare a new one only if the owner asks for it.` })
  }
  const row = await invoice(db, invoiceId)
  if (row.status === 'approved') throw new ToolRefusal('draft_approved', 'A person has already approved this invoice as it was.', { next: 'Nothing was changed. If it still has to change, tell the owner: they open it in Sales & bills and choose Edit, which takes the approval back.' })
  if (row.status !== 'draft') throw new ToolRefusal('invoice_issued', 'This invoice is already in the books, so it is no longer a draft.', { next: 'Tell the owner. A wrong invoice nobody has paid is voided with pantry.invoice.void and drafted again, or lowered with pantry.credit.issue, where granted.' })
  if (row.revision !== revision) throw new ToolRefusal('draft_changed', 'The draft changed after you read it.', { next: `Nothing was changed now. ${/^(agent|pantry):/.test(row.prepared_by) ? 'It' : 'A person changed it. It'} reads differently now: read it with pantry.invoice.draft.inspect, check that the correction still fits, then call again with the new revision and a new idempotency_key.` })
  return row
}

/** The saved draft in the form the command takes, so that a correction changes only what it names. */
async function asSaved(db: D1Database, row: Data): Promise<Data> {
  requireThat(!row.estimate_id, 'A converted estimate draft keeps its accepted pricing', 409)
  requireThat(!row.lines.some((l: Data) => l.billable_expense_id), 'This draft bills a linked expense', 409)
  const customer = (await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', row.customer_id))!, template = await selectedTemplate(db, customer, row.document_template_id)
  const deposit = row.deposit && { ...row.deposit, amount: decimal(row.deposit.amount) }
  return { id: row.id, revision: row.revision, customerId: row.customer_id, issueDate: row.issue_date, dueDate: row.due_date, memo: row.memo, destinationState: row.destination_state, templateId: template.id,
    customFields: Object.fromEntries(Object.entries(savedValues(row)).filter(([key]) => key === ORDER_REFERENCE.key || template.fields.some((f: Data) => f.key === key))),
    discounts: row.discounts.map(discountInput), deposit, earlyPayment: row.early_terms && { percent: String(row.early_terms.percentMilli / 1000), days: row.early_terms.days },
    lines: row.lines.map((l: Data) => ({ kind: l.line_kind, description: l.description, quantity: plainQuantity(l), rate: plainRate(l), accountId: l.account_id, taxCode: l.chosen_tax_code ?? undefined,
      ...(l.item_id ? { itemId: l.item_id } : {}), className: l.class_name, locationName: l.location_name, projectName: l.project_name })) }
}

/** Each named line with its changes, new lines last. */
function corrected(lines: Data[], changes: Data[] = [], discounted: boolean) {
  const named = changes.map(c => c.line).filter(n => n !== undefined)
  requireThat(new Set(named).size === named.length, 'Name each line once')
  requireThat(named.every(n => n <= lines.length), `This draft has ${lines.length} line${lines.length === 1 ? '' : 's'}`)
  // A discount names its lines by number, which a removed line would shift.
  requireThat(!discounted || !changes.some(c => c.remove), 'A discount names the lines of this draft, so a person removes one', 409)
  const next = lines.map((l, i) => {
    const { line, remove, ...change } = changes.find(c => c.line === i + 1) ?? {}
    return remove ? null : { ...l, ...change }
  }).filter(Boolean) as Data[]
  for (const { line, remove, ...added } of changes) if (line === undefined) {
    requireThat(!remove && added.description && added.rate && added.accountId, 'A new line needs a description, a rate and an income account')
    next.push(added)
  }
  requireThat(next.length, 'An invoice keeps at least one line. To take the whole draft back use pantry.invoice.draft.discard')
  return next
}

const withValues = (values: Data, b: Data) => ({ ...values, ...b.fields, ...(b.reference === undefined ? {} : { [ORDER_REFERENCE.key]: b.reference }) })
const words = (p: Awaited<ReturnType<typeof parseInvoice>>) => {
  const value = p.documentValues[ORDER_REFERENCE.key]
  return [value && 'Order or reference: ' + value, p.memo && 'Memo: ' + p.memo]
}
const saved: Command = { need: 'record', async run(c, { before, ...b }) {
  const row = await invoiceCommands['invoice.save-draft'].run(c, b)
  const [others] = await otherBills(c.db, [savedBill(row)])
  return { ...await draftView(c.db, row, others), ...(before === undefined ? {} : { totalBefore: before }), added: b.id ? 0 : row.lines.length - b.lines.length }
} }
const receipt = ({ added, ...row }: Data) => ({ ...row, ...(added ? { addedHours: `Pantry added ${added} line${added === 1 ? '' : 's'} for hours already recorded for this customer and not billed yet. Tell the owner. If your own lines bill the same hours, remove one of the two with pantry.invoice.draft.correct: the hours stay billed by this draft. To bill them on a later invoice instead, discard this draft, and they wait again.` } : {}), next: WAITS })

async function onlyBookCurrency(db: D1Database, currency: unknown) {
  const book = await bookCurrency(db), other = foreignCurrency(currency, book)
  if (other) throw new ToolRefusal('other_currency', `A draft can only be priced in ${book}, the currency of the books.`, { next: `Nothing was drafted. Do not convert the price yourself. Show the owner the lines in ${other} and the rate with its source in your own words. When they say yes, post it with pantry.invoice.issue, which takes currency and rate, where granted.` })
  return book
}

const ofAgent = (ctx: Pick<ToolContext, 'agent'>) => 'agent:' + ctx.agent.id

export function draftTools(dispatch: Dispatch) {
  const common = { scope: 'invoices:draft', clause: 'PAN-04', steps }
  return [
    writeTool(dispatch, {
      ...common, name: 'invoice.draft', title: 'Prepare a draft invoice for a person to approve',
      description: 'Prepare one invoice for somebody to read before it goes out, such as a finished job. Use this, not a schedule, for work billed once. ' + WAITS + ' When another bill of this customer carries the same reference, the call is refused and names it: send separateFrom only for other work. Without a reference, sameQuantityAndRate may name a recent bill that charges the same. The rate is before tax. Prices are in the currency of the books. Returns the draft as saved, with its totals in minor units, and needs: what is missing before it can be approved or sent. Read those to the owner. Correct it with pantry.invoice.draft.correct, take it back with pantry.invoice.draft.discard, and see what became of it with pantry.invoice.draft.inspect.',
      input: schema({ customerId: { ...id, description: 'A customer ID from pantry.contact.find or pantry.contact.record' }, issueDate: day, dueDate: { ...day, description: 'When left out, the customer’s own terms apply, or else those of the invoice template' }, reference: orderReference, memo, fields,
        lines: { type: 'array', minItems: 1, maxItems: 100, items: schema({ description: wording, quantity, rate: amount, accountId: id, taxCode }, ['description', 'rate', 'accountId']) },
        currency: { type: 'string', pattern: '^[A-Z]{3}$', description: 'Only to say that the price is in another currency than the books, which a draft cannot hold' }, separateFrom }, ['customerId', 'issueDate', 'lines']),
      command: saved, receipt, evidence: [bookIds],
      async inspect(db, { currency, reference, fields, separateFrom: named, ...b }) {
        const book = await onlyBookCurrency(db, currency)
        const body = { ...b, customFields: withValues({}, { reference, fields }) }, p = await parseInvoice(db, (await invoiceTime(db, body)).body)
        const held = await sameWork(db, p.customer.id, p.issueDate, p.lines.slice(0, b.lines.length))
        if (held) throw new ToolRefusal('already_recorded', held.status === 'issued' ? 'An issued invoice of that day already bills these lines to this customer.' : 'A draft with these lines already waits for this customer.',
          { next: `Nothing was added. It is ${held.number}, ID ${held.id}. ${held.status === 'issued' ? '' : 'Read it with pantry.invoice.draft.inspect and correct that one. '}${DISTINCT}` })
        const number = p.documentValues[ORDER_REFERENCE.key]
        const [others] = await otherBills(db, [{ customerId: p.customer.id, date: p.issueDate, reference: number, lines: p.lines }])
        namedAsOtherWork(others.sameReference, named, number, book)
        return { count: p.lines.length, source: [p.customer.revision, p.total], body: { ...body, separateFrom: claimed(others.sameReference, named) },
          description: `Prepare a draft invoice dated ${p.issueDate}, due ${p.dueDate}`, party: p.customer.name,
          facts: ['Total with tax: ' + sum(p.total, book), ...await documentLines(db, b.lines, book), p.lines.length > b.lines.length && `And ${p.lines.length - b.lines.length} of recorded hours not billed yet`, ...words(p), ...billedFacts(others, named, book),
            'It enters the books and goes out only after a person approves it in Sales & bills'] }
      },
    }),
    writeTool(dispatch, {
      ...common, name: 'invoice.draft.correct', title: 'Correct a draft invoice that waits for a person',
      description: 'Change a draft before a person approves it: a price or quantity, a line’s wording and the day in it, a tax code, the dates, the note at the foot, or an order or reference number the customer asked for. Give only what changes, with the revision you last read. In lines name each changed line by its number, set remove to drop one, and leave line out to add one. An empty reference or memo clears it. A new reference that other bills of this customer carry is refused until separateFrom names them. When issueDate moves without a dueDate, the due date moves with it. With only invoiceId and revision the draft takes the company’s current invoice details. For another customer discard it and prepare a new one. Refused, with what happened, when a person approved, issued, changed or discarded it meanwhile. ' + WAITS,
      input: schema({ invoiceId: id, revision: id, issueDate: day, dueDate: day, reference: orderReference, memo, fields,
        lines: { type: 'array', minItems: 1, maxItems: 100, items: schema({ line: { type: 'integer', minimum: 1, maximum: 100, description: 'The number of the line to change. Leave it out to add a line' }, description: wording, quantity, rate: amount, accountId: id, taxCode, remove: { const: true } }, []) }, separateFrom }, ['invoiceId', 'revision']),
      command: saved, receipt,
      async inspect(db, b) {
        const row = await waitingDraft(db, b.invoiceId, b.revision), now = await asSaved(db, row), book = await bookCurrency(db)
        const issueDate = b.issueDate ?? now.issueDate
        const body: Data = { ...now, issueDate, dueDate: b.dueDate ?? addDays(issueDate, daysBetween(now.issueDate, now.dueDate)), memo: optionalText(b.memo ?? now.memo, 'Memo', 1000),
          customFields: withValues(now.customFields, b), lines: corrected(now.lines, b.lines, now.discounts.length > 0), before: row.total_cents }
        const p = await parseInvoice(db, { ...body, taxAddress: row.tax_address }), number = p.documentValues[ORDER_REFERENCE.key]
        const [others] = await otherBills(db, [{ ...savedBill(row), date: p.issueDate, reference: number, lines: p.lines }])
        // A reference that stays was answered for when the draft took it.
        if (referenceKey(number) !== referenceKey(savedValues(row)[ORDER_REFERENCE.key])) namedAsOtherWork(others.sameReference, b.separateFrom, number, book)
        return { count: p.lines.length, source: [row.revision, p.customer.revision, p.total], body: { ...body, separateFrom: claimed(others.sameReference, b.separateFrom) },
          description: `Correct the draft of invoice ${row.number}, dated ${p.issueDate}, due ${p.dueDate}`, party: p.customer.name,
          facts: [`Total with tax: ${sum(p.total, book)}, before ${plain(row.total_cents)}`, ...await documentLines(db, body.lines, book), ...words(p), ...billedFacts(others, b.separateFrom, book), 'It enters the books and goes out only after a person approves it in Sales & bills'] }
      },
    }),
    writeTool(dispatch, {
      ...common, name: 'invoice.draft.discard', title: 'Take back a draft invoice',
      description: 'Discard a draft that nobody approved, because the owner does not want it or it was a mistake. The draft and its lines go, and Activity keeps that it was discarded. Hours that Pantry added to it wait for the customer’s next invoice again. Nothing was in the books or sent, so nothing has to be reversed. A draft that a person made is left to a person.',
      input: schema({ invoiceId: id, revision: id }), command: invoiceCommands['invoice.discard'],
      receipt: row => ({ id: row.id, number: row.number, status: 'discarded', total: row.total_cents, next: 'The draft is gone. It was never in the books and the customer never got it. The next invoice may take its number.' }),
      async inspect(db, b, ctx) {
        const row = await waitingDraft(db, b.invoiceId, b.revision)
        const maker = await one(db, "SELECT actor_kind, actor_email FROM pt_audit WHERE subject_kind = 'invoice' AND subject_id = ? AND action = 'invoice.draft' ORDER BY rowid LIMIT 1", row.id)
        if (maker?.actor_kind === 'person') throw new ToolRefusal('persons_draft', 'A person made this draft.', { next: 'It was left as it is. Ask the owner to open it in Sales & bills and choose Discard draft.' })
        return { count: 1, source: [row.revision, ctx.agent.id], body: { id: row.id, revision: row.revision },
          description: `Discard the draft of invoice ${row.number}, dated ${row.issue_date}`, party: row.customer_name, facts: ['Its total with tax: ' + sum(row.total_cents, await bookCurrency(db)), 'It was never in the books or sent'] }
      },
    }),
    readTool({
      ...common, name: 'invoice.draft.inspect', title: 'Read the invoices that wait for a person, and what became of earlier ones',
      description: 'waiting lists every invoice a person still has to approve or issue, with its revision, customer, lines, totals in minor units, who prepared it last and needs: what keeps it from being approved or sent. status is draft or approved. became says what happened to the drafts this agent prepared: issued, sent, void or discarded, by whom and when. templateFields lists the extra fields of the company’s own invoice templates. Give invoiceId for one invoice. Use this before asking the owner how a draft stands. An owner who wants every invoice to wait for a person takes the grants invoices:issue and invoices:send away from this agent’s access on their Business, where they gave them.',
      input: schema({ invoiceId: id }, []),
    }, async (b, ctx) => {
      const { db } = ctx, me = ofAgent(ctx)
      const by = (email: string | null) => !email ? null : email === me ? 'this agent' : email === 'pantry:recurring' ? 'a schedule' : /^(agent|pantry):/.test(email) ? 'another agent' : 'a person'
      const ids = await all(db, `SELECT id FROM pt_invoices WHERE kind = 'invoice' AND status IN ('draft','approved') AND void_date IS NULL${b.invoiceId ? ' AND id = ?' : ''} ORDER BY issue_date, number LIMIT 100`, ...(b.invoiceId ? [b.invoiceId] : []))
      const fulls = [], waiting = []
      for (const row of ids) fulls.push(await invoice(db, row.id))
      const others = await otherBills(db, fulls.map(savedBill))
      for (const [n, full] of fulls.entries()) waiting.push({ ...await draftView(db, full, others[n]), preparedBy: by(full.prepared_by) })
      const past = await all(db, `SELECT a.subject_id AS id, coalesce(i.number, json_extract(a.detail, '$.number')) AS number, i.status, i.void_date, i.sent_at, i.total_cents, i.issued_by,
          json_extract(i.document_values, '$.${ORDER_REFERENCE.key}') AS reference,
          d.actor_email AS discarded_by, d.at AS discarded_at, json_extract(d.detail, '$.total') AS discarded_total,
          (SELECT max(at) FROM pt_audit WHERE subject_id = a.subject_id AND action = 'invoice.issue') AS issued_at
        FROM pt_audit a LEFT JOIN pt_invoices i ON i.id = a.subject_id LEFT JOIN pt_audit d ON d.subject_id = a.subject_id AND d.action = 'invoice.discard'
        WHERE a.action = 'invoice.draft' AND a.actor_email = ? AND coalesce(i.status, '') NOT IN ('draft','approved')${b.invoiceId ? ' AND a.subject_id = ?' : ''} ORDER BY a.rowid DESC LIMIT 50`, me, ...(b.invoiceId ? [b.invoiceId] : []))
      const became = past.map(r => r.status
        ? { id: r.id, number: r.number, status: state(r), total: r.total_cents, ...(r.reference ? { reference: r.reference } : {}), issuedBy: by(r.issued_by), issuedOn: r.issued_at?.slice(0, 10), ...(r.sent_at ? { sentOn: r.sent_at.slice(0, 10) } : {}), ...(r.void_date ? { voidOn: r.void_date } : {}) }
        : { id: r.id, number: r.number, status: 'discarded', total: r.discarded_total, discardedBy: by(r.discarded_by), discardedOn: r.discarded_at?.slice(0, 10) })
      requireThat(!b.invoiceId || waiting.length || became.length, 'Invoice not found', 404)
      const templates = (await invoiceTemplates(db)).map((t: Data) => t.fields.map((f: Data) => ({ template: t.name, key: f.key, label: f.label, value: invoiceValues(t, undefined)[f.key] }))).flat()
      return { result: { waiting, became, ...(templates.length ? { templateFields: templates } : {}), next: waiting.length ? 'Approve and Issue are buttons for a person in Sales & bills under Invoices. No tool does either for a draft.' : 'Nothing waits for a person.' }, count: waiting.length + became.length }
    }),
  ]
}
