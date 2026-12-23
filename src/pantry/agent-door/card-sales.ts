import { monthBounds, requireThat, type Data } from '../core'
import { one } from '../db'
import { bookingProposal, proposeBooking } from '../payouts'
import { stripeSettings } from '../stripe'
import { cardSaleCommands } from '../stripe-clearing/decide'
import { bookedTwice } from '../stripe-clearing/lookalikes'
import { waitingItems, waitingSales } from '../stripe-clearing/waiting'
import { entryLines } from './owner-words'
import { day, id, month, readTool, schema, writeTool, type Dispatch, type NextStep } from './tools'

const TAX = 'Unknown. Pantry does not know the tax in a payment link sale unless Stripe says so. Ask the owner or accountant before treating it as none.'

/** What to do about waiting sales, in the tools' own names. */
const nextStep = (w: Data, proposal: Data | null) => w.booking === 'on'
  ? 'Read each reason with pantry.card_sales.inspect. Answer the ones with lookalikes with pantry.card_sales.decide.'
  : proposal ? 'Your proposal waits for the owner. Ask them to approve it under Settings, Online payments (Stripe). Never type these sales in as journals.'
  : 'Read them with pantry.card_sales.inspect. Propose the accounts and date with pantry.card_sales.propose, and the owner approves. Never type these sales in as journals.'

const summary = (w: Data, proposal: Data | null) => ({ booking: w.booking, since: w.since, sales: w.sales, refunds: w.refunds, disputes: w.disputes,
  ...(w.inLockedMonths ? { inLockedMonths: w.inLockedMonths } : {}), ...(w.otherCurrency ? { otherCurrency: w.otherCurrency } : {}),
  ...(w.readError ? { readError: w.readError } : {}), next: nextStep(w, proposal) })

/** For the first reads of the day. A company with nothing to do gets no field at all. */
export async function cardSalesNotice(db: D1Database, amounts = true, period?: { start: string; end: string }): Promise<Data> {
  const w = await waitingSales(db, period), twice = await bookedTwice(db, period)
  const notice: Data | null = w && summary(w, await bookingProposal(db))
  if (notice && !amounts) for (const kind of ['sales', 'refunds', 'disputes']) notice[kind] = notice[kind].count
  return { ...(notice ? { cardSalesNotInBooks: notice } : {}),
    ...(twice.length ? { cardSalesBookedTwice: { count: twice.length, since: twice[0].date, ...(amounts ? { amount: twice.reduce((n, i) => n + i.amount, 0) } : {}),
      next: 'Pantry booked these from Stripe and somebody recorded entries that look the same. Compare them in bookedTwice of pantry.card_sales.inspect and answer each with pantry.card_sales.decide.' } } : {}) }
}

/** Names stay in Pantry. The customer's ID, invoice and reference are enough to compare. */
const compared = (entries: Data[]) => entries.map(({ id, number, date, amount, record, customer_id, invoices, reference }) =>
  ({ id, number, date, amount, record, ...(record === 'journal' ? {} : { customerId: customer_id, ...(invoices ? { invoices } : {}), ...(reference ? { reference } : {}) }) }))

const steps: NextStep[] = [
  [/^Connect Stripe first/, 'The owner connects Stripe under Online payments in Pantry.'],
  [/^Choose the bank account Stripe pays out to/, 'Use a bank account ID from pantry.books.inspect that receives the payouts. The Stripe balance account itself cannot.'],
  [/^Choose an income account/, 'Use an active account ID of type income from pantry.books.inspect.'],
  [/^Card sales not in the books start/, 'Read since with pantry.card_sales.inspect and use that date or an earlier one. Set leaveOutEarlier only when the owner says earlier sales stay out of the books.'],
  [/^The opening balances already count/, 'Use firstDayInPantry from pantry.move_in.inspect, or a later date.'],
  [/^Choose where Stripe payouts land first/, 'Booking is off, so only sameAs can be answered now. Propose the accounts and date with pantry.card_sales.propose, and decide this one after the owner approves.'],
  [/^Give either/, 'Send sameAs with one journal ID, or separateFrom with every lookalike ID. Not both.'],
  [/^Stripe item is already booked/, 'Nothing to decide. If an earlier answer was wrong, a person reverses its correction entry in Books first. A sale booked twice is put right by reversing the typed entry with pantry.journal.reverse.'],
  [/^Stripe item is outside/, 'Read its reason with pantry.card_sales.inspect. The owner can choose an earlier start date.'],
  [/^That entry does not look like/, 'Use a journal ID from this item’s lookalikes in pantry.card_sales.inspect. If one journal covers several sales, reverse it with pantry.journal.reverse and let Pantry book each sale.'],
  [/^The fee may be typed on its own/, 'Find the typed fee entry near this date. If it is this sale’s fee, reverse it with pantry.journal.reverse and decide again. If not, decide again with feeIsSeparate true.'],
  [/^Another entry looks the same/, 'Read the lookalikes again with pantry.card_sales.inspect and name every one in separateFrom, or name the right one in sameAs.'],
  [/^This receipt is for a different amount/, 'Reverse the receipt with pantry.receipt.reverse and record the full amount the customer paid, before Stripe’s fee, with pantry.receipt.record. Then decide again with the new journal ID.'],
  [/^This entry (has no sale|cannot stand)/, 'Reverse the typed entry with pantry.journal.reverse. Pantry then books the item itself.'],
]

