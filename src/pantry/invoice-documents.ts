// One retained presentation and PDF per issued revision. All output doors read
// this record; live payments never rewrite a document already sent to a customer.
// Once one is part-paid, a marked copy beside it says what is left.
import type { Hono } from 'hono'
import type { Bindings } from '../auth.server'
import type { Context } from './context'
import { longDay, now, requireThat, sha256, moneyText, type Data } from './core'
import { all, guard, one, q, type Sql } from './db'
import { invoicePdf, type InvoiceDocument } from './invoice-pdf'
import { base64Bytes, bytesBase64 } from './invoice-logo'
import { ORDER_REFERENCE, orderReference } from './invoice-fields'
import { invoiceValues, selectedTemplate } from './invoice-templates'
import { depositLabel, type Deposit, type Discount } from './discounts'
import { offerState, offerText, type Offer } from './early-payment'
import { invoice } from './invoices'
import { savedZone } from './settings'
import { businessDay } from './time-zone'
import { invoiceTitle, printedRates, taxLabel } from './vat'
import { moneyForCurrency } from '../money'
import { creditedMoney, customerMoney, homeTaxNote, type Written } from './currency/own-invoice'
export { invoiceTemplateCommands as invoiceDocumentCommands, invoiceDocumentsView } from './invoice-templates'

