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

/** What an entry dated before the books start does. No lock covers that date, so it reaches every locked month through the opening balances. */
export async function beforeBooksStart(db: D1Database, day: string) {
  const start = (await one(db, 'SELECT books_start FROM pt_entity WHERE id = 1'))?.books_start as string | undefined
  if (!start || day >= start) return null
  const locked = (await one(db, "SELECT count(*) n FROM pt_periods WHERE status = 'locked'"))!.n as number
  return `This date is before the books start on ${start}. The entry changes the opening balances${locked ? ` and, through them, the balances of ${locked === 1 ? 'the locked month' : `all ${locked} locked months`}` : ''}.`
}
