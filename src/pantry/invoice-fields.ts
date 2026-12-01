import type { Data } from './core'

/** Use the label and value saved with this invoice, including after template edits. */
export function invoiceFields(invoice: Data): { key: string; label: string; value: string }[] {
  const template = JSON.parse(invoice.document_template ?? 'null')
  const values = JSON.parse(invoice.document_values ?? '{}') ?? {}
  return (template?.fields ?? []).map(({ key, label }: { key: string; label: string }) => ({
    key, label, value: typeof values[key] === 'string' ? values[key] : '',
  }))
}
