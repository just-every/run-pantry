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
import { bookkeeper } from './authority'

export const id = { type: 'string', minLength: 1, maxLength: 200 }
export const day = { type: 'string', format: 'date' }
export const month = { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }
export const amount = { type: 'string', pattern: '^[0-9]+(\\.[0-9]{1,2})?$' }
export const reason = { type: 'string', minLength: 1, maxLength: 300 }
export const schema = (properties: Data, required = Object.keys(properties)): JsonSchemaObject =>
  ({ type: 'object', properties, required, additionalProperties: false })

// Never reflect raw statement data, contact details or SQL errors in a refusal.
async function checked<T>(work: () => Promise<T>) {
  try { return await work() } catch (error) {
    if (!(error instanceof Fault)) throw error
    const code = error.status === 403 ? 'native_denied' : error.status === 404 ? 'record_unavailable'
      : /locked/i.test(error.message) ? 'period_locked'
      : error.status === 409 ? 'books_conflict' : 'invalid_record'
    throw new ToolRefusal(code)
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
  receipt?(row: Data): Data
  resource?: { scope: string; kind: string }
}

export function writeTool(dispatch: Dispatch, def: Write): ToolDefinition {
  const { command } = def
  const prepare = async (b: Data, ctx: ToolContext) => checked(async () => {
    const { db } = ctx
    const watermark = (await one(db, 'SELECT coalesce(max(rowid),0) AS n FROM pt_audit'))!.n
    const actor = bookkeeper(ctx, command.need, dispatch.seq, watermark)
    const effect = await def.inspect(db, b, ctx)
    const currency = (await requireEntity(db)).book_currency
    const facts: ClassAndFacts[] = [{ class: 'standard', facts: { measure: effect.count } }]
    if (def.financial) {
      if (!Number.isSafeInteger(effect.value)) throw new ToolRefusal('invalid_amount')
      facts.push({ class: 'commitment', facts: { measure: effect.value!, currency, counterparty: 'internal' } })
    }
    if (def.statement) facts.push({ class: 'sensitive', facts: { measure: effect.count, kind: 'statement' } })
    const digest = await sha256(JSON.stringify([b, effect.source]))
    return { actor, facts, body: effect.body ?? b, summary: {
      items: [effect.description, 'Evidence ' + digest],
      ...(def.financial ? { amount: { value: effect.value!, currency } } : {}),
    } }
  })
  // Each request constructs its own registry. The shared door reclassifies
  // held work and compares the full summary before calling run.
  const plans = new WeakMap<Data, Awaited<ReturnType<typeof prepare>>>()
  return defineTool({
    ...base(def), readOnly: false, classes: def.financial ? ['standard', 'commitment'] : def.statement ? ['standard', 'sensitive'] : ['standard'],
    async classify(b, ctx, completed) {
      if (completed) return [...completed]
      const plan = await prepare(b, ctx)
      plans.set(b, plan)
      return plan.facts
    },
    summary(b) { return plans.get(b)!.summary },
    async run(b, ctx) {
      const plan = plans.get(b)
      if (!plan) throw new ToolRefusal('evidence_unavailable')
      plans.delete(b)
      const { actor, body } = plan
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
