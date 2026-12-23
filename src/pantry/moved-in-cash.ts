// Invoices, bills and credits moved in open are one amount until someone says
// what they are made of (opening-splits/). Until then their income, costs and
// tax stay in the opening balances on both bases, so money that settles them is
// money a cash profit and a tax figure do not count. The reports say how much.
import { openingItems, type Settled } from './opening-splits/standing'
import { counted } from './opening-splits/store'

type MovedInSettlement = { kind: string; id: string; number: string; party: string; date: string; amount: number; how: 'payment' | 'credit' | 'refund' }
const HOW: Partial<Record<Settled['how'], MovedInSettlement['how']>> = { payment: 'payment', 'payment-reversed': 'payment', credit: 'credit', 'credit-reversed': 'credit', refund: 'refund' }

/** What settled uncounted moved-in items in these dates, by document and day, a reversal taking its payment back on its own day; null when there is nothing.
 *  A bad debt is left out: no money moved and no tax is owed on it. */
export async function movedInPayments(db: D1Database, from: string, to: string, sides = ['sales', 'purchases']) {
  const counts = await counted(db), rows = new Map<string, MovedInSettlement>(), credits = new Map<string, number>()
  for (const item of await openingItems(db)) {
    if (counts.has(`${item.kind}:${item.id}`) || !sides.includes(item.kind === 'invoice' ? 'sales' : 'purchases')) continue
    for (const s of item.settled) {
      const how = HOW[s.how]
      if (!how || s.date < from || s.date > to) continue
      const key = [item.id, s.date, how].join('|'), row = rows.get(key) ?? { kind: item.kind, id: item.id, number: item.number, party: item.party, date: s.date, amount: 0, how }
      row.amount += s.amount; rows.set(key, row)
      // Both sides of a credit can be moved-in items. It is still one credit.
      if (how === 'credit') credits.set(`${s.id}|${s.how}`, s.amount)
    }
  }
  const items = [...rows.values()].filter(x => x.amount !== 0).sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number))
  const total = (kind: string) => items.filter(x => x.kind === kind && x.how === 'payment').reduce((n, x) => n + x.amount, 0)
  return items.length ? { received: total('invoice'), paid: total('bill'), creditsUsed: [...credits.values()].reduce((n, x) => n + x, 0), refunded: items.filter(x => x.how === 'refund').reduce((n, x) => n + x.amount, 0), items } : null
}

/** The two totals alone, for a cash profit. */
export async function movedInCash(db: D1Database, from: string, to: string): Promise<{ received: number; paid: number } | null> {
  const moved = await movedInPayments(db, from, to)
  return moved && (moved.received || moved.paid) ? { received: moved.received, paid: moved.paid } : null
}

/** The lines a downloaded profit and loss ends with. */
export const movedInLines = (m?: { received: number; paid: number } | null): [string, number][] => m ? [['Not counted above: received on invoices from before the move', m.received], ['Not counted above: paid on bills from before the move', m.paid]] : []
