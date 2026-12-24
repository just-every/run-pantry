type SavedFields = {
  document_template?: string | null
  document_values?: string
}
type Fields = { fields: { key: string; label: string }[] }

/** The number a customer asks to read on an invoice, such as a purchase order. Every invoice can carry one, whatever its template. */
export const ORDER_REFERENCE = { key: 'order_reference', label: 'Order or reference' }

export function invoiceFieldValue<T>(values: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined
}

/** The reference, where the invoice has one and its template does not already name a field of that key. */
export function orderReference(template: Fields | null, values: Record<string, string>) {
  const value = template?.fields.some(f => f.key === ORDER_REFERENCE.key) ? '' : invoiceFieldValue(values, ORDER_REFERENCE.key)
  return value ? [{ ...ORDER_REFERENCE, value }] : []
}

/** Labels come from the invoice's saved template revision. */
export function invoiceFields(invoice: SavedFields) {
  const template = JSON.parse(invoice.document_template ?? 'null') as Fields | null
  const values = (JSON.parse(invoice.document_values ?? '{}') ?? {}) as Record<string, string>
  return [...orderReference(template, values), ...(template?.fields ?? []).map(({ key, label }) => ({ key, label, value: invoiceFieldValue(values, key) ?? '' }))]
}
