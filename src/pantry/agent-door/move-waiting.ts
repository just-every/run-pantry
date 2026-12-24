import { one } from '../db'
import type { ToolContext } from '../../modules/agent-door/index.ts'

/** Moved-in balances and items stay out of the reports until somebody signs the opening off, so a report is short until then. */
export async function waitingMove(db: ToolContext['db']) {
  const cut = await one(db, "SELECT cutover_date FROM pt_cutovers WHERE status <> 'accepted' LIMIT 1")
  return cut ? { moveWaiting: { lastDayInOldBooks: cut.cutover_date,
    next: 'A move from the old books waits for sign-off at /app/move-in. Its open items and balances are missing here until then. Read them with pantry.move_in.inspect.' } } : {}
}