export async function documentInvoice(db: D1Database, id: string) {
  const inv = await one(db, 'SELECT i.*, c.name AS customer_name FROM pt_invoices i JOIN pt_contacts c ON c.id = i.customer_id WHERE i.id = ?', id)
  requireThat(inv, 'Invoice not found', 404)
  inv.lines = await all(db, 'SELECT * FROM pt_invoice_lines WHERE invoice_id = ? ORDER BY line_no', id)
  return inv
}
export async function buildInvoiceDocument(db: D1Database, inv: Data, parsed?: Data, overrideTemplateId?: string): Promise<InvoiceDocument> {
  const customer = parsed?.customer ?? await one(db, 'SELECT * FROM pt_contacts WHERE id = ?', inv.customer_id)
  requireThat(customer, 'Customer not found', 404)
  const template = overrideTemplateId ? await selectedTemplate(db, customer, overrideTemplateId)
    : parsed?.documentTemplate ?? (inv.document_template ? JSON.parse(inv.document_template) : await selectedTemplate(db, customer, inv.document_template_id))
  const previousValues = parsed?.documentValues ?? JSON.parse(inv.document_values ?? '{}')
  const matching = Object.fromEntries([...template.fields, ORDER_REFERENCE].filter((f: Data) => Object.hasOwn(previousValues, f.key)).map((f: Data) => [f.key, previousValues[f.key]]))
  const values = invoiceValues(template, matching)
  const entity = await one(db, 'SELECT legal_name FROM pt_entity WHERE id = 1')
  const booked: Data[] = parsed?.lines ?? inv.lines, written: Written | undefined = parsed?.written, lines: Data[] = written?.lines ?? booked
  // A sale agreed in another currency is shown in it. Book amounts stay in the books.
  const money = written ? moneyForCurrency(written.currency) : moneyText, total = written?.total ?? inv.total_cents
  const homeTax = parsed?.tax ?? inv.tax_cents ?? booked.reduce((s, l) => s + (l.tax_cents ?? l.tax ?? 0), 0)
  const subtotal = written?.subtotal ?? parsed?.subtotal ?? inv.subtotal_cents ?? lines.reduce((s, l) => s + (l.amount_cents ?? l.amount), 0)
  const tax = written?.tax ?? homeTax
  const codes = booked.map(l => l.tax_code ?? l.taxCode), taxName = await taxLabel(db, codes), rates = taxName === 'Sales tax' ? null : await printedRates(db, codes)
  const due = parsed?.dueDate ?? inv.due_date ?? inv.issue_date
  const memo = written?.memo ?? parsed?.memo ?? inv.memo ?? ''
  const exemption = parsed?.exemption ?? (inv.exemption_evidence ? JSON.parse(inv.exemption_evidence) : inv.exemption)
  const terms = Math.round((Date.parse(due) - Date.parse(inv.issue_date)) / 86400000)
  // INVOICE-010: before-tax discounts come off the subtotal, after-tax ones off the taxed total; a deposit received at issue off the amount due.
  const json = <T>(v: unknown, fallback: T): T => typeof v === 'string' ? JSON.parse(v) : (v as T) ?? fallback
  const discounts: Discount[] = parsed?.discounts ?? json(inv.discounts, [])
  const deposit: Deposit | null = parsed ? parsed.deposit ?? null : json(inv.deposit, null)
  const minus = (c: number) => '-' + moneyText(c)
  // A credit asks for nothing: no due date, no way to pay, and the invoice it belongs to by number.
  const credit = inv.kind === 'credit', creditFor: string | undefined = credit && inv.credit_for ? (await one(db, 'SELECT number FROM pt_invoices WHERE id=?', inv.credit_for))?.number : undefined
  const offer: Offer | null = parsed ? parsed.offer ?? null : json(inv.early_offer, null)
  const advance = inv.id ? await one(db,'SELECT amount_cents FROM pt_invoice_deposit_plans WHERE invoice_id=?',inv.id) : null
  const advanceDiscount = advance && offer && advance.amount_cents >= offer.settle ? offer.total-offer.settle : 0
  const advanceApplied = advance ? Math.min(advance.amount_cents,inv.total_cents-advanceDiscount) : 0
  return {
    ...(written ? { currency: written.currency } : {}), business: entity?.legal_name ?? 'Pantry', title: inv.early_for_number ? `Early-payment discount on ${inv.early_for_number} (${inv.number})` : `${await invoiceTitle(db, codes, tax, inv.kind === 'credit')} ${inv.number}`,
    templateId: template.id, templateName: template.name, layout: template.layout, accentColor: template.accentColor, textColor: template.textColor, logo: template.logo,
    facts: [['Billed to', inv.customer_name ?? customer.name], ...(customer.billing_address ? [['Billing address', customer.billing_address] as [string, string]] : []),
      ...orderReference(template, values).map(f => [f.label, f.value] as [string, string]), ['Issued', longDay(inv.issue_date)],
      ...(credit ? creditFor ? [['For invoice', creditFor] as [string, string]] : [] : [['Due', longDay(due)], ['Terms', terms === 0 ? 'Due on receipt' : `Net ${terms} days`]] as [string, string][]),
      ...(template.address ? [['Business address', template.address] as [string, string]] : []), ...(template.remitTo && !credit ? [['Remit to', template.remitTo] as [string, string]] : []),
      ...template.fields.map((f: Data) => [f.label, values[f.key]] as [string, string])],
    lines: lines.map((l, i) => ({ description: l.description, quantity: String((l.qty ?? l.quantity_milli ?? 1000) / 1000), amount: money(l.amount ?? l.amount_cents),
      ...((l.unit ?? l.unit_cents) === undefined ? {} : { price: money(l.unit ?? l.unit_cents) }), ...(rates?.[i] ? { rate: rates[i] } : {}) })), ...(rates ? { rateName: taxName } : {}),
    totals: [['Subtotal', money(subtotal)], ...discounts.filter(d => !d.afterTax).map(d => [d.label, minus(d.amount)] as [string, string]), [taxName, money(tax)],
      ...discounts.filter(d => d.afterTax).map(d => [d.label, minus(d.amount)] as [string, string]), ['Total', money(total)],
      ...(deposit ? [[depositLabel(deposit), minus(deposit.amount)] as [string, string]] : []),
      ...(advanceApplied ? [['Advance customer deposit applied',minus(advanceApplied)] as [string,string]] : []),
      ...(advanceDiscount ? [['Early-payment discount settled at issue',minus(advanceDiscount)] as [string,string]] : []),
      [credit ? 'Amount credited' : 'Amount due', money(total - (deposit?.amount ?? 0) - advanceApplied - advanceDiscount)]],
    notes: [credit ? '' : template.message, memo, ...(written ? homeTaxNote(written, taxName, homeTax) : []), ...(offer ? offerText(offer) : []), ...(exemption ? [`Sales tax exempt in ${parsed?.destination ?? inv.destination_state}: certificate ${exemption.certificateNumber}, valid through ${exemption.expiresOn}.`] : []),
      ...(inv.estimate_id ? [`Accepted estimate: previously billed ${moneyText(inv.estimate_billed_before_cents ?? 0)}; this invoice ${moneyText(inv.total_cents)}; remaining ${moneyText(inv.estimate_remaining_cents ?? 0)}.`] : []), credit ? '' : template.paymentInstructions, template.footer].filter(Boolean),
  }
}
/** What a person reads before issue says so on the page itself: a printed draft must not pass for the invoice. */
const readBeforeIssue = (inv: Data, document: InvoiceDocument): InvoiceDocument => !['draft', 'approved'].includes(inv.status) ? document : { ...document,
  facts: [['Draft', 'Not issued. Nobody has sent it.'], ...document.facts.map(([label, value]) => [label === 'Issued' ? 'Invoice date' : label, value] as [string, string])] }
