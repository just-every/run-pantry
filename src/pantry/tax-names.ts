// The name a customer reads beside the tax.
type Code = { tax_name?: string | null; country?: string | null; rate_milli_percent?: number | null }

/** Canada has one tax under two names: GST at 5%, and HST at the higher rate of a province that joined it. */
const printed = (c: Code) => c.country === 'CA' && c.tax_name === 'GST' && (c.rate_milli_percent ?? 0) > 5000 ? 'HST' : c.tax_name ?? 'Sales tax'

/** The rate beside that name, when the codes that charge the tax agree on one: a customer who reclaims it needs to see it. */
export function taxRateOf(codes: Code[]) {
  const rates = [...new Set(codes.map(c => c.rate_milli_percent ?? 0).filter(Boolean))]
  return codes.every(c => c.tax_name) && rates.length === 1 ? ` ${rates[0]! / 1000}%` : ''
}

/** One name for the codes of a document: theirs when they agree, both Canadian ones together, and otherwise sales tax. */
export function taxNameOf(codes: Code[]) {
  const names = [...new Set(codes.map(printed))].sort()
  return names.length === 1 ? names[0]! : names.join('/') === 'GST/HST' ? 'GST/HST' : 'Sales tax'
}
