// The name a customer reads beside the tax.
type Code = { tax_name?: string | null; country?: string | null; rate_milli_percent?: number | null }

/** Canada has one tax under two names: GST at 5%, and HST at the higher rate of a province that joined it. */
const printed = (c: Code) => c.country === 'CA' && c.tax_name === 'GST' && (c.rate_milli_percent ?? 0) > 5000 ? 'HST' : c.tax_name ?? 'Sales tax'

/** One name for the codes of a document: theirs when they agree, both Canadian ones together, and otherwise sales tax. */
export function taxNameOf(codes: Code[]) {
  const names = [...new Set(codes.map(printed))].sort()
  return names.length === 1 ? names[0]! : names.join('/') === 'GST/HST' ? 'GST/HST' : 'Sales tax'
}
