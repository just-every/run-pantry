import { withFirstRun } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../../src/auth.server'
import { applyFirstRun, firstRunContent } from '../../src/pantry/first-run'
import worker from './worker'

const content = { billingEmail: 'billing@example.test', timeZone: 'America/Los_Angeles' }

export default withFirstRun({
  ...worker,
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext) {
    if (new URL(request.url).pathname === '/test/first-run') {
      // Simulate retries from isolated Workers and a later setup with changed answers.
      await applyFirstRun(env, await request.json())
      return new Response(null, { status: 204 })
    }
    return worker.fetch(request, env, ctx)
  },
}, { content: firstRunContent ?? content, apply: applyFirstRun })
