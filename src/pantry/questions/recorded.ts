// What the books already hold for a bank line nothing is matched to: an entry on
// the same account for the same amount within ten days, or the numbered check
// the line names, however late it clears. One entry accounts for one line, so two
// equal charges with one recorded payment leave one of them missing.
import { addDays, type Data } from '../core'
import { all, one } from '../db'
import { bankDay, namesWaiting, waitsSql } from '../cutover/opening-bank'
import { checkPaymentCandidates } from '../checks/matching'
import { carriedByPayout } from '../processor-payouts/carried'

export type Entry = { id: string; date: string; memo: string }
export type Recorded = {
  /** The entry this line records: match the two. Null when the books lack it. */
  own: Entry | null
  /** Entries no line accounts for that the owner may still pick. */
  others: Entry[]
  /** The other line that accounts for the only entry this one could have been. */
  takenBy: { entry: Entry; line: Data } | null
}

type Candidate = Entry & { distance: number; reversal: boolean }

async function candidates(db: D1Database, lines: Data[], except: string[]): Promise<Map<string, Candidate[]>> {
  const out = new Map<string, Candidate[]>(lines.map(l => [l.id, []]))
  const memo = "CASE WHEN e.source_kind = 'opening' THEN COALESCE(NULLIF(l.memo, ''), e.memo) ELSE e.memo END"
  const add = (lineId: string, c: Candidate) => out.get(lineId)!.some(x => x.id === c.id) || out.get(lineId)!.push(c)
  // A numbered check names its payment however long it took to clear.
  const issued = await one(db, "SELECT 1 FROM pt_checks WHERE status = 'issued' LIMIT 1")
  const named = issued ? Object.values(await checkPaymentCandidates(db, lines)).flat() : []
  if (named.length) {
    const entries = new Map((await all(db, `SELECT l.id, e.entry_date AS date, e.memo FROM pt_journal_lines l JOIN pt_journal_entries e ON e.id = l.entry_id
      WHERE l.id IN (SELECT value FROM json_each(?))`, JSON.stringify(named.map(c => c.journalLineId)))).map(r => [r.id, r]))
    for (const c of named) add(c.lineId, { id: c.journalLineId, date: entries.get(c.journalLineId)!.date, memo: entries.get(c.journalLineId)!.memo, distance: -1, reversal: false })
  }
  // So does a check the old books had still on its way when the books moved here.
  for (const r of await all(db, `SELECT x.id AS line_id, x.description, x.reference, l.id, ${bankDay} AS date, l.memo FROM pt_bank_lines x JOIN pt_bank_accounts b ON b.id = x.bank_account_id
    JOIN pt_journal_lines l ON l.account_id = b.account_id AND l.debit_cents - l.credit_cents = x.amount_cents JOIN pt_journal_entries e ON e.id = l.entry_id
    WHERE x.id IN (SELECT value FROM json_each(?)) AND e.status = 'posted' AND e.reversed_by_id IS NULL AND ${waitsSql} AND x.posted_date >= ${bankDay}
      AND NOT EXISTS (SELECT 1 FROM pt_match_postings m WHERE m.journal_line_id = l.id AND m.active = 1) ORDER BY l.id`, JSON.stringify(lines.map(l => l.id))))
    if (namesWaiting(r.memo, `${r.description} ${r.reference ?? ''}`)) add(r.line_id, { id: r.id, date: r.date, memo: r.memo, distance: -1, reversal: false })
  // A reversal corrects the books and no bank line shows it, unless its payment cleared and the bank took that back.
  const correction = `(e.reverses_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pt_journal_lines ol JOIN pt_match_postings om ON om.journal_line_id = ol.id AND om.active = 1 WHERE ol.entry_id = e.reverses_id))`
  for (const r of await all(db, `SELECT x.id AS line_id, l.id, ${bankDay} AS date, ${memo} AS memo, ${correction} AS reversal, abs(julianday(${bankDay}) - julianday(x.posted_date)) AS distance
    FROM pt_bank_lines x JOIN pt_bank_accounts b ON b.id = x.bank_account_id JOIN pt_journal_lines l ON l.account_id = b.account_id AND l.debit_cents - l.credit_cents = x.amount_cents
    JOIN pt_journal_entries e ON e.id = l.entry_id
    WHERE x.id IN (SELECT value FROM json_each(?)) AND e.status = 'posted' AND e.reversed_by_id IS NULL AND ${bankDay} BETWEEN date(x.posted_date, '-10 days') AND date(x.posted_date, '+10 days')
      AND NOT EXISTS (SELECT 1 FROM pt_match_postings m WHERE m.journal_line_id = l.id AND m.active = 1) AND e.id NOT IN (${carriedByPayout}) AND e.id NOT IN (SELECT value FROM json_each(?)) ORDER BY distance, e.number`, JSON.stringify(lines.map(l => l.id)), JSON.stringify(except)))
    add(r.line_id, { id: r.id, date: r.date, memo: r.memo, distance: r.distance, reversal: !!r.reversal })
  return out
}

/** Give each entry to at most one line, explaining as many lines as the entries can, nearest dates first. */
function assign(lines: Data[], found: Map<string, Candidate[]>) {
  const holder = new Map<string, string>(), usable = (id: string) => found.get(id)!.filter(c => !c.reversal)
  const take = (lineId: string, seen: Set<string>): boolean => {
    const free = usable(lineId).find(c => !holder.has(c.id))
    if (free) { holder.set(free.id, lineId); return true }
    return usable(lineId).some(c => {
      if (seen.has(c.id)) return false
      seen.add(c.id)
      if (!take(holder.get(c.id)!, seen)) return false
      holder.set(c.id, lineId)
      return true
    })
  }
  const nearest = (l: Data) => usable(l.id)[0]?.distance ?? Infinity
  for (const line of lines.filter(l => usable(l.id).length).sort((a, b) => nearest(a) - nearest(b) || a.posted_date.localeCompare(b.posted_date) || a.id.localeCompare(b.id)))
    take(line.id, new Set())
  return holder
}

/** `except` names entries to read the lines without, such as the one an agent just posted for a line. */
export async function recordedEntries(db: D1Database, lines: Data[], except: string[] = []): Promise<(line: Data) => Recorded> {
  const found = await candidates(db, lines, except), holder = assign(lines, found), byId = new Map(lines.map(l => [l.id, l]))
  const entry = ({ id, date, memo }: Candidate): Entry => ({ id, date, memo })
  return line => {
    const mine = found.get(line.id)!, own = mine.find(c => holder.get(c.id) === line.id)
    const taken = own ? undefined : mine.find(c => holder.has(c.id))
    return {
      own: own ? entry(own) : null,
      others: mine.filter(c => !holder.has(c.id)).map(entry),
      takenBy: taken ? { entry: entry(taken), line: byId.get(holder.get(taken.id)!)! } : null,
    }
  }
}
