// Where the shell leads: the owner's daily jobs, the seldom-used tools on one page,
// search and Settings. Each passes roleScreen exactly as the HTTP doors do.
import { roleScreen } from './role-navigation'

export type Job = { to: string; label: string; tab: string; short: string; icon: string; group: Group; count?: 'questions' | 'unmatchedLines' | 'receipts' }

/** Two layers of the same destinations: the everyday work, then the books and what they report. */
export type Group = 'daily' | 'books'
export const GROUPS: { key: Group; label: string }[] = [{ key: 'daily', label: 'Daily work' }, { key: 'books', label: 'Books & reports' }]

/** Overview and the jobs in their two groups: the bar's tabs, the phone's bottom bar and the Menu. */
export const JOBS: Job[] = [
  { to: '/app', label: 'Overview', tab: 'Overview', short: 'Overview', icon: 'home', group: 'daily' },
  { to: '/app/questions', label: 'Questions from Pantry', tab: 'Questions', short: 'Questions', icon: 'question', group: 'daily', count: 'questions' },
  { to: '/app/sales', label: 'Sales & bills', tab: 'Sales & bills', short: 'Sales', icon: 'invoice', group: 'daily' },
  { to: '/app/bank', label: 'Bank', tab: 'Bank', short: 'Bank', icon: 'bank', group: 'daily', count: 'unmatchedLines' },
  { to: '/app/receipts', label: 'Receipts', tab: 'Receipts', short: 'Receipts', icon: 'receipt', group: 'daily', count: 'receipts' },
  { to: '/app/time', label: 'Time', tab: 'Time', short: 'Time', icon: 'clock', group: 'daily' },
  { to: '/app/books', label: 'Books', tab: 'Books', short: 'Books', icon: 'book', group: 'books' },
  { to: '/app/close', label: 'Close', tab: 'Close', short: 'Close', icon: 'check', group: 'books' },
  { to: '/app/reports', label: 'Reports', tab: 'Reports', short: 'Reports', icon: 'chart', group: 'books' },
]

/** The tools page, /app/tools. */
export const TOOLS = [
  { to: '/app/agents', label: 'Agent work' },
  { to: '/app/cash-planner', label: 'Cash planner' },
  { to: '/app/collections', label: 'Collection drafts' },
  { to: '/app/documents', label: 'Documents' },
  { to: '/app/assets', label: 'Fixed assets' },
  { to: '/app/currency', label: 'Foreign amount worksheets' },
  { to: '/app/move-in', label: 'Move in from QuickBooks or Xero' },
] as const

export const SEARCH = '/app/search', TOOLS_PAGE = '/app/tools', SETTINGS = '/app/settings'
const under = (path: string, to: string) => path === to || path.startsWith(to + '/')

/** The one entry the address belongs to (DL6): Overview only on /app, Tools for the tools,
 * Settings for Settings and Activity, otherwise the longest matching path; none outside them all. */
export function currentEntry(path: string): string | null {
  if (path === '/app') return '/app'
  if (path === TOOLS_PAGE || TOOLS.some(t => under(path, t.to))) return TOOLS_PAGE
  if (under(path, SETTINGS) || under(path, '/app/activity')) return SETTINGS
  return [...JOBS.slice(1).map(j => j.to), SEARCH].filter(to => under(path, to)).sort((a, b) => b.length - a.length)[0] ?? null
}

/** What this person's shell offers. Before the state answers, nothing role-bound is offered. */
export function offered(actor: Parameters<typeof roleScreen>[0] | undefined) {
  const allowed = (to: string) => !!actor && roleScreen(actor, to)
  const tools = TOOLS.filter(t => allowed(t.to))
  return { jobs: JOBS.filter(j => allowed(j.to)), tools, search: allowed(SEARCH), toolsPage: tools.length > 0 && allowed(TOOLS_PAGE), settings: allowed(SETTINGS) }
}

/** Offered jobs in their groups, in order; a group with nothing offered is left out. */
export const grouped = (jobs: Job[]) => GROUPS.map(g => ({ ...g, jobs: jobs.filter(j => j.group === g.key) })).filter(g => g.jobs.length > 0)

/** A waiting count as the bar shows it; none at zero. */
export const countText = (n?: number) => !n ? null : n > 99 ? '99+' : String(n)
