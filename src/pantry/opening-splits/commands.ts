// Saying what a moved-in item is made of, and deciding from when it counts.
import { authority, who } from '../access'
import type { Command, Context } from '../context'
import { date, list, now, requireThat, text, uid, type Data } from '../core'
import { assertOpen, audit, changed, one, q, run, type Sql } from '../db'
import { fits, givenLines, toOpen } from './lines'
import { bookFacts, daysToDecide, lacks, openingItems, type Facts, type OpeningItem } from './standing'
import { splits, type EarlierReturns, type ItemKind, type Split, type SplitLine } from './store'

const key = (x: { kind: string; id: string }) => `${x.kind}:${x.id}`
const decides = (c: Context) => c.actor.kind === 'person' && ['owner', 'accountant'].includes(c.actor.role)
export type NewSplit = { kind: ItemKind; id: string; open: number; lines: SplitLine[]; evidence: string; earlierReturns: EarlierReturns | null; waitsForOwner: boolean; countsFrom: string | null; counts: boolean; prior: string | null }

/** Saves a set of splits in few statements. Each one that replaces another names the one it read. */
export function saveSplits(rows: NewSplit[], by: string): Sql[] {
  const out: Sql[] = [], at = now()
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100)
    out.push(q(`INSERT INTO pt_opening_splits (item_kind, item_id, open_cents, lines, evidence, earlier_returns, waits_for_owner, counts_from, counts, recorded_by, recorded_at, revision)
      SELECT v->>'kind', v->>'id', v->>'open', v->'lines', v->>'evidence', v->>'earlierReturns', v->>'waitsForOwner', v->>'countsFrom', v->>'counts', ?, ?, v->>'revision' FROM (SELECT value AS v FROM json_each(?)) WHERE true
      ON CONFLICT(item_kind, item_id) DO UPDATE SET open_cents = excluded.open_cents, lines = excluded.lines, evidence = excluded.evidence, earlier_returns = excluded.earlier_returns, waits_for_owner = excluded.waits_for_owner,
        counts_from = excluded.counts_from, counts = excluded.counts, recorded_by = excluded.recorded_by, recorded_at = excluded.recorded_at, revision = excluded.revision
      WHERE pt_opening_splits.revision = (SELECT value->>'prior' FROM json_each(?) WHERE value->>'kind' = excluded.item_kind AND value->>'id' = excluded.item_id)`,
      by, at, JSON.stringify(part.map(r => ({ ...r, revision: uid() }))), JSON.stringify(part.map(({ kind, id, prior }) => ({ kind, id, prior })))), changed(part.length))
  }
  return out
}

/** An undone import takes the splits of the items it removed with it. */
export const forgetSplits = q('DELETE FROM pt_opening_splits WHERE item_id NOT IN (SELECT id FROM pt_invoices UNION ALL SELECT id FROM pt_bills UNION ALL SELECT id FROM pt_vendor_credits)')

const cutoverId = async (db: D1Database) => {
  const cut = await one(db, 'SELECT id FROM pt_cutovers ORDER BY cutover_date DESC, id LIMIT 1')
  requireThat(cut, 'No books have moved in', 409)
  return cut.id as string
}
const named = (item: OpeningItem) => ({ kind: item.kind, id: item.id, number: item.number })