export function cardSalesTools(dispatch: Dispatch) {
  return [
    readTool({
      name: 'card_sales.inspect', scope: 'card-sales:read', clause: 'PAN-19', title: 'Inspect card sales not in the books',
      description: 'List Stripe card sales, refunds and disputes without a Pantry invoice that no entry records yet: how many, for how much and since when. Amounts are minor units. booking is off until the owner approves the accounts and date, and proposal is what waits for them. lookalikes names journals, invoice receipts and refunds somebody recorded that may be the same money. bookedTwice lists items Pantry did book that such an entry repeats. Leave out period for everything.',
      input: schema({ period: month }, []),
    }, async (b, { db }) => {
      const period = b.period ? monthBounds(b.period) : undefined
      const w = await waitingItems(db, period), s = await stripeSettings(db), proposal = await bookingProposal(db)
      const twice = (await bookedTwice(db, period)).map(i => ({ ...i, lookalikes: compared(i.lookalikes) })), also = twice.length ? { bookedTwice: twice } : {}
      if (!w) return { count: Math.max(1, twice.length), result: { connected: !!s, booking: s?.payout_bank_account_id ? 'on' : 'off', readAt: s?.payouts_synced_at ?? null, readError: s?.payouts_error || null, proposal, items: [], ...also } }
      return { count: w.items.length + twice.length, result: { connected: true, ...summary(w, proposal), fees: w.fees, currency: 'USD', unit: 'minor', tax: TAX, readAt: w.readAt, proposal,
        ...(w.booking === 'on' ? { from: w.from } : {}),
        items: w.items.map(({ reason, ...i }: Data) => ({ ...i, ...(reason ? { reason } : {}), lookalikes: compared(i.lookalikes) })), ...also } }
    }),
    writeTool(dispatch, {
      name: 'card_sales.propose', scope: 'card-sales:propose', clause: 'PAN-19', title: 'Propose booking Stripe card sales',
      description: 'Propose the bank account Stripe pays into, the income account and the start date. The owner confirms them under Online payments, or in /agents when company policy holds this call. Pantry then books every Stripe sale, refund, dispute, fee and payout from that date once, on its own date, and keeps doing so. Use since from pantry.card_sales.inspect as the date, or after a move from another system firstDayInPantry from pantry.move_in.inspect.Moves no money.',
      input: schema({ bankAccountId: id, salesAccountId: id, from: day,
        leaveOutEarlier: { type: 'boolean', description: 'Only when the owner says earlier card sales stay out. They stay listed and keep months from closing.' } }, ['bankAccountId', 'salesAccountId', 'from']),
      command: proposeBooking, steps, receipt: ({ booking }) => booking === 'on'
        ? { booking, next: 'The owner approved. Read what still waits with pantry.card_sales.inspect and answer each item that has lookalikes.' }
        : { booking, status: 'waiting-for-owner', next: 'Nothing is booked yet. Ask the owner to confirm this under Settings, Online payments (Stripe).' },
      async inspect(db, b) {
        const s = await stripeSettings(db)
        requireThat(s, 'Connect Stripe first', 409)
        const bank = await one(db, 'SELECT id, name, number_last4 FROM pt_bank_accounts WHERE id=?', b.bankAccountId)
        requireThat(bank && bank.id !== s.bank_account_id, 'Choose the bank account Stripe pays out to')
        const sales = await one(db, "SELECT id, code, name FROM pt_accounts WHERE id=? AND active=1 AND type='income'", b.salesAccountId)
        requireThat(sales, 'Choose an income account for sales through Stripe')
        return { count: 1, source: [s.account_id, s.revision, bank, sales],
          description: `Book Stripe card sales dated ${b.from} or later`, facts: ['With their refunds, disputes, fees and payouts', `Payouts land in ${bank.name} …${bank.number_last4}`, `Sales go to ${sales.code} ${sales.name}`,
            'The tax in these sales is unknown', b.leaveOutEarlier && `Card sales before ${b.from} stay out of the books`] }
      },
    }),
    writeTool(dispatch, {
      name: 'card_sales.decide', scope: 'card-sales:decide', clause: 'PAN-19', title: 'Say which entry records a card sale',
      description: 'For one item with lookalikes in pantry.card_sales.inspect, waiting or in bookedTwice. sameAs: that journal, receipt or refund records the same money. It stays, Pantry adds only what it leaves out, such as the fee, and takes back its own entry if it had booked one. A refund recorded against that receipt then follows by itself. separateFrom: every lookalike is other money, so both stand and a waiting item is booked. An entry for money arriving in the bank usually stands for the payout, not a sale. Compare date, amount, customer, invoice, reference and memo first. Ask the owner when unsure.',
      input: schema({ itemId: id, sameAs: id, separateFrom: { type: 'array', minItems: 1, items: id },
        feeIsSeparate: { type: 'boolean', description: 'Only after a refusal: the fee entry it found belongs to something else.' } }, ['itemId']),
      financial: true, command: cardSaleCommands['stripe.item-decide'], steps,
      receipt: ({ id, status, entryId, correctionId }) => ({ id, status, entryId, correctionId }),
      async inspect(db, b) {
        const item = await one(db, 'SELECT i.id, i.type, i.event_date, i.amount_cents, i.fee_cents, i.entry_id FROM pt_stripe_clearing_items i JOIN pt_stripe s ON s.id=1 AND s.account_id=i.account_id WHERE i.id=?', b.itemId)
        requireThat(item, 'Stripe item not found', 404)
        return { count: 1, value: Math.abs(item.amount_cents), source: item,
          description: `Settle a Stripe ${String(item.type).replaceAll('_', ' ')} of ${item.event_date}`, sumLabel: 'At Stripe',
          facts: [b.sameAs ? 'Pantry treats it as the same money as this entry' : 'Pantry treats it as other money than each entry here', ...await entryLines(db, b.sameAs ? [b.sameAs] : b.separateFrom ?? []),
            b.feeIsSeparate && 'The fee entry Pantry found belongs to something else', 'Stripe ID: ' + item.id] }
      },
    }),
  ]
}
