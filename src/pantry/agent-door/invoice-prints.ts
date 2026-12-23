// What the company's invoices say about the company itself. An issued invoice
// keeps its document, so an agent has to know before the first one. The owner's
// words stay in Pantry: this says which parts are filled in.
import { selectedTemplate } from '../invoice-templates'
import type { Data } from '../core'

const NEXT = 'A VAT or GST invoice needs the business’s own address and tax number, and an issued invoice cannot gain them later. Before issuing one, ask the owner to add what is missing under Sales › Invoice templates › Edit invoice template: the business address, and the tax number as a custom field with that value as its default.'

export async function invoicePrints(db: D1Database, taxCodes: Data[]) {
  const t = await selectedTemplate(db, {})
  const otherFields = t.fields.filter((f: Data) => f.defaultValue).map((f: Data) => f.label), ownAddress = !!t.address, footer = !!t.footer
  const incomplete = taxCodes.some(code => code.country) && (!ownAddress || !otherFields.length && !footer)
  return { invoicePrints: { ownAddress, howToPay: !!(t.paymentInstructions || t.remitTo), otherFields, footer, ...(incomplete ? { next: NEXT } : {}) } }
}
