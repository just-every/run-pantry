// The workspace currency: every amount Pantry stores is an integer count of cents (minor units) of the
// one currency the business chose at set-up (pt_entity.book_currency). Until then it is the currency the
// company was installed with, when one was given. It is a label, not a conversion: Pantry never converts
// the books. The native API, Cron and email load the display default via loadHomeCurrency. The browser
// sets it from the books' state (ui/shell.tsx).
let code = 'USD', symbol = '$', known = true

/** Two-decimal ISO 4217 codes a workspace can keep its books in. Pantry stores cents, so zero- and three-decimal currencies are not offered. */
export const WORKSPACE_CURRENCIES = ['USD', 'AUD', 'CAD', 'EUR', 'GBP', 'NZD', 'SGD', 'HKD', 'CHF', 'ZAR', 'INR', 'MXN', 'BRL', 'SEK', 'NOK', 'DKK', 'PLN', 'PHP', 'MYR', 'AED']
export const workspaceCurrency = (value: string) => WORKSPACE_CURRENCIES.includes(value)

/** The symbol shown before amounts: $ for USD, A$ for AUD, CA$ for CAD, £ for GBP, € for EUR, "CHF " where the symbol is the code. */
export function currencySymbol(value: string) {
  const symbol = new Intl.NumberFormat('en-US', { style: 'currency', currency: value }).formatToParts(0).find(p => p.type === 'currency')?.value ?? value
  return /^[A-Z]{3}$/.test(symbol) ? symbol + ' ' : symbol
}

export function setHomeCurrency(value: string | null | undefined) {
  code = value || 'USD'
  symbol = currencySymbol(code)
  known = !!value
}

export const homeCurrency = () => code
/** False while neither the books nor the installation name a currency. A screen then shows no amount. */
export const currencyKnown = () => known
/** A field for an amount, with the currency it is in when that is known. */
export const inHomeCurrency = (label: string) => known ? `${label} (${code})` : label

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Pantry keeps no country of its own, so the currency of the books says how a day is written: "Dec 23, 2026" where that is usual, "23 Dec 2026" everywhere else. */
export const writtenDay = (y: number, m: number, d: number, monthFirst = ['USD', 'CAD', 'PHP'].includes(code)) =>
  monthFirst ? `${MONTHS[m - 1]} ${d}, ${y}` : `${d} ${MONTHS[m - 1]} ${y}`

/** Keep one book's formatting across awaits without reading or changing the display default. */
export function moneyForCurrency(currency: string) {
  const prefix = currencySymbol(currency)
  return (c: number) => formatCents(c, prefix, '-')
}

/** Integer cents as the workspace currency: −A$1,234.56. `minus` is the sign character the caller shows. */
export function formatMoney(c: number, minus = '-') {
  return formatCents(c, symbol, minus)
}

function formatCents(c: number, symbol: string, minus: string) {
  const sign = c < 0 ? minus : '', abs = Math.abs(c)
  return `${sign}${symbol}${Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100).padStart(2, '0')}`
}
