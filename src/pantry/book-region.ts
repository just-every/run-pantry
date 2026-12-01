import { STATES } from './states'

export const BOOK_CURRENCIES = ['USD', 'AUD'] as const
export const ADDRESS_REGIONS = {
  US: STATES,
  AU: ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA'],
}
export const TAX_PROFILES = {
  'us-sales-tax': 'US sales tax',
  'au-gst': 'Australian GST',
  none: 'No sales tax',
} as const
export const ENTITY_TYPES = {
  'sole-proprietorship': 'Sole proprietor / sole trader',
  'single-member-llc': 'Single-member LLC',
  'multi-member-llc': 'Multi-member LLC',
  's-corporation': 'S corporation',
  'c-corporation': 'C corporation',
  partnership: 'Partnership',
  company: 'Company',
  trust: 'Trust',
} as const

export const AUD_BOOKS_LIMITS = 'AUD books support manual bookkeeping and invoicing. Stripe, Plaid, Gusto, move-in, foreign currency worksheets and USD-specific exports require USD books.'
export const GST_LIMITS = 'Enter GST-exclusive rates and choose GST on taxable sales. Purchase GST, BAS filing, compliant Australian tax invoices and automated tax determination are outside this setup.'
