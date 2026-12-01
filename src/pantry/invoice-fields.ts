type SavedFields = {
  document_template?: string | null
  document_values?: string
}

/** Labels come from the invoice's saved template revision. */
export function invoiceFields(invoice: SavedFields) {
  const template = JSON.parse(invoice.document_template ?? 'null') as { fields: { key: string; label: string }[] } | null
  const values = JSON.parse(invoice.document_values ?? '{}') as Record<string, string>
  return (template?.fields ?? []).map(({ key, label }) => ({ key, label, value: Object.hasOwn(values, key) ? values[key] : '' }))
}
