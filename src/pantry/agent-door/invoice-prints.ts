// What the company's invoices say about the company itself. An issued invoice
// keeps its document, so an agent has to know before the first one. The owner's
// words stay in Pantry: this says which parts are filled in.
import { selectedTemplate } from '../invoice-templates'
import type { Data } from '../core'

const NEXT = 'A VAT or GST invoice needs the business’s own address and tax number, and an issued invoice cannot gain them later. Before issuing one, ask the owner to add what is missing under Sales › Invoice templates › Edit invoice template: the business address, and the tax number as a custom field with that value as its default.'

/** What to do while a company with VAT or GST codes has no address or tax number of its own on this template. */
export function missingOnInvoice(t: Data, taxCodes: Data[]) {
  const ownNumber = t.footer || t.fields.some((f: Data) => f.defaultValue)
  return taxCodes.some(code => code.country) && (!t.address || !ownNumber) ? NEXT : null
}

export async function invoicePrints(db: D1Database, taxCodes: Data[]) {
  const t = await selectedTemplate(db, {}), next = missingOnInvoice(t, taxCodes)
  const otherFields = t.fields.filter((f: Data) => f.defaultValue).map((f: Data) => f.label)
  return { invoicePrints: { ownAddress: !!t.address, howToPay: !!(t.paymentInstructions || t.remitTo), otherFields, footer: !!t.footer, ...(next ? { next } : {}) } }
}
