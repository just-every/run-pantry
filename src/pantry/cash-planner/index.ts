import type { Context } from '../context'
import { cents, date, requireThat, type Data } from '../core'
import { upcomingPayroll } from '../gusto/forecast'
import { currencyKnown, homeCurrency } from '../../money'
import { localProjection, NOT_FORECAST, projectWeeks } from './local'

// Only the native financial session can add live payroll and URL scenarios.
export async function cashPlanner(c: Context, query: URLSearchParams) {
  requireThat(c.actor.kind === 'person', 'Use a native financial session', 403)
  const asOf = date(query.get('asOf') ?? new Date().toISOString().slice(0, 10), 'Projection starts')
  const threshold = cents(query.get('threshold') ?? '0', 'Low-balance threshold', { signed: true, zero: true })
  const plan = await localProjection(c, asOf)
  const { end, opening, banks, items, details } = plan
  const payroll = await upcomingPayroll(c.env, c.db, asOf, end)
  for (const p of payroll.items) items.push({
    id: 'payroll:' + p.id, date: p.date, amount: -p.amount, label: 'Gusto payroll · ' + p.date,
    reason: 'Provider schedule and current calculated debit totals; not a posted payroll',
    href: '/app/settings/payroll', kind: 'payroll',
  })
  let whatIf: unknown = []
  try { whatIf = JSON.parse(query.get('whatIf') ?? '[]') }
  catch { requireThat(false, 'What-if items must be a JSON list') }
  requireThat(Array.isArray(whatIf) && whatIf.length <= 20, 'Use at most 20 what-if items')
  for (const [index, value] of (whatIf as Data[]).entries()) {
    requireThat(value && typeof value === 'object' && typeof value.label === 'string' && value.label.trim().length > 0
      && value.label.length <= 100, 'Each what-if needs a label up to 100 characters')
    const day = date(value.date, 'What-if date')
    requireThat(day >= asOf && day <= end, 'What-if date must be in the 13-week horizon')
    items.push({ id: 'what-if:' + index, date: day, amount: cents(value.amount, 'What-if amount', { signed: true, zero: true }),
      label: value.label, reason: 'What-if only; no ledger or provider action', href: null, kind: 'what-if' })
  }
  const weeks = projectWeeks(plan, threshold)
  return {
    asOf, end, threshold, opening, banks, weeks, expectations: details,
    payrollWarnings: payroll.warnings, lowWeeks: weeks.filter(w => w.low).map(w => w.start),
    method: `Estimates, not guaranteed balances. Assumptions: 13 seven-day weeks anchored to the selected start date.${currencyKnown() ? ` ${homeCurrency()} cents.` : ''} Each closing balance is opening plus listed items. ${NOT_FORECAST} Forecasts never post or send.`,
  }
}
