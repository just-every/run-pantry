// The company's own time zone. The day card money is booked, and due, overdue and
// reminder days, follow it. Books that never chose one keep the US Eastern day
// they started with.
import { requireThat, text } from './core'

const US = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Puerto_Rico']
export const timeZones = (...also: (string | undefined)[]) => [...new Set([...US, ...also.filter(z => z !== undefined), 'UTC', ...Intl.supportedValuesOf('timeZone')])]

/** Today on the business's calendar. */
export const businessDay = (timeZone: string, at = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)

/** The business's day at a provider's instant, given in epoch seconds. */
export const instantDay = (timeZone: string, seconds: number) => businessDay(timeZone, new Date(seconds * 1000))

/** Stripe gives a payout's arrival as a plain date, written as midnight UTC. An instant payout gives the moment it landed. */
export const arrivalDay = (timeZone: string, seconds: number) => instantDay(seconds % 86400 ? timeZone : 'UTC', seconds)

/** The first and last day an instant has in any zone. A saved day between them is the same instant read in another zone. */
export const daysOfInstant = (seconds: number): [string, string] => [instantDay('Etc/GMT+12', seconds), instantDay('Etc/GMT-14', seconds)]

/** A named zone. A fixed offset such as +10:00 is refused: it would miss daylight saving. */
export function companyZone(value: unknown) {
  const zone = text(value, 'Time zone', 100)
  let known = ''
  try { known = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone } catch { /* named below */ }
  requireThat(known && /^[a-z]/i.test(zone), 'Choose a time zone by its name, such as Australia/Sydney')
  return known
}
