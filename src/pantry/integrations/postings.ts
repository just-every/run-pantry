import { invoiceTime } from '../time/invoicing'
// Sibling postings share Pantry's parsers, accounting batches and period guards.
import { authority, who, type Integration } from '../access'
import { BILLING_CHECK, billingEvidence } from '../billed-before'
import { ORDER_REFERENCE } from '../invoice-fields'
import { contact, documentStatements } from '../contacts'
import type { Context } from '../context'
import type { Written } from '../currency/own-invoice'
import { date, now, optionalText, requireThat, text, uid, type Data } from '../core'
import { approval, assertOpen, audit, changed, one, periodOpen, q, type Sql } from '../db'
import { documentSelectionStatements } from '../invoice-documents'
import { exemptionDay, exemptionFence } from '../exemptions'
import { activeAddressRatesFence, addressTaxFence, discountColumns, invoice, issueStatements, lineStatements, nextNumber, parseInvoice } from '../invoices'
import { ADDRESS_TAX } from '../address-tax'
import { offerRefusal, treatmentFence } from '../early-payment'
import { entryStatements, parseLines } from '../journal'
import { bill, billStatements, paymentAllocationPlan, paymentStatements } from '../payables'
import { heldBill, newJournal, newPayment } from '../repeats'
import { namesake, ownName } from '../sales-ledger/customers'
import type { Prepared } from './idempotency'

export async function prepareContact(c: Context, b: Data): Promise<Prepared> {
  const externalId = text(b.externalId, 'External contact ID', 200), kind = text(b.kind, 'Kind')
  requireThat(kind === 'vendor' || kind === 'customer', 'Kind is vendor or customer')
  const wanted = text(b.name, 'Name', 200), sent = optionalText(b.email, 'Email', 254).toLowerCase()
  requireThat(!sent || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sent), 'Enter a valid email')
  const old = await one(c.db, 'SELECT contact_id FROM pt_integration_contacts WHERE credential_id = ? AND external_id = ? AND kind = ?', c.actor.id, externalId, kind)
  // Names are unique within each contact kind. A new or rotated connection
  // links the existing business rather than trying to create it a second time.
  const found = old ? null : await namesake(c.db, c.actor.id, kind, wanted, externalId, sent)
  const current = old ? await contact(c.db, old.contact_id, kind) : found!.contact
  requireThat(!current || current.active, 'This contact is inactive; ask the owner to reactivate it in Pantry', 409)
  // While only the name says this is the same contact, its name, email and terms stay as Pantry has them. The same email settles it.
  const linkedNow = !!found?.contact && !found.known
  const byName = !!current && !(sent && sent === current.email.toLowerCase()) && (linkedNow || await linkedByName(c, kind, current.id, externalId))
  const nameOnly = byName || linkedNow
  const name = found || byName ? current?.name ?? found!.name
    : await one(c.db, 'SELECT 1 FROM pt_contacts WHERE kind = ? AND name = ? AND id <> ?', kind, wanted, current!.id) ? ownName(wanted, externalId) : wanted
  const email = current && (nameOnly || b.email === undefined) ? current.email : sent
  const days = b.termsDays === undefined ? current?.terms_days ?? 30 : Number(b.termsDays), terms = nameOnly ? current!.terms_days : days
  requireThat(Number.isInteger(days) && days >= 0 && days <= 365, 'Payment terms are 0–365 days')
  const id = current?.id ?? uid(), revision = uid(), statements: Sql[] = []
  if (current) {
    statements.push(q('UPDATE pt_contacts SET name = ?,email = ?,terms_days = ?,revision = ? WHERE id = ? AND revision = ?', name, email, terms, revision, id, current.revision), changed())
  } else statements.push(q("INSERT INTO pt_contacts (id,kind,name,email,terms_days,external_ref,bank_reference,active,revision) VALUES (?,?,?,?,?,?,'',1,?)", id, kind, name, email, terms, externalId, revision))
  if (!old) statements.push(q('INSERT INTO pt_integration_contacts (credential_id,external_id,kind,contact_id) VALUES (?,?,?,?)', c.actor.id, externalId, kind, id))
  statements.push(audit(who(c.actor), 'contact.upsert', kind, id, { externalId, name, ...(byName && { byName }) }))
  return { id, kind: 'contact', statements }
}

/** Whether the last call for this ID, by this credential or an earlier one, still knew the contact by its name alone. */
const linkedByName = async (c: Context, kind: string, id: string, externalId: string) =>
  !!(await one(c.db, `SELECT json_extract(detail,'$.byName') AS byName FROM pt_audit WHERE actor_email IN (SELECT 'integration:'||i.id||':'||i.name FROM pt_integration_contacts x JOIN pt_integrations i ON i.id=x.credential_id WHERE x.contact_id=? AND x.external_id=?)
    AND subject_kind=? AND subject_id=? AND action='contact.upsert' AND json_extract(detail,'$.externalId')=? ORDER BY rowid DESC LIMIT 1`, id, externalId, kind, id, externalId))?.byName

