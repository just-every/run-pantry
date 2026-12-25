import type { Bindings } from '../../auth.server'
import { heldBy, heldWords } from '../ai-hold'

const what = 'the hourly book checks, the questions Pantry emails, filing under your standing permissions, and reading receipts and answers with your AI key'
const rest = 'Your bank rules and feeds, reminders to customers, recurring invoices and bills, reports and payroll go on.'

/** The Agents page is Base's and speaks of connected agents. This says beside its state what Pause and Stop mean for Pantry's own AI. */
export async function withOwnAi(env: Bindings, request: Request, page: Response | null): Promise<Response | null> {
  if (!page?.ok || request.method !== 'GET' || new URL(request.url).pathname !== '/agents' || !page.headers.get('content-type')?.startsWith('text/html')) return page
  const by = await heldBy(env)
  const line = !by ? `Pause also stops Pantry’s own AI: ${what}. So do Pause and Stop in your Business. ${rest}`
    : `${heldWords[by]} Standing still: ${what}. ${rest}${by === 'stopped' ? ' <a href="/app/questions">Open Questions</a>' : ''}`
  const headers = new Headers(page.headers)
  headers.delete('content-length')
  return new Response((await page.text()).replace(/<p data-agents-state>[^<]*<\/p>/, state => `${state}<p data-own-ai>${line}</p>`), { status: page.status, headers })
}
