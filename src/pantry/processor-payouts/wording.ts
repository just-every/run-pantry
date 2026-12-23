// How a bank line says that a card processor paid out, or took money back.
import type { Data } from '../core'
import { all } from '../db'
import { namesContact, type Own } from '../transfers'

const SAYS = /\bpay-?outs?\b/i
const NEVER = 'Never enter it as a sale, a cost or a customer’s payment.'

/** Reads a line against Stripe and every processor these books already hold a payout of. Null when the line is something else. */
export async function payoutReader(db: D1Database, own: Own) {
  const held = await all(db, "SELECT substr(account_id, 9) AS name FROM pt_stripe_clearing_snapshot WHERE account_id LIKE 'payouts:%'")
  const processors = new Set(['stripe', ...held.map(r => String(r.name).toLowerCase())])
  const processorIn = (text: string) => [...processors].find(p => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `.includes(` ${p.replace(/[^a-z0-9]+/g, ' ')} `))
  const others = { ...own, others: own.others.filter(name => !processorIn(name)) }
  return (line: Data): { why: string; next: string } | null => {
    const said = `${line.description} ${line.payee ?? ''} ${line.reference}`, processor = processorIn(said), into = line.amount_cents > 0
    if (namesContact(line, others) || !(SAYS.test(said) || into && processor) || !into && !processor) return null
    const list = 'Record it with pantry.payout.record, from the processor’s own list of the payments, refunds and fees inside it. Ask the owner for that list when you do not have it. The call also matches this line.'
    if (!into) return { why: 'A card processor took back more than it paid out, and no such payout is recorded yet.', next: `${list} The payout’s amount is negative. ${NEVER}` }
    return processor ? { why: 'It looks like a payout of card payments, and no such payout is recorded yet.', next: `${list} ${NEVER}` }
      : { why: 'It says payout but names no card processor these books know.', next: `If it is a card processor’s: ${list} ${NEVER} Ask the owner when it can be something else, such as an insurer’s payout.` }
  }
}
