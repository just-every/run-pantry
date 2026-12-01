import { scale } from './core'

export const ADDRESS_TAX = 'address'
export const JURISDICTIONS = ['state', 'county', 'city', 'district'] as const
export type Jurisdiction = { kind: typeof JURISDICTIONS[number]; name: string; rateMilliPercent: number }
export type JurisdictionTax = Jurisdiction & { taxCents: number }
export type TaxAddress = { source: 'service' | 'ship-to'; street: string; city: string; state: string; postalCode: string }

export const addressKey = (value: string) => value.trim().replace(/\s+/g, ' ').toUpperCase()
export const postalKey = (value: string) => /^\d{5}(?:-\d{4})?$/.test(value.trim()) ? value.trim().slice(0, 5) : ''

export function addressMatches<T extends Record<string, unknown>>(address: TaxAddress | null, codes: T[]) {
  if (!address?.street.trim() || !address.city.trim() || !address.state || !postalKey(address.postalCode)) return []
  const city = addressKey(address.city), street = addressKey(address.street), postal = postalKey(address.postalCode)
  return codes.filter(code => code.state === address.state && code.address_city === city && code.address_postal === postal
    && (!code.address_street || code.address_street === street))
}

export function jurisdictionAmounts(amount: number, jurisdictions: Jurisdiction[]): JurisdictionTax[] {
  return jurisdictions.map(part => ({
    ...part, taxCents: scale(amount, part.rateMilliPercent, 100000),
  }))
}

export function taxAmount(amount: number, rate: number, jurisdictions?: Jurisdiction[] | null) {
  return jurisdictions
    ? jurisdictionAmounts(amount, jurisdictions).reduce((total, part) => total + part.taxCents, 0)
    : scale(amount, rate, 100000)
}
