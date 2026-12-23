// Which moved-in items the cash basis can count, what the others lack, and what
// each payment on them waits for. For the Move in page and for an agent.
import { requireThat, type Data } from '../core'
import { all } from '../db'
import { months } from './commands'
import { sum } from './lines'
import { bookFacts, daysToDecide, lacks, openingItems, type Facts, type OpeningItem } from './standing'
import { splits } from './store'

/** What the old General Ledger says about these documents, by their number and date. QuickBooks prints accounts and tax there, never a tax code. */
async function oldLedger(db: D1Database, items: OpeningItem[], f: Facts) {
  const found = new Map<string, Data[]>()
  if (!items.length) return found
  const names = new Map([...f.accounts.values()].map(a => [a.name.toLowerCase(), a]))
  const rows = await all(db, `SELECT h.* FROM pt_history_lines h JOIN (SELECT value->>'number' AS number, value->>'date' AS day FROM json_each(?)) i ON i.number = h.num AND i.day = h.txn_date ORDER BY h.source_row`, JSON.stringify(items.map(({ number, date }) => ({ number, date }))))
  for (const item of items) {
    const lines = rows.filter(r => r.num === item.number && r.txn_date === item.date).flatMap(r => {
      const account = names.get(String(r.account).toLowerCase())
      return account && !['receivable', 'payable', 'bank'].includes(account.subtype) ? [{ account: r.account, accountId: account.id, isTax: account.subtype === 'tax', amount: r.amount_cents, type: r.txn_type, name: r.name, memo: r.memo }] : []
    })
    if (lines.length) found.set(`${item.kind}:${item.id}`, lines)
  }
  return found
}

export async function openingSplits(db: D1Database, only: { state?: string; kind?: string; id?: string } = {}) {
  requireThat(!only.state || ['counts', 'lacking', 'owner'].includes(only.state), 'state is counts, lacking or owner')
  const f = await bookFacts(db), held = await splits(db), items = await openingItems(db), openingLocked = !!f.cutoverDate && f.locked(f.cutoverDate)
  const shown = items.map(item => {
    const s = held.get(`${item.kind}:${item.id}`), counts = !!s?.counts && s.open === item.open, missing = counts ? [] : lacks(item, s, f), days = counts ? [] : daysToDecide(item, f)
    const state = counts ? 'counts' as const : missing.length ? 'lacking' as const : 'owner' as const
    if (state === 'owner') {
      const moved = days.filter(d => d !== f.cutoverDate)
      missing.push({ what: 'owner', why: [moved.length || !openingLocked ? `Money already moved in ${months(moved) || 'an earlier month'}. The owner or accountant chooses whether it counts there or from a later day.` : '',
        openingLocked ? `The books are locked from ${f.cutoverDate} on, and counting this item changes their cash-basis balances from that day. The owner or accountant decides. Leave it waiting to keep the locked figures.` : ''].filter(Boolean).join(' ') })
    }
    const { memo, foreign_currency, foreign_open, settled, ...own } = item
    return { ...own, state, ...(foreign_currency ? { currency: foreign_currency, openInCurrency: foreign_open } : {}), oldBooks: memo, ...(s ? { lines: s.lines.map(l => ({ ...l, account: f.accounts.get(l.accountId ?? '')?.name ?? null })), linesTotal: sum(s.lines), evidence: s.evidence, recordedBy: s.recordedBy, earlierReturns: s.earlierReturns, countsFrom: s.countsFrom } : {}), missing,
      settled: settled.map(({ id: _allocation, ...x }) => ({ ...x, ...(f.locked(x.date) ? { monthLocked: true } : {}), ...(f.filed(x.date) ? { returnFiled: f.filed(x.date)!.filed_on } : {}),
        ...(counts ? { countsOn: s!.countsFrom && s!.countsFrom > x.date ? s!.countsFrom : x.date } : { waitsFor: missing.map(m => m.what) }) })) }
  })
  const listed = shown.filter(i => (!only.state || i.state === only.state) && (!only.kind || i.kind === only.kind) && (!only.id || i.id === only.id)), ledger = await oldLedger(db, items.filter(i => listed.some(l => l.id === i.id && !l.lines)), f)
  const names = new Map<string, { name: string; lines: number; net: number; tax: number; on: Set<string> }>()
  for (const i of shown) if (i.state === 'lacking') for (const l of i.lines ?? []) if (l.taxCode === null) {
    const n = names.get(l.taxName.toLowerCase()) ?? { name: l.taxName, lines: 0, net: 0, tax: 0, on: new Set<string>() }
    n.lines++; n.net += Math.abs(l.net); n.tax += Math.abs(l.tax); n.on.add(i.kind === 'invoice' ? 'sales' : 'purchases'); names.set(l.taxName.toLowerCase(), n)
  }
  const count = (state: string) => shown.filter(i => i.state === state).length
  return { taxMethod: f.taxMethod, needed: f.taxMethod !== 'accrual' && count('counts') < shown.length, lastDayInOldBooks: f.cutoverDate, openingLocked, today: f.today, counts: { all: shown.length, counting: count('counts'), lacking: count('lacking'), waitingForOwner: count('owner') },
    oldTaxNames: [...names.values()].map(n => ({ ...n, on: [...n.on] })), items: listed.map(i => { const old = ledger.get(`${i.kind}:${i.id}`); return old ? { ...i, oldLedger: old } : i }) }
}
