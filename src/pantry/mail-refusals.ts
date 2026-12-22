// What a refused customer email means and what to do next. The mail relay names
// each refusal; nothing was sent for any of them. An unknown name is shown as
// it came, never replaced by a guess.
export type Refusal = { code: string; reason: string; next: string; never: boolean }

const KNOWN: Record<string, Omit<Refusal, 'code'>> = {
  'business_mail_recipient_forbidden:outside_mail_off': { never: false, reason: 'The owner has not turned on mail to customers.',
    next: 'The invoice stays issued and unsent. Ask the owner to turn on mail to customers, then send it again.' },
  business_mail_recipient_opted_out: { never: true, reason: 'This person asked for no more mail.',
    next: 'Never write to this person again. Ask the owner to reach them another way.' },
  business_mail_recipient_did_not_ask: { never: true, reason: 'This person answered an earlier sign-in or order email with “I did not ask for this”.',
    next: 'Do not write to this person again. Ask the owner to check the customer’s billing email.' },
  business_mail_domain_unsigned: { never: false, reason: 'The company’s email domain is not ready to send mail.',
    next: 'The invoice stays issued and unsent. Ask the owner to finish the domain’s email set-up, then send it again.' },
  business_mail_reply_address_forbidden: { never: false, reason: 'The mail service does not accept the reply address.',
    next: 'Ask the owner to correct the reply address in the sending settings, then send it again.' },
}

/** Whose limit held a message back. Only a person's own limit leaves the company free to write to others. */
export const limitNext = (detail: string) => /:(person|opted_out)$/.test(detail)
  ? 'This person has had all the mail one day allows. Send it again tomorrow with a new idempotency_key. Other customers’ invoices can still go.'
  : 'Hold every other invoice too. Send them later with a new idempotency_key for each.'

/** Refusals that end mail to a person. Pantry does not ask the relay again. */
export const NEVER_AGAIN = Object.keys(KNOWN).filter(code => KNOWN[code].never)

export function mailRefusal(code: string): Refusal {
  if (Object.hasOwn(KNOWN, code)) return { code, ...KNOWN[code] }
  return { code, never: false, reason: code ? `The mail service refused it: ${code}.` : 'The mail service refused it without a reason.',
    next: 'Show the owner this code before you send it again.' }
}

/** A delivery's saved detail in words. Other details already are. */
export const refusalText = (detail: string) => Object.hasOwn(KNOWN, detail) ? `${KNOWN[detail].reason} ${KNOWN[detail].next}` : detail
