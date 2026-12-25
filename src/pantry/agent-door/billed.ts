// What an agent and its owner read when the work on an invoice may already be on another bill of the customer.
import { ToolRefusal } from '../../modules/agent-door/index.ts'
import type { OtherBill, OtherBills } from '../billed-before'
import { sum } from './owner-words'
import { id } from './tools'

export const separateFrom = { type: 'array', minItems: 1, maxItems: 500, uniqueItems: true, items: id, description: 'Only for more work under a reference that other bills already carry, such as the rest after a deposit or the next month: the ID of each of them, as the refusal named them. The owner reads that you said so' }

/** The owner’s page keeps fifty facts of a request, so a long purchase order names its latest bills and counts the rest. */
const SHOWN = 10

const words = (o: OtherBill, currency: string) => [o.date, sum(o.total, currency), o.status, o.credited && sum(o.credited, currency) + ' credited'].filter(Boolean).join(', ')

/** Stops the call until it names every bill that already carries the reference. */
export function namedAsOtherWork(others: OtherBill[], named: string[] | undefined, reference: string, currency: string) {
  if (others.every(o => named?.includes(o.id))) return
  throw new ToolRefusal('reference_billed', `${others.length === 1 ? 'Another bill of this customer already carries' : 'Other bills of this customer already carry'} the order or reference ${reference.trim()}.`, {
    next: `Nothing was added. ${others.map(o => `${o.number}, ID ${o.id}: ${words(o, currency)}`).join('; ')}. Read ${others.length === 1 ? 'it' : 'them'} before you decide. If this work is already billed there, do not bill it again: tell the owner. If it is other work, such as the rest after a deposit or another month under the same purchase order, send the same call with a new idempotency_key and separateFrom set to ${JSON.stringify(others.map(o => o.id))}.` })
}

/** The bills the call named, of those that do carry the reference. */
export const claimed = (others: OtherBill[], named: string[] | undefined) => others.filter(o => named?.includes(o.id)).map(o => o.id)

/** The same bills for the owner, each with its ID in the brackets a page lists under Record IDs. */
export function billedFacts({ sameReference, sameQuantityAndRate }: OtherBills, named: string[] | undefined, currency: string) {
  const line = (o: OtherBill) => `${o.number}, ${words(o, currency)} (${o.id})`, earlier = sameReference.length - SHOWN
  return [
    sameReference.length > 0 && (sameReference.every(o => named?.includes(o.id)) ? 'The agent says this is other work than what these bills with the same reference charge:' : 'Also billed under this order or reference:'),
    ...sameReference.slice(-SHOWN).map(line),
    earlier > 0 && `And ${earlier} earlier under this reference`,
    sameQuantityAndRate.length > 0 && 'Recent bill with the same quantity and rate. Check that it is not this work:',
    ...sameQuantityAndRate.map(line),
  ]
}
