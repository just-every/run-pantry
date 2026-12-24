// The words of a mail about an invoice. The mail itself and the page on which
// the owner approves it both read them here, so they cannot differ.
import { runtimeBindings, type Bindings } from '../auth.server'
import { ownerEmail } from './access'
import { longDay, requireThat, type Data } from './core'
import type { CustomerMoney } from './currency/own-invoice'
import type { issuedDocument } from './invoice-documents'
import { offeredMethods } from './stripe'

type Issued = Awaited<ReturnType<typeof issuedDocument>>

export function invoiceSubject(inv: Data, business: string, money: CustomerMoney) {
  requireThat(money.open !== null, 'What this invoice has open in its own currency is not known, so it cannot be sent', 409)
  return `Invoice ${inv.number} from ${business}: ${money.open === 0 ? 'paid' : `${money.text(money.open)} due ${longDay(inv.due_date)}`}`
}

/** The saved invoice shows its whole total, so the mail says what is left once a payment or credit is on it. */
export function invoiceLead(inv: Data, business: string, money: CustomerMoney) {
  if (money.open === 0) return `${business} has sent you invoice ${inv.number} for ${money.text(money.total)}. It is already paid, so there is nothing left to pay.`
  const left = money.open !== null && money.open < money.total ? ` ${money.text(money.open)} of it is left to pay.` : ''
  return `${business} has sent you invoice ${inv.number} for ${money.text(money.total)}, due ${longDay(inv.due_date)}.${left}`
}

/** Pantry's relay sender passes neither an attachment nor a reply address, so its message points to the page that
 *  holds the PDF and says where to write. */
export const mailRelayed = (env: Bindings) => String(runtimeBindings(env).MAIL_PROVIDER) === 'rer'

/** The whole text after its first paragraph, `lead`. `copy` says that a second PDF with what is left to pay goes along. */
export async function mailBody(env: Bindings, db: D1Database, inv: Data, { document: { business }, basis }: Pick<Issued, 'document' | 'basis'>, money: CustomerMoney, { lead, link, replyAddress, copy }: { lead: string; link: string; replyAddress: string; copy: boolean }) {
  const replyTo = replyAddress || await ownerEmail(db, env)
  const attached = basis === 'import' ? `The ${copy ? 'balance brought over is attached as a PDF, with a copy that shows what is left to pay' : 'open balance is attached as a PDF'}; the invoice you first received has the details.`
    : `The invoice is attached as a PDF${copy ? ', with a copy that shows what is left to pay' : ''}.`
  // A name like "Larch Lane Inc." already ends the sentence.
  const reach = `to reach ${business}${business.endsWith('.') ? '' : '.'}`
  const closing = mailRelayed(env) ? `Download the PDF from that page. Write to ${replyTo} ${reach}` : `${attached} Reply to this email ${reach}`
  // The page takes a payment only for a sale in book money, with card or bank payments set up.
  const online = !money.foreign && money.open !== 0 && (await offeredMethods(env, db, inv.customer_id)).some(method => method !== 'offline')
  return { replyTo, closing, text: `${lead}\n\nView the invoice${online ? ' and pay' : ''}: ${link}\n\n${closing}\n` }
}