/**
 * An invoice shown with a template to look at. The books keep a sale in another currency in book money,
 * so once it is issued its amounts and its own notes come from the document the customer has.
 */
async function templatePreview(db: D1Database, inv: Data, templateId?: string): Promise<InvoiceDocument> {
  const document = await buildInvoiceDocument(db, inv, undefined, templateId)
  const issued = inv.status === 'issued' && templateId ? (await issuedDocument(db, inv.id)).document : null
  if (!issued?.currency) return readBeforeIssue(inv, document)
  const shown = await selectedTemplate(db, {}, templateId), before = inv.document_template ? JSON.parse(inv.document_template) : shown
  const own = issued.notes.filter(n => ![before.message, before.paymentInstructions, before.footer].includes(n))
  return { ...document, currency: issued.currency, lines: issued.lines, rateName: issued.rateName, totals: issued.totals, notes: [shown.message, ...own, shown.paymentInstructions, shown.footer].filter(Boolean) }
}
export async function issuedDocumentStatements(db: D1Database, inv: Data, revision: string, parsed?: Data): Promise<Sql[]> {
  const document = await buildInvoiceDocument(db, inv, parsed), pdf = invoicePdf(document), hash = await sha256(pdf)
  return [q('INSERT INTO pt_invoice_documents (invoice_id,issued_revision,document,pdf_base64,sha256,retained_at,basis) VALUES (?,?,?,?,?,?,\'issued\')', inv.id, revision, JSON.stringify(document), bytesBase64(pdf), hash, now()),
    q('UPDATE pt_invoices SET issued_document_revision = ?, issued_pdf_sha256 = ? WHERE id = ?', revision, hash, inv.id)]
}
export async function issuedDocument(db: D1Database, invoiceId: string) {
  let row = await one(db, 'SELECT * FROM pt_invoice_documents WHERE invoice_id = ?', invoiceId)
  requireThat(row, 'This invoice has no issued document. Issue the approved revision before sharing its PDF.', 409)
  requireThat(!row.erased_at, 'This issued document’s bytes were erased after retention expiry; its number, totals, revision and SHA-256 remain', 410)
  const document = JSON.parse(row.document) as InvoiceDocument
  // Upgrade snapshots are already immutable. Materialize their bytes once,
  // using only that saved presentation, before any output door can share them.
  if (!row.pdf_base64) {
    const pdf = invoicePdf(document), hash = await sha256(pdf)
    await db.batch([
      db.prepare('UPDATE pt_invoice_documents SET pdf_base64 = ?, sha256 = ? WHERE invoice_id = ? AND pdf_base64 IS NULL').bind(bytesBase64(pdf), hash, invoiceId),
      db.prepare('UPDATE pt_invoices SET issued_pdf_sha256 = (SELECT sha256 FROM pt_invoice_documents WHERE invoice_id = ?) WHERE id = ?').bind(invoiceId, invoiceId),
    ])
    row = (await one(db, 'SELECT * FROM pt_invoice_documents WHERE invoice_id = ?', invoiceId))!
  }
  return { document, pdf: base64Bytes(row.pdf_base64), sha256: row.sha256 as string, revision: row.issued_revision as string, basis: row.basis as string }
}
const digits = (amount = '') => amount.replace(/\D/g, '')
/** Whether the issued document already says what is left. */
export const statesOpen = (doc: InvoiceDocument, open: string) => digits(doc.totals.find(([label]) => label === 'Amount due')?.[1]) === digits(open)
/**
 * A payment or credit changes what is left, and the issued document must not change with it. So a part-paid
 * invoice also gets a copy, marked as one and made when it is asked for. Null when the issued document already
 * says what is left, when nothing is left, and when what is left in its own currency is not known.
 */