export async function prepareBill(c: Context, b: Data): Promise<Prepared> {
  const p = await billStatements(c, b)
  const held = await heldBill(c.db, text(b.vendorId, 'Vendor'), text(b.reference, "Vendor's invoice number", 80))
  requireThat(!held, held ?? '', 409)
  return { ...p, kind: 'bill' }
}

export async function preparePayment(c: Context, b: Data): Promise<Prepared> {
  const once = await newPayment(c.db, b)
  const p = await paymentStatements(c.db, who(c.actor), b)
  return { id: p.id, kind: 'payment', statements: [periodOpen(date(b.date)), ...once, ...p.statements] }
}

export async function preparePaymentAllocation(c: Context, b: Data): Promise<Prepared> {
  const { id, statements } = await paymentAllocationPlan(c, b)
  return { id, kind: 'payment', statements }
}

/** What another tool's own sale already settles: the tax it took on each line, and for money sent back,
 *  the sale it belongs to (perhaps written earlier in this batch) with the credit kept on account. */
/** `written` is the sale in its own currency, for the invoice its customer reads. */
/** `claims` marks the waiting hours that the sale's own lines bill. */
export type OutsideSale = { charged?: number[]; claims?: (invoiceId: string) => Sql[]; rounding?: number[]; target?: Data; written?: Written }

function requireLineObjects(lines: unknown) {
  requireThat(Array.isArray(lines) && lines.every(l => l && typeof l === 'object' && !Array.isArray(l)), 'Send invoice lines as an array of objects')
}

async function invoiceInputs(c: Context, b: Data, outside?: OutsideSale) {
  if (!outside) requireThat(b.linesOnly === undefined || typeof b.linesOnly === 'boolean', 'linesOnly is true or false')
  // Skip both the lookup and the claim. Only an outside sale can bring its own explicit claims.
  const time = outside || b.linesOnly === true ? { body: b, claims: outside?.claims ?? (() => []) } : await invoiceTime(c.db, b)
  const p = { ...await parseInvoice(c.db, time.body, { charged: outside?.charged, rounding: outside?.rounding }), target: outside?.target, onAccount: !!outside?.target, written: outside?.written }
  const kind: 'credit' | 'invoice' = b.kind === 'credit' ? 'credit' : 'invoice'
  await assertOpen(c.db, p.issueDate)
  const number = b.number ? text(b.number, 'Number', 40) : await nextNumber(c.db, kind)
  const held = await one(c.db, 'SELECT id,kind,status FROM pt_invoices WHERE number = ?', number)
  requireThat(!held, `${number} already exists as ${held?.status} ${held?.kind} ${held?.id}. Read it and compare before deciding.`, 409)
  let creditFor = null
  if (kind === 'credit') {
    const target = outside?.target ?? await invoice(c.db, text(b.creditFor, 'Invoice being credited'))
    requireThat(target.kind === 'invoice' && target.status === 'issued' && target.customer_id === p.customer.id, 'A credit applies to an issued invoice of the same customer')
    creditFor = target.id
  }
  const post = b.post === true
  if (post) requireThat(p.lines.every(l => l.taxCode), 'Every invoice line needs a tax code or an explicit exemption', 409)
  if (post) requireThat(!p.discounts.length || p.discountAccountId, 'No discounts account is chosen: ask your accountant to choose one in Settings', 409)
  const refusal = post ? await offerRefusal(c.db, p.offer) : null
  requireThat(!refusal, refusal!, 409)
  return { time, p, kind, number, creditFor, post }
}

export async function checkInvoice(c: Context & { actor: Integration }, b: Data) {
  requireThat(b.kind === undefined || b.kind === 'invoice', 'Only invoices can be checked for prior billing')
  if (b.lines !== undefined) requireLineObjects(b.lines)
  const { p } = await invoiceInputs(c, b)
  const reference = p.documentValues[ORDER_REFERENCE.key]
  const candidates = await billingEvidence(c.db, { customerId: p.customer.id, date: p.issueDate, reference, lines: p.lines }, c.actor.id)
  return { customerId: p.customer.id, date: p.issueDate, reference: reference || null, total: p.total, candidates, check: BILLING_CHECK,
    ...(b.linesOnly === true ? { linesOnly: true } : {}) }
}

