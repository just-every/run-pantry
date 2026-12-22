// The company's own time zone. Due, overdue and reminder days follow it. Books
// that never chose one keep the US Eastern day they started with.
import { requireThat, text } from './core'

const US = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Puerto_Rico']
export const timeZones = (...also: (string | undefined)[]) => [...new Set([...US, ...also.filter(z => z !== undefined), 'UTC', ...Intl.supportedValuesOf('timeZone')])]

/** Today on the business's calendar. */
export const businessDay = (timeZone: string, at = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)

/** A named zone. A fixed offset such as +10:00 is refused: it would miss daylight saving. */
export function companyZone(value: unknown) {
  const zone = text(value, 'Time zone', 100)
  let known = ''
  try { known = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone } catch { /* named below */ }
  requireThat(known && /^[a-z]/i.test(zone), 'Choose a time zone by its name, such as Australia/Sydney')
  return known
}