const save: Command = { need: 'record', async run(c, b) {
  const cut = await cutoverId(c.db), items = new Map((await openingItems(c.db)).map(i => [key(i), i])), held = await splits(c.db), f = await bookFacts(c.db)
  const given = b.items === undefined ? [] : list<Data>(b.items, 'items', 200), names = b.taxNames === undefined ? [] : list<Data>(b.taxNames, 'taxNames', 100)
  requireThat(b.earlierReturns === undefined || ['when-paid', 'when-invoiced'].includes(b.earlierReturns), 'earlierReturns is when-paid or when-invoiced')
  requireThat(given.length || names.length || b.earlierReturns, 'Give the lines of an item, the codes for the old tax names, or what the earlier tax returns counted')
  const evidence = given.some(x => x.lines?.length) ? text(b.evidence, 'evidence, which says where these lines come from,', 1000) : ''
  const codes = new Map(names.map(n => {
    const name = text(n.name, 'Old tax name', 100), code = text(n.taxCode, `Tax code for ${name}`)
    requireThat(code === 'none' || f.codes.has(code), `Tax code ${code} is not in Pantry`)
    return [name.toLowerCase(), code]
  }))
  const lines = new Map<string, SplitLine[]>()
  for (const g of given) {
    const item = items.get(key(g as OpeningItem))
    requireThat(item, `${g.kind} ${g.id} did not move in open`, 404)
    requireThat(!lines.has(key(item)), `${item.number} is given twice`)
    requireThat(Array.isArray(g.lines) && g.lines.length <= 200, `${item.number}: lines is a list of up to 200`)
    // No lines takes the earlier ones back.
    lines.set(key(item), g.lines.length ? toOpen(item, givenLines(item.kind, item.number, g.lines, f.accounts, f.codes)) : [])
  }
  const rows: NewSplit[] = [], removed: Split[] = [], replaced: Split[] = [], touched: { item: OpeningItem; days: string[]; waits: boolean }[] = []
  for (const [k, item] of items) {
    const prior = held.get(k), own = lines.get(k)
    // Tax names and the earlier returns complete items that do not count yet. They never reach into one that does.
    if (!own && (!prior || prior.counts || prior.open !== item.open)) continue
    const days = daysToDecide(item, f)
    if (own && prior?.counts && days.length) requireThat(decides(c), `${item.number} already counts in ${months(days)}. The owner or accountant changes its lines on the Move in page`, 409)
    if (own && prior) replaced.push(prior)
    if (own && !own.length) { if (prior) removed.push(prior); continue }
    const next = (own ?? prior!.lines).map((l, i) => {
      const line = l.taxCode === null && codes.has(l.taxName.toLowerCase()) ? { ...l, taxCode: codes.get(l.taxName.toLowerCase())! } : l
      if (line !== l) fits(item.kind, line, f.codes, `${item.number}, line ${i + 1}`)
      return line
    })
    const split = { open: item.open, lines: next, earlierReturns: (b.earlierReturns ?? prior?.earlierReturns ?? null) as EarlierReturns | null }
    // An owner who corrects an item that already counts keeps the day they chose for it.
    const waits = days.length > 0 && !prior?.counts
    rows.push({ kind: item.kind, id: item.id, ...split, evidence: own ? evidence : prior!.evidence, waitsForOwner: waits, countsFrom: prior?.counts ? prior.countsFrom : null, counts: !waits && !lacks(item, split, f).length, prior: prior?.revision ?? null })
    if (days.length) touched.push({ item, days, waits })
  }
  requireThat(rows.length || removed.length, 'No item is waiting for this. Every moved-in item with lines already counts, or has none yet', 409)
  await run(c.db, [authority(c.actor, 'record'), ...saveSplits(rows, c.actor.email),
    ...removed.flatMap(s => [q('DELETE FROM pt_opening_splits WHERE item_kind = ? AND item_id = ? AND revision = ?', s.kind, s.id, s.revision), changed()]),
    audit(who(c.actor), 'move-in.split', 'cutover', cut, { items: rows.map(r => named(items.get(key(r))!)), removed: removed.map(({ kind, id }) => ({ kind, id })), before: replaced, after: rows.filter(r => lines.has(key(r))), taxNames: Object.fromEntries(codes), earlierReturns: b.earlierReturns ?? null, evidence })])
  return { saved: rows.length, removed: removed.length, counting: rows.filter(r => r.counts).length, waitingForOwner: rows.filter(r => r.waitsForOwner).length,
    lacking: rows.flatMap(r => { const item = items.get(key(r))!, missing = lacks(item, r, f); return missing.length ? [{ ...named(item), missing }] : [] }),
    touches: touched.map(t => ({ ...named(t.item), days: t.days, waitsForOwner: t.waits })), balances: balances(f) }
} }
const balances = (f: Facts) => `Cash-basis balances from ${f.cutoverDate} on leave an item that counts out until it is settled, in locked months too. No posted entry and no accrual figure changes.`

export const months = (days: string[]) => [...new Set(days.map(d => d.slice(0, 7)))].sort().join(', ')

const decide: Command = { need: 'post', async run(c, b) {
  requireThat(decides(c), 'The owner or accountant decides from when these items count', 403)
  const cut = await cutoverId(c.db), items = new Map((await openingItems(c.db)).map(i => [key(i), i])), held = await splits(c.db), f = await bookFacts(c.db)
  const from = b.from === 'when-paid' ? null : date(b.from, 'The first day these items count')
  if (from) {
    requireThat(!f.cutoverDate || from > f.cutoverDate, `Choose a day after ${f.cutoverDate}`)
    requireThat(from <= f.today, 'Choose today or an earlier day')
    await assertOpen(c.db, from)
    requireThat(!f.filed(from), 'A sales tax return is recorded as filed for that day. Choose a later one', 409)
  }
  const chosen = b.items === undefined ? [...held.values()].filter(s => s.waitsForOwner && items.has(key(s)) && !lacks(items.get(key(s))!, s, f).length) : list<Data>(b.items, 'items', 500).map(x => {
    const s = held.get(key(x as Split)), item = items.get(key(x as Split))
    requireThat(s && item && s.waitsForOwner, `${item?.number ?? x.id} is not waiting for this decision`, 409)
    const missing = lacks(item, s, f)
    requireThat(!missing.length, `${item.number}: ${missing[0]?.why}`, 409)
    return s
  })
  requireThat(chosen.length, 'No complete item waits for this decision', 409)
  const touches = chosen.map(s => { const item = items.get(key(s))!, days = daysToDecide(item, f); return { ...named(item), days, locked: days.filter(f.locked), filed: days.filter(d => f.filed(d)) } })
  await run(c.db, [authority(c.actor, 'post'),
    ...saveSplits(chosen.map(s => ({ kind: s.kind, id: s.id, open: s.open, lines: s.lines, evidence: s.evidence, earlierReturns: s.earlierReturns, waitsForOwner: false, countsFrom: from, counts: true, prior: s.revision })), c.actor.email),
    audit(who(c.actor), 'move-in.split-decide', 'cutover', cut, { from: from ?? 'when-paid', items: touches, before: null })])
  return { from: from ?? 'when-paid', counting: chosen.length, touches, balances: balances(f) }
} }

export const splitCommands: Record<string, Command> = { 'move-in.split': save, 'move-in.split-decide': decide }