export async function prepareInvoice(c: Context, b: Data, outside?: OutsideSale): Promise<Prepared> {
  if (!outside && b.linesOnly === true) requireLineObjects(b.lines)
  const { time, p, kind, number, creditFor, post } = await invoiceInputs(c, b, outside)
  // The company's policy decides a signed Business call. Its audit names any
  // approver, so no native approval is written for one.
  const id = uid(), revision = uid(), signed = c.actor.kind === 'agent'
  const exemptionEvidence = p.exemption ? JSON.stringify(p.exemption) : null
  const statements = [periodOpen(p.issueDate), ...exemptionFence(p.exemption, p.customer.id, p.destination, p.issueDate, await exemptionDay(c.db)),
    q("INSERT INTO pt_invoices (id,kind,number,customer_id,destination_state,tax_address,exemption_evidence,issue_date,due_date,status,memo,credit_for,subtotal_cents,tax_cents,total_cents,discounts,discount_cents,after_tax_discount_cents,discount_account_id,deposit,early_terms,early_offer,opening,prepared_by,revision,created_at,approved_by,approved_revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?,?)", id, kind, number, p.customer.id, p.destination, p.taxAddress ? JSON.stringify(p.taxAddress) : null, exemptionEvidence, p.issueDate, p.dueDate, post ? 'approved' : 'draft', p.memo, creditFor, p.subtotal, p.tax, p.total, ...discountColumns(p), c.actor.email, revision, now(), post && !signed ? c.actor.email : null, post ? revision : null),
    ...documentSelectionStatements(id, p), ...lineStatements(id, p.lines), ...time.claims(id)]
  if (post) {
    const current = { id, kind, number, customer_id: p.customer.id, customer_name: p.customer.name, issue_date: p.issueDate, total_cents: p.total, credit_for: creditFor, revision,
      discount_cents: p.discount, after_tax_discount_cents: p.afterTax, discount_account_id: p.discountAccountId, deposit: p.deposit, early_offer: p.offer,
      destination_state: p.destination, exemption_evidence: exemptionEvidence,
      lines: p.lines.map(l => ({ account_id: l.accountId, amount_cents: l.amount, description: l.description, tax_code: l.taxCode, tax_cents: l.tax })) }
    const addressLine = p.lines.find(l => l.chosenTaxCode === ADDRESS_TAX && l.taxCode !== 'exempt')
    const manualRates = kind === 'invoice'
      ? [...new Set<string>(p.lines.flatMap(l => l.jurisdictions && l.taxCode && l.chosenTaxCode !== ADDRESS_TAX ? [l.taxCode] : []))] : []
    statements.push(...addressTaxFence(p.taxAddress, addressLine?.taxCode), ...activeAddressRatesFence(manualRates),
      ...(signed ? [] : [approval(who(c.actor), kind, id, revision, 'integration.post', 'approved', 'Owner delegated posting to this scoped credential')]),
      ...treatmentFence(p.offer), ...(await issueStatements(c.db, current, who(c.actor), c.actor.email, p)).statements)
  } else statements.push(audit(who(c.actor), `${kind}.draft`, kind, id, { number, total: p.total }))
  return { id, kind: 'invoice', statements }
}

export async function prepareJournal(c: Context, b: Data): Promise<Prepared> {
  const day = date(b.date), memo = text(b.memo, 'Description', 500)
  await assertOpen(c.db, day)
  const lines = await parseLines(c.db, b.lines), id = uid(), revision = uid(), post = b.post === true
  const separateFrom = optionalText(b.separateFrom, 'separateFrom', 100) || undefined
  const statements = [periodOpen(day), ...await newJournal(c.db, day, memo, lines, separateFrom),...entryStatements({ id, date: day, memo, sourceKind: 'manual', preparedBy: c.actor.email, preparedKind: 'import', revision, lines }, post ? c.actor.email : undefined),
    audit(who(c.actor), post ? 'journal.post' : 'journal.draft', 'journal', id, { memo, ...(separateFrom ? { separateFrom } : {}) })]
  if (post) statements.push(approval(who(c.actor), 'journal', id, revision, 'integration.post', 'approved', 'Owner delegated posting to this scoped credential'))
  return { id, kind: 'journal', statements }
}

export async function prepareReadiness(c: Context, b: Data, id: string): Promise<Prepared> {
  requireThat(typeof b.received === 'boolean' && typeof b.readyToPay === 'boolean', 'Send received and readyToPay as true or false')
  requireThat(!b.readyToPay || b.received, 'Receive the goods before marking the bill ready to pay')
  const current = await bill(c.db, id)
  requireThat(current.status === 'posted', 'Only a posted bill can be marked received or ready to pay', 409)
  await assertOpen(c.db, current.bill_date)
  return { id, kind: 'bill', statements: [periodOpen(current.bill_date),
    q("UPDATE pt_bills SET received = ?,ready_to_pay = ?,revision = ? WHERE id = ? AND revision = ? AND status = 'posted'", +b.received, +b.readyToPay, uid(), id, current.revision), changed(),
    audit(who(c.actor), 'bill.readiness', 'bill', id, { received: b.received, readyToPay: b.readyToPay })] }
}

export async function prepareDocument(c: Context, b: Data): Promise<Prepared> {
  const prepared = await documentStatements(c, b)
  const table = { bill: ['pt_bills', 'bill_date'], invoice: ['pt_invoices', 'issue_date'], journal: ['pt_journal_entries', 'entry_date'], payment: ['pt_payments', 'payment_date'], statement: ['pt_statements', 'end_date'] }[String(b.linkedKind)]
  if (table) {
    const row = await one(c.db, `SELECT ${table[1]} AS day FROM ${table[0]} WHERE id = ?`, b.linkedId)
    requireThat(row, 'Linked record not found', 404)
    await assertOpen(c.db, row.day)
    prepared.statements.unshift(periodOpen(row.day))
  }
  return { ...prepared, kind: 'document' }
}
