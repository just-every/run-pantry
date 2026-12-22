import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { Action, command, day, moneyText, Table, useShared, type D } from './kit'

const countText = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
const group = (g: D, noun: string) => g.count ? [`${countText(g.count, noun)} of ${moneyText(Math.abs(g.amount))}`] : []

const openEntry = (id: string, text: ReactNode) => <Link to="/app/reports" search={{ record: `entry:${id}` }}>{text}</Link>
const whose = (e: D) => [e.record === 'receipt' ? 'Receipt' : 'Refund', e.customer, e.invoices, e.reference].filter(Boolean).join(' · ')

/** An item that looks like an entry somebody recorded. Pantry waits for the answer and never guesses. */
function Lookalike({ item, separate, onDone }: { item: D; separate: string | null; onDone: () => Promise<void> }) {
  const can = useShared().state.actor.can.post, [feeIsSeparate, setFee] = useState(false)
  const decide = async (answer: D) => { await command('stripe.item-decide', { itemId: item.id, ...answer }); await onDone() }
  return <tr>
    <td className="nowrap">{day(item.date)}</td><td>{item.kind ?? item.type}<small className="sub block">{item.id}</small>{item.entryId && openEntry(item.entryId, `Booked as entry ${item.entryNumber}`)}</td><td className="fig">{moneyText(item.amount)}</td>
    <td>{item.lookalikes.map((e: D) => <div key={e.id}>{openEntry(e.id, <span>Entry {e.number} of {day(e.date)}</span>)}
      {e.record !== 'journal' && <small className="sub block">{whose(e)}</small>}
      {can && <> <Action run={() => decide({ sameAs: e.id, feeIsSeparate })}>Same money</Action></>}</div>)}
      {can && <>
        {separate && <Action run={() => decide({ separateFrom: item.lookalikes.map((e: D) => e.id) })}>{separate}</Action>}
        {item.fee > 0 && <label className="check"><input type="checkbox" checked={feeIsSeparate} onChange={e => setFee(e.target.checked)} /> A fee entry Pantry names belongs to something else</label>}
      </>}</td>
  </tr>
}

function Lookalikes({ items, separate, caption, onDone }: { items: D[]; separate: string | null; caption: string; onDone: () => Promise<void> }) {
  return <Table heads={['Date', 'Stripe item', 'Amount', 'Looks like']} figures={[2]} caption={caption}>
    {items.map((item: D) => <Lookalike key={item.id} item={item} separate={separate} onDone={onDone} />)}
  </Table>
}

/** Card sales without an invoice that no entry records yet. Nothing shows when there are none. */
export function WaitingSales({ value, onDone }: { value: D | null | undefined; onDone: () => Promise<void> }) {
  if (!value) return null
  const on = value.booking === 'on', alike = value.items.filter((i: D) => i.lookalikes.length)
  const parts = [...group(value.sales, 'card sale'), ...group(value.refunds, 'refund'), ...group(value.disputes, 'dispute')]
  return <div className="callout callout-warn" role="status">
    <strong>{parts.length ? 'Card sales are not in the books yet' : 'A Stripe item needs an answer'}</strong>
    {parts.length > 0 && <span>{parts.join(', ')} since {day(value.since)}. {on ? 'Each one waits for the reason shown below or under Clearing evidence.' : 'Choose where payouts land below. Pantry then books each one once, on its own date, with its fee.'} Pantry does not know the tax in these sales.</span>}
    {value.inLockedMonths > 0 && <span>{countText(value.inLockedMonths, 'item')} in a locked month. Reopen the month first.</span>}
    {value.otherCurrency > 0 && <span>{countText(value.otherCurrency, 'item')} in another currency cannot be booked here.</span>}
    {alike.length > 0 && <>
      <span>{on ? 'These look like entries somebody already recorded. Say what each one is.' : 'These look like entries somebody already recorded. Say which are the same money now. Pantry asks about the rest after you switch booking on.'}</span>
      <Lookalikes items={alike} separate={on ? 'None of these: book it' : null} caption="Card sales that may already be recorded" onDone={onDone} />
    </>}
  </div>
}

/** Money Pantry booked from Stripe that somebody then recorded as well. */
export function BookedTwice({ items, onDone }: { items: D[] | undefined; onDone: () => Promise<void> }) {
  if (!items?.length) return null
  return <div className="callout callout-warn" role="status">
    <strong>Card sales may be in the books twice</strong>
    <span>Pantry booked {items.length === 1 ? 'this item' : 'these items'} from Stripe, and somebody recorded an entry that looks the same. If it is the same money, Pantry keeps that entry and takes back its own.</span>
    <Lookalikes items={items} separate="Different money: keep both" caption="Card sales that may be recorded twice" onDone={onDone} />
  </div>
}

/** Accounts and a date an agent prepared. Only the owner's confirmation switches booking on. */
export function BookingProposal({ value, onDone }: { value: D | null | undefined; onDone: () => Promise<void> }) {
  const { state } = useShared()
  if (!value) return null
  const bank = state.bankAccounts.find((b: D) => b.id === value.bankAccountId), sales = state.accounts.find((a: D) => a.id === value.salesAccountId)
  const { proposedAt: _, ...choice } = value
  return <div className="callout" role="status"><strong>An agent proposes booking Stripe payouts</strong>
    <span>Payouts land in {bank?.name ?? 'an account you cannot see'}. Sales go to {sales ? `${sales.code} ${sales.name}` : 'an account you cannot see'}. Booking starts {day(value.from)}{value.leaveOutEarlier ? ' and leaves out earlier card sales' : ''}.</span>
    {state.actor.can.owner ? <Action tone="primary" run={async () => { await command('stripe.payouts', choice); await onDone() }}>Approve and book</Action> : <span>The owner decides.</span>}
  </div>
}
