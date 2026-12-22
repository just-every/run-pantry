import type { Bindings } from '../../auth.server'
import {
  defineTool, preparedRead, ToolRefusal, type ClassAndFacts, type JsonSchemaObject,
  type ToolContext, type ToolDefinition,
} from '../../modules/agent-door/index.ts'
import { must } from '../access'
import type { Command } from '../context'
import { Fault, sha256, type Data } from '../core'
import { one } from '../db'
import { requireEntity } from '../settings'
import { bookkeeper, requireDelegation } from './authority'

export const id = { type: 'string', minLength: 1, maxLength: 200 }
export const day = { type: 'string', format: 'date' }
export const month = { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }
export const amount = { type: 'string', pattern: '^[0-9]+(\\.[0-9]{1,2})?$' }
export const reason = { type: 'string', minLength: 1, maxLength: 300 }
export const schema = (properties: Data, required = Object.keys(properties)): JsonSchemaObject =>
  ({ type: 'object', properties, required, additionalProperties: false })

// Never reflect raw statement data, contact details or SQL errors in a refusal.
const refusals = {
  native_denied: ['Pantry denied this operation.', 'Check the current role and account permissions.'],
  record_unavailable: ['The requested record is unavailable.', 'Check the record ID and read grant.'],
  period_locked: ['The accounting period is locked.', 'Ask the accountant how to record the correction in an open period.'],
  already_recorded: ['The books already hold this record.', 'Read the existing record before deciding. Record separate money or work under its own reference or memo.'],
  books_conflict: ['The operation conflicts with the current books.', 'Read the latest balances and reconciliation evidence before proceeding.'],
  invalid_record: ['Pantry could not validate this record.', 'Check the dates, amounts and source references.'],
}

export async function checked<T>(work: () => Promise<T>) {
  try { return await work() } catch (error) {
    if (!(error instanceof Fault)) throw error
    const code = error.status === 403 ? 'native_denied' : error.status === 404 ? 'record_unavailable'
      : /locked/i.test(error.message) ? 'period_locked'
      : /already records/.test(error.message) ? 'already_recorded'
      : error.status === 409 ? 'books_conflict' : 'invalid_record'
    const [message, step] = refusals[code]
    const held = code === 'already_recorded' && /^(Payment|Journal) ([\w-]+)/.exec(error.message)
    const next = held ? `${step} It is pantry://${held[1].toLowerCase()}/${held[2]}.` : step
    throw new ToolRefusal(code, message, { next })
  }
}

type Definition = {
  name: string; scope: string; clause: string; title: string; description: string; input: JsonSchemaObject
}
const base = ({ name, scope, clause, title, description, input }: Definition) => ({
  name: 'pantry.' + name, scope, title, description, clauses: [clause], inputSchema: input,
  outputSchema: { type: 'object' }, untrusted: true,
})

export function readTool(def: Definition, read: (b: Data, ctx: ToolContext) => Promise<{ result: Data; count: number }>) {
  const reader = preparedRead((b: Data, ctx: ToolContext) => checked(() => read(b, ctx)))
  return defineTool({
    ...base(def), readOnly: true, classes: ['standard'],
    async classify(b, ctx) {
      const { count } = await reader.prepare(b, ctx)
      return [{ class: 'standard', facts: { measure: count } }]
    },
    async run(b, ctx) { return { result: (await reader.take(b, ctx)).result } },
  })
}

export type Dispatch = { env: Bindings; request: Request; seq: number }
type Effect = {
  count: number; value?: number; source?: unknown; description: string
  body?: Data
}
type Write = Definition & {
  command: Command; financial?: boolean; statement?: boolean
  inspect(db: D1Database, args: Data, ctx: ToolContext): Promise<Effect>
  authorized?(scopes: readonly string[]): boolean
  receipt?(row: Data): Data
  resource?: { scope: string; kind: string }
}

export function writeTool(dispatch: Dispatch, def: Write): ToolDefinition {
  const { command } = def
  const prepare = async (b: Data, ctx: ToolContext) => checked(async () => {
    const { db } = ctx
    const watermark = (await one(db, 'SELECT coalesce(max(rowid),0) AS n FROM pt_audit'))!.n
    requireDelegation(ctx, command.need)
    const effect = await def.inspect(db, b, ctx)
    const currency = (await requireEntity(db)).book_currency
    const facts: ClassAndFacts[] = [{ class: 'standard', facts: { measure: effect.count } }]
    if (def.financial) {
      if (!Number.isSafeInteger(effect.value)) throw new ToolRefusal('invalid_amount', 'The amount is outside the supported range.', { next: 'Check the amounts and currency.' })
      facts.push({ class: 'commitment', facts: { measure: effect.value!, currency, counterparty: 'internal' } })
    }
    if (def.statement) facts.push({ class: 'sensitive', facts: { measure: effect.count, kind: 'statement' } })
    const digest = await sha256(JSON.stringify([b, effect.source]))
    return { watermark, facts, body: effect.body ?? b, summary: {
      items: [effect.description, 'Evidence ' + digest],
      // Decision facts use cents. The owner summary formats currency units.
      ...(def.financial ? { amount: { value: effect.value! / 100, currency } } : {}),
    } }
  })
  // Each request constructs its own registry. The shared door reclassifies
  // held work and compares the full summary before calling run.
  const plans = new WeakMap<Data, Awaited<ReturnType<typeof prepare>>>()
  return defineTool({
    ...base(def), readOnly: false, classes: def.financial ? ['standard', 'commitment'] : def.statement ? ['standard', 'sensitive'] : ['standard'],
    async classify(b, ctx, completed) {
      if (def.authorized && !def.authorized(ctx.scopes)) {
        throw new ToolRefusal('native_denied', refusals.native_denied[0], { next: refusals.native_denied[1] })
      }
      if (completed) {
        // A completed write replays its original links. Do not disclose a link
        // after its grant is withdrawn, or require read access for an unlinked retry.
        if (def.resource && !ctx.scopes.includes(def.resource.scope)) {
          const saved = await one(ctx.db, `SELECT json_array_length(outcome, '$.resources') AS links
            FROM agent_door_calls WHERE agent=? AND key=?`, ctx.agent.id, ctx.idempotencyKey)
          if (saved?.links !== 0) throw new ToolRefusal('native_denied', 'The saved receipt requires additional read access.',
            { next: 'Check the original result with an authorized reader. Do not submit another write.' })
        }
        return [...completed]
      }
      const plan = await prepare(b, ctx)
      plans.set(b, plan)
      return plan.facts
    },
    summary(b) { return plans.get(b)!.summary },
    async run(b, ctx) {
      const plan = plans.get(b)
      if (!plan) throw new ToolRefusal('evidence_unavailable', 'The reviewed evidence is unavailable.', { next: 'Inspect the current records before proceeding.' })
      plans.delete(b)
      const { body, watermark } = plan
      const actor = bookkeeper(ctx, command.need, dispatch.seq, watermark)
      must(actor, command.need)
      const row = await checked(() => command.run({ db: ctx.db, actor, env: dispatch.env, request: dispatch.request }, body))
      const result = def.receipt ? def.receipt(row) : { id: row.id }
      const resource = def.resource
      const resources = resource && ctx.scopes.includes(resource.scope)
        ? [{ uri: 'pantry://' + resource.kind + '/' + encodeURIComponent(result.id), name: resource.kind }] : []
      return { result, resources }
    },
  })
}
