import { defineTool, preparedRead, ToolRefusal, type ToolContext } from '../../modules/agent-door/index.ts'
import { authorityCondition } from '../access'
import { localProjection, projectWeeks } from '../cash-planner/local'
import { date, requireThat, sha256, type Data } from '../core'
import { one } from '../db'
import { requireEntity } from '../settings'
import { bookkeeper } from './authority'
import { checked, day, schema, type Dispatch } from './tools'

const assumptions = [
  'Estimate for 13 seven-day weeks. A shortfall means a close below zero. The week starts on the reported date. Cash can also dip within a week.',
  'Each active asset bank account uses its latest statement or entered opening plus recorded movements through the start date. Settlement and completeness are unverified.',
  'Add the customer’s median days to pay, rounded up, to the issue date. Use the latest 12 invoices paid in full in the preceding year. With fewer than three or valid autopay, use the due date.',
  'Open bills use the planned date or due date. Past expectations enter week one. Active recurring work includes forecast drafts.',
  'Current schedules apply even for earlier start dates. Payroll forecasts and what-if items are excluded.',
]
const money = { type: 'integer', minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER }
const optionalMoney = { ...money, type: ['integer', 'null'] }
const optionalDay = { ...day, type: ['string', 'null'] }
const outputSchema = schema({
  asOf: day, end: day, currency: { type: 'string', pattern: '^[A-Z]{3}$' }, unit: { const: 'minor' },
  estimate: { const: true }, threshold: { const: 0 }, assumptions: { const: assumptions },
  status: { enum: ['shortfall', 'no-negative-close', 'unknown'] },
  opening: optionalMoney, closing: optionalMoney, lowestClosing: optionalMoney,
  firstShortfallWeek: optionalDay, firstShortfallClosing: optionalMoney,
  weeks: { type: 'array', maxItems: 13, items: schema({ start: day, end: day, opening: money, change: money, closing: money }) },
  coverage: schema({
    booksStart: day, predatesBooks: { type: 'boolean' },
    openingBasis: { enum: ['missing', 'entered', 'statement', 'mixed'] }, oldestBalanceDate: optionalDay,
    settlement: { const: 'unverified' }, openItemControls: { enum: ['missing', 'difference', 'agree'] },
    incompleteInputs: { type: 'boolean' }, recurrenceLimited: { type: 'boolean' }, payroll: { const: 'excluded' },
  }),
})

// Check the original dates, before the planner moves past expectations to day one.
function usableInput(day: string, amount: number) {
  const time = Date.parse(day + 'T00:00:00Z')
  return Number.isSafeInteger(amount) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day
}

function summarize(plan: Awaited<ReturnType<typeof localProjection>>, entity: Data) {
  const { asOf, end, balances, controls, recurrenceLimited } = plan
  const statements = balances.filter(b => b.statement).length
  const openingBasis = !balances.length ? 'missing' : !statements ? 'entered'
    : statements === balances.length ? 'statement' : 'mixed'
  const incompleteOpening = !balances.length || balances.some(b => !usableInput(b.boundary, b.amount) || !Number.isSafeInteger(b.movement))
  const coverage = {
    booksStart: entity.books_start, predatesBooks: asOf < entity.books_start, openingBasis,
    oldestBalanceDate: incompleteOpening ? null : balances.map(b => b.boundary).sort()[0] ?? null, settlement: 'unverified',
    incompleteInputs: incompleteOpening || plan.sources.some(s => !usableInput(s.date, s.amount)),
    openItemControls: controls, recurrenceLimited, payroll: 'excluded',
  }
  // The native screen shows a zero-based running sum even without an account.
  // Do not turn an unsupported opening or partial books into a forecast.
  const supported = !coverage.predatesBooks && !coverage.incompleteInputs
    && controls === 'agree' && !recurrenceLimited
  const projected = supported ? projectWeeks(plan, 0) : []
  const first = projected.find(w => w.low)
  return {
    asOf, end, currency: entity.book_currency, unit: 'minor', estimate: true, threshold: 0, assumptions, coverage,
    status: !supported ? 'unknown' : first ? 'shortfall' : 'no-negative-close',
    opening: projected[0]?.opening ?? null, closing: projected.at(-1)?.closing ?? null,
    lowestClosing: supported ? Math.min(...projected.map(w => w.closing)) : null,
    firstShortfallWeek: first?.start ?? null, firstShortfallClosing: first?.closing ?? null,
    weeks: projected.map(({ start, end, opening, change, closing }) => ({ start, end, opening, change, closing })),
  }
}

export function cashProjection({ env, seq }: Dispatch) {
  // Resolve target, measure and response from one request-local snapshot.
  // Only its digest goes into the native target retained for owner decisions.
  const target = preparedRead((args: Data, ctx: ToolContext) => checked(async () => {
    const { db } = ctx
    const watermark = (await one(db, 'SELECT coalesce(max(rowid),0) AS n FROM pt_audit'))!.n
    const actor = bookkeeper(ctx, 'read', seq, watermark)
    const entity = await requireEntity(db)
    const plan = await localProjection({ db, env }, date(args.asOf))
    requireThat(plan.end >= plan.asOf, 'Projection exceeds supported dates')
    const result = summarize(plan, entity)
    const { balances, sources, history } = plan
    const digest = await sha256(JSON.stringify([ctx.consent, result, balances, sources, history]))
    return { actor, result, digest, measure: 1 + balances.length + sources.length + history.length }
  }))
  const classified = preparedRead((args: Data, ctx: ToolContext) => target.take(args, ctx))

  return defineTool({
    name: 'pantry.cash_projection.inspect', scope: 'cash-projection:read', clauses: ['CASH-001'],
    title: 'Find the first projected cash shortfall',
    description: 'Estimate weekly closes from asOf through day 90 in home currency minor units. Report the first week closing below zero and coverage limits. No live payroll, scenarios or settlement verification.',
    inputSchema: schema({ asOf: day }), outputSchema, readOnly: true, classes: ['standard'], untrusted: true,
    async target(args, ctx) {
      return { kind: 'cash-projection', id: (await target.prepare(args, ctx)).digest }
    },
    async classify(args, ctx) {
      const { measure } = await classified.prepare(args, ctx)
      return [{ class: 'standard', facts: { measure } }]
    },
    async run(args, ctx) {
      const { actor, result, digest } = await classified.take(args, ctx)
      // requestState retrieval re-runs a read under current policy. Require
      // the original consent and evidence even when the item count is equal.
      if (ctx.approvers.length) {
        const original = await one(ctx.db, `SELECT json_extract(row,'$.resource.id') AS digest
          FROM agent_door_audit WHERE id=? AND agent=?`, ctx.operationId, ctx.agent.id)
        if (original?.digest !== digest)
          throw new ToolRefusal('approval_evidence_changed', 'Request a fresh decision for this projection.')
      }
      const live = authorityCondition(actor, 'read')
      if (!await one(ctx.db, 'SELECT 1 WHERE ' + live.sql, ...live.params))
        throw new ToolRefusal('books_conflict', 'Check current access and request a fresh projection.')
      return { result }
    },
  })
}
