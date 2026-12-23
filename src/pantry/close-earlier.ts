import { all, one } from './db'

const after = (month: string) => {
  const next = new Date(`${month}-01T00:00:00Z`)
  next.setUTCMonth(next.getUTCMonth() + 1)
  return next.toISOString().slice(0, 7)
}

/** Months from the first day of the books up to `period` that still take entries.
 * Anything dated in one of them moves the balances `period` starts from. After a
 * move, the first is the month that holds only the opening balances. */
export async function openMonthsBefore(db: D1Database, period: string) {
  const start = (await one(db, 'SELECT books_start FROM pt_entity WHERE id = 1'))?.books_start as string | undefined
  if (!start) return []
  const locked = new Set((await all(db, "SELECT id FROM pt_periods WHERE status = 'locked' AND id < ?", period)).map(p => p.id)), open: string[] = []
  for (let month = start.slice(0, 7); month < period; month = after(month)) if (!locked.has(month)) open.push(month)
  return open
}

/** Posted entries dated before the books start, apart from the opening balances of a move. The first month
 * counts those days, so it names them all. A later locked month names what was posted since its lock, before
 * the first month was locked too: that moved the balances it starts from. An entry and its reversal that are both
 * among them move nothing, so they are left out. */
export async function entriesBeforeStart(db: D1Database, period: string) {
  const start = (await one(db, 'SELECT books_start FROM pt_entity WHERE id = 1'))?.books_start as string | undefined
  if (!start || period < start.slice(0, 7)) return []
  const lockedAt = (await one(db, "SELECT locked_at FROM pt_periods WHERE id = ? AND status = 'locked'", period))?.locked_at ?? null
  return all(db, `WITH early AS (SELECT * FROM pt_journal_entries
      WHERE status = 'posted' AND source_kind <> 'opening' AND entry_date < ?2 AND (?3 OR posted_at > ?1))
    SELECT id, number, entry_date AS date, memo, COALESCE(posted_at > ?1, 0) AS after_lock FROM early e
    WHERE NOT EXISTS (SELECT 1 FROM early o WHERE o.id IN (e.reverses_id, e.reversed_by_id)) ORDER BY number`, lockedAt, start, period === start.slice(0, 7) ? 1 : 0)
}

/** What an entry dated before the books start does while their first month is open. Once that month is locked, no such entry is taken. */
export async function beforeBooksStart(db: D1Database, day: string) {
  const start = (await one(db, 'SELECT books_start FROM pt_entity WHERE id = 1'))?.books_start as string | undefined
  if (!start || day >= start) return null
  const locked = (await one(db, "SELECT count(*) n FROM pt_periods WHERE status = 'locked'"))!.n as number
  return `This date is before the books start on ${start}. The entry changes the opening balances${locked ? ` and, through them, the balances of ${locked === 1 ? 'the locked month' : `all ${locked} locked months`}` : ''}.`
}