export async function currentCopy(db: D1Database, inv: Data, issued: { document: InvoiceDocument; basis: string }, day?: string): Promise<InvoiceDocument | null> {
  if (inv.kind !== 'invoice' || inv.open_cents <= 0) return null
  const doc = issued.document, money = await customerMoney(db, inv, doc)
  if (money.open === null || statesOpen(doc, money.text(money.open))) return null
  const today = day ?? businessDay(await savedZone(db)), credited = await creditedMoney(db, inv, money.foreign), paid = money.total - money.open - credited
  // The offer as printed asks for the whole early amount. The copy asks for the rest of it, or drops an offer that has ended.
  // Invoices issued before days followed the books' currency carry the month first.
  const early = await offerState(db, inv, today), printed: string[] = early ? [...offerText(early.offer), ...offerText(early.offer, true)] : []
  const live: string[] = early?.state === 'live' && early.due > 0 && early.due <= inv.open_cents ? offerText({ ...early.offer, payBy: early.due }) : []
  return { ...doc, title: `Copy of ${doc.title}`,
    facts: [['This copy', `Shows what is left to pay on ${longDay(today)}. ${issued.basis === 'import' ? 'The invoice you first received has the details.' : 'It does not replace the invoice as issued.'}`], ...doc.facts],
    totals: [...doc.totals.slice(0, doc.totals.findIndex(([label]) => label === 'Total') + 1), ...(paid ? [['Paid', '-' + money.text(paid)] as [string, string]] : []),
      ...(credited ? [['Credited', '-' + money.text(credited)] as [string, string]] : []), ['Amount due', money.text(money.open)]],
    notes: doc.notes.flatMap(note => printed.includes(note) ? live[printed.indexOf(note) % 2] ?? [] : [note]) }
}
export function documentSelectionStatements(id: string, parsed: Data): Sql[] {
  const t = parsed.documentTemplate
  return [guard('EXISTS (SELECT 1 FROM pt_invoice_templates WHERE id = ? AND revision = ?)', t.id, t.revision),
    q('UPDATE pt_invoices SET document_template_id = ?, document_template_revision = ?, document_template = ?, document_values = ? WHERE id = ?', t.id, t.revision, JSON.stringify(t), JSON.stringify(parsed.documentValues), id)]
}
export const pdfName = (number: string, copy: boolean) => `${number.replace(/[^\w.-]+/g, '_')}${copy ? '-copy' : ''}.pdf`
export function registerInvoiceDocumentRoutes(api: Hono<{ Bindings: Bindings }>, reader: (c: any) => Promise<Context>) {
  api.get('/api/pantry/invoice-documents/:id/preview', async c => {
    const ctx = await reader(c), inv = await documentInvoice(ctx.db, c.req.param('id')), template = c.req.query('templateId')
    requireThat(!await one(ctx.db, 'SELECT 1 FROM pt_invoice_documents WHERE invoice_id=? AND erased_at IS NOT NULL', inv.id), 'This issued document was erased after retention expiry', 410)
    if (inv.status === 'issued' && !template) {
      const saved = await issuedDocument(ctx.db, inv.id)
      return c.json({ document: saved.document, pdfBase64: bytesBase64(saved.pdf), sha256: saved.sha256, issuedRevision: saved.revision, basis: saved.basis })
    }
    const document = await templatePreview(ctx.db, inv, template), pdf = invoicePdf(document)
    // A draft keeps the template as it was when saved, so a later edit of the template is not on it.
    const saved = template ? null : await one(ctx.db, 'SELECT revision FROM pt_invoice_templates WHERE id = ?', inv.document_template_id ?? '')
    return c.json({ document, pdfBase64: bytesBase64(pdf), sha256: await sha256(pdf), issuedRevision: null, basis: 'preview', templateChanged: !!saved && !!inv.document_template && saved.revision !== inv.document_template_revision })  })
  api.get('/api/pantry/invoice-documents/:id/pdf', async c => {
    const ctx = await reader(c), inv = await documentInvoice(ctx.db, c.req.param('id')), template = c.req.query('templateId')
    requireThat(!await one(ctx.db, 'SELECT 1 FROM pt_invoice_documents WHERE invoice_id=? AND erased_at IS NOT NULL', inv.id), 'This issued document was erased after retention expiry', 410)
    const issued = inv.status === 'issued' && !template ? await issuedDocument(ctx.db, inv.id) : null
    const copy = issued && !c.req.query('issued') ? await currentCopy(ctx.db, await invoice(ctx.db, inv.id), issued) : null
    const pdf = copy ? invoicePdf(copy) : issued?.pdf ?? invoicePdf(await templatePreview(ctx.db, inv, template))
    return new Response(pdf, { headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${pdfName(inv.number, !!copy)}"`, 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; sandbox" } })
  })
}
