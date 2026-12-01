import { requireThat } from './core'
import { entity } from './entity'

const USD_COMMAND = /^(stripe\.|autopay\.|terminal\.|feed\.|gusto\.|move-in\.|currency\.|receipt[.-]|check\.|budget\.|report-schedule\.|report-recipient\.|statement\.send$|estimate\.sibling-)/
const USD_PATH = /^(stripe|autopay|terminal|bank\/feeds|feeds?|gusto|move-in|currency|receipts|checks|budgets|custom-reports|management-packages|report-delivery|portability)(\/|$)|^reports\/.*(?:\/export|\.(?:csv|pdf|xlsx))$|^package\/[^/]+\/(?:export|accountant-package\.zip)$/
const US_TAX_COMMAND = /^(nexus\.|exemption\.|tax-code\.early-treatment$)/
const US_TAX_PATH = /^(sales-tax\/nexus|exemptions)(\/|$)/
const US_FORM_COMMAND = /^(w9\.|contractor\.|tax-reminders\.|tax\.deadline$|asset\.tax-election$)/
const US_FORM_PATH = /^(reports\/contractors|(?:missing|vendor)-w9|tax-reminders|tax-readiness)(\/|$)/

/** Keep USD providers and tax-specific doors from interpreting an AUD ledger. */
export async function assertRegionalSupport(db: D1Database, path: string, operation?: string) {
  const door = path.replace(/^\/api\/pantry\//, '')
  const usd = operation ? USD_COMMAND.test(operation) : USD_PATH.test(door)
  const usTax = operation ? US_TAX_COMMAND.test(operation) : US_TAX_PATH.test(door)
  const usForm = operation ? US_FORM_COMMAND.test(operation) : US_FORM_PATH.test(door)
  if (!usd && !usTax && !usForm) return
  const business = await entity(db)
  requireThat(!usd || business?.currency !== 'AUD', 'This feature requires USD books', 409)
  requireThat(!usTax || !business || business.tax_profile === 'us-sales-tax', 'This feature requires the US sales tax profile', 409)
  requireThat(!usForm || !business || (business.address_country === 'US' && business.currency === 'USD'), 'US tax forms require a US business address and USD books', 409)
}
