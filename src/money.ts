// The workspace currency: every amount Pantry stores is an integer count of cents (minor units) of the
// one currency the business chose at set-up (pt_entity.currency, USD until set). It is a label, not a
// conversion: Pantry never converts the books. The server loads it per request, Cron tick and email
// (loadHomeCurrency in pantry/settings.ts); the browser sets it from the books' state (ui/shell.tsx).
let code = 'USD', symbol = '$'

/** Two-decimal ISO 4217 codes a workspace can keep its books in; Pantry stores cents, so zero- and three-decimal currencies are refused. */
export function workspaceCurrency(value: string) {
  try {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: value })
    return /^[A-Z]{3}$/.test(value) && format.resolvedOptions().maximumFractionDigits === 2
  } catch { return false }
}

export const WORKSPACE_CURRENCIES = ['USD', 'AUD', 'CAD', 'EUR', 'GBP', 'NZD', 'SGD', 'HKD', 'CHF', 'ZAR', 'INR', 'MXN', 'BRL', 'SEK', 'NOK', 'DKK', 'PLN', 'PHP', 'MYR', 'AED']

/** The symbol shown before amounts: $ for USD, A$ for AUD, CA$ for CAD, £ for GBP, € for EUR. */
export function currencySymbol(value: string) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: value }).formatToParts(0).find(p => p.type === 'currency')?.value ?? value
}

export function setHomeCurrency(value: string | null | undefined) {
  code = value || 'USD'
  symbol = currencySymbol(code)
}

export const homeCurrency = () => code

/** Integer cents as the workspace currency: −A$1,234.56. `minus` is the sign character the caller shows. */
export function formatMoney(c: number, minus = '-') {
  const sign = c < 0 ? minus : '', abs = Math.abs(c)
  return `${sign}${symbol}${Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100).padStart(2, '0')}`
}
