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
import { bookkeeper, rehearse, requireDelegation } from './authority'

export const id = { type: 'string', minLength: 1, maxLength: 200 }
export const day = { type: 'string', format: 'date' }
export const month = { type: 'string', pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$' }
export const amount = { type: 'string', pattern: '^[0-9]+(\\.[0-9]{1,2})?$' }
export const balance = { type: 'string', pattern: '^-?[0-9]+(\\.[0-9]{1,2})?$' }
export const description = { type: 'string', minLength: 1, maxLength: 500 }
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

// Say what to do about a native refusal without repeating its amounts or names.
const nextSteps: [RegExp, string][] = [
  [/^Set up the business/, 'The company has no business details yet. Record them with pantry.company.record, or ask the owner to enter them.'],
  [/^The business is already set up/, 'The company is set up. Ask the owner to change business details in Settings.'],
  [/^Resolve before importing|rows were refused|changed since your preview/, 'Run pantry.move_in.preview again with exactly the arguments you will stage, clear every check and refused row, and use the fingerprint it returns. Move-in needs empty books: read pantry.move_in.inspect for an import already started.'],
  [/^The opening balances are posted/, 'A person has signed off the opening balances, so the move is final. Correct it with an ordinary entry.'],
  [/^Records entered after the import|^An imported record has changed/, 'Someone has worked on the imported records. Ask the owner before removing anything.'],
  [/^Entry does not balance/, 'Total debits must equal total credits. Correct the line amounts.'],
  [/needs either a debit or a credit$/, 'Give each line either a debit or a credit.'],
  [/is a control account/, 'Receivables and payables change only through invoices, bills and their payments. Bring open items from earlier books through move-in.'],
  [/account not found or inactive|choose an active (income|expense)|^Choose an active bank account|^Wrong account type/, 'Use an active account ID of the right type from pantry.books.inspect: income for sales and bank income, expense for fees, expense or asset for bills, subtype bank for a bank account.'],
  [/unknown or retired sales tax code|^Every invoice line needs a tax code/, 'Use a tax code ID from pantry.books.inspect, or exempt where the owner says no sales tax applies. Add a missing VAT or GST rate with pantry.tax.code.record. Ask the owner to add a US sales tax rate.'],
  [/choose an active VAT or GST code|choose the VAT or GST code/, 'Use a tax code ID with a country from pantry.books.inspect, or add one with pantry.tax.code.record.'],
  [/tax does not match its code/, 'Give each line’s amount before tax and the tax the supplier printed for it. Check that the code has the rate on the bill.'],
  [/^(The rate must|A zero-rated or exempt code|Enter the rate for this treatment|Rate is a percentage)/, 'Give a percentage such as 23 or 13.5. Leave rate out for zero and exempt. For reverse-charge give the rate the company would have been charged.'],
  [/^Choose a time zone by its name/, 'Ask the owner where the company works and give that place’s zone name, such as Australia/Sydney or Europe/Dublin.'],
  [/^Enter a two-letter country code/, 'Use the country’s two-letter code, such as IE or AU. The owner adds US state sales tax codes in Pantry.'],
  [/^Choose an active account with the tax role/, 'Read the accounts with pantry.books.inspect and give the ID of one with subtype tax. Add one with pantry.account.record if there is none.'],
  [/^Issue the invoice before sending/, 'Only an issued invoice can be sent. Issue it with pantry.invoice.issue.'],
  [/^This invoice is paid/, 'Nothing is owed on this invoice, so there is nothing to send.'],
  [/^Add the customer's email address|is not an email address$/, 'The customer has no usable billing email. Ask the owner to add it to the customer.'],
  [/^Pantry already reads payouts/, 'The owner connected Stripe under Connections and Pantry books its payouts itself. Match the bank line to the posting with pantry.statement.inspect and pantry.match.record.'],
  [/^Give (the payout as one of|payout with)|^The file has no lines for this payout/, 'Give one of stripe, file or lines. With file or lines also give payout, with the ID the file uses for it.'],
  [/^(Line|Row|Transaction) \d+|^Two payout lines|^The file and the payout/, 'Check that line’s sign, currency, fee and net against the processor’s own record. Sales are positive, refunds and disputes negative. Give each line once.'],
  [/^This payout is already in the books|^A line is already in the books inside/, 'Pantry holds this payout or line with other figures. Send the lines exactly as before, or ask the owner which record is right.'],
  [/^Payout line not found/, 'Record the payout with pantry.payout.record first. Its answer lists each line ID.'],
  [/^Name one invoice, credit or bill/, 'Give one of invoiceId, creditId or billId, or an accountId alone.'],
  [/^Settle to an income|^Choose (an issued|a posted|a credit)|^Fees: /, 'Money received settles an issued invoice, money sent back an issued credit, and money the processor took a posted bill. Read the IDs with pantry.investigation.inspect and accounts with pantry.books.inspect.'],
  [/ has nothing open$|^The money received for/, 'That record cannot take this money. Read what is applied to it, then choose another or issue the missing credit.'],
  [/^Match does not balance/, 'The postings and new items must total the bank lines. Compare them with pantry.statement.inspect, then add the missing fee or income or choose other postings.'],
  [/is already matched/, 'A chosen line or posting is already matched. Read its match with pantry.statement.inspect.'],
  [/matched to a bank statement line/, 'Undo the bank match with pantry.match.undo first.'],
  [/^(Reconcile the statement|Statement (opening|lines total)|The books show|Cleared books|Correct the opening|Bank balance)|statement lines? not matched|removed by the bank/, 'Read the blockers and the difference with pantry.statement.inspect and settle each one.'],
  [/^The payment is more than|has [\d.]+ open$/, 'The amount is more than the item has open. Check what is already applied to it.'],
  [/^The credit is more than/, 'Credits for a sale cannot add up to more than its invoice. Read the credits already issued with pantry.investigation.inspect.'],
  [/payments or vendor credits allocated/, 'Reverse the bill’s payments first, then the bill on or after those dates.'],
  [/^That record already exists/, 'A record with this name, code or reference already exists. Use that record. Do not add another.'],
  [/^This contact is inactive|(Customer|Vendor) is inactive/, 'Ask the owner to reactivate this contact.'],
]

export async function checked<T>(work: () => Promise<T>) {
  try { return await work() } catch (error) {
    if (!(error instanceof Fault)) throw error
    const code = error.status === 403 ? 'native_denied' : error.status === 404 ? 'record_unavailable'
      : /locked/i.test(error.message) ? 'period_locked'
      : /already records/.test(error.message) ? 'already_recorded'
      : error.status === 409 ? 'books_conflict' : 'invalid_record'
    const [message, next] = refusals[code]
    const held = code === 'already_recorded' && /^(Payment|Journal) ([\w-]+)/.exec(error.message)
    const step = held ? `${next} It is pantry://${held[1].toLowerCase()}/${held[2]}.`
      : nextSteps.find(([pattern]) => pattern.test(error.message))?.[1] ?? next
    throw new ToolRefusal(code, message, { next: step })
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
  count: number; value?: number; currency?: string; source?: unknown; description: string
  body?: Data
  /** For a tool that sends: how many people it writes to, and whether each has had mail from the company before. */
  recipients?: { count: number; known: boolean }
}
type Write = Definition & {
  command: Command; financial?: boolean; statement?: boolean; external?: boolean
  inspect(db: D1Database, args: Data, ctx: ToolContext): Promise<Effect>
  authorized?(scopes: readonly string[]): boolean
  /** Refuses a copy of work the books already hold, once policy allows the write. */
  repeats?(db: D1Database, body: Data): Promise<unknown>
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
    // Only recording the company itself precedes its book currency.
    const currency = effect.currency ?? (await requireEntity(db)).book_currency
    const facts: ClassAndFacts[] = [{ class: 'standard', facts: { measure: effect.count } }]
    if (def.financial) {
      if (!Number.isSafeInteger(effect.value)) throw new ToolRefusal('invalid_amount', 'The amount is outside the supported range.', { next: 'Check the amounts and currency.' })
      facts.push({ class: 'commitment', facts: { measure: effect.value!, currency, counterparty: 'internal' } })
    }
    if (def.statement) facts.push({ class: 'sensitive', facts: { measure: effect.count, kind: 'statement' } })
    if (def.external) facts.push({ class: 'external', facts: { measure: effect.recipients!.count, counterparty: effect.recipients!.known ? 'known' : 'new' } })
    // What the books can already refuse is refused here, before a person is asked to approve it.
    const body = effect.body ?? b
    await rehearse(ctx, command.need, (db, actor) => command.run({ db, actor, env: dispatch.env, request: dispatch.request }, body))
    const digest = await sha256(JSON.stringify([b, effect.source]))
    return { watermark, facts, body, summary: {
      items: [effect.description, 'Evidence ' + digest],
      // Decision facts use cents. The owner summary formats currency units.
      ...(def.financial ? { amount: { value: effect.value! / 100, currency } } : {}),
    } }
  })
  // Each request constructs its own registry. The shared door reclassifies
  // held work and compares the full summary before calling run.
  const plans = new WeakMap<Data, Awaited<ReturnType<typeof prepare>>>()
  return defineTool({
    ...base(def), readOnly: false, classes: def.financial ? ['standard', 'commitment'] : def.statement ? ['standard', 'sensitive'] : def.external ? ['standard', 'external'] : ['standard'],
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
      const row = await checked(async () => {
        await def.repeats?.(ctx.db, body)
        return command.run({ db: ctx.db, actor, env: dispatch.env, request: dispatch.request }, body)
      })
      const result = def.receipt ? def.receipt(row) : { id: row.id }
      const resource = def.resource
      const resources = resource && ctx.scopes.includes(resource.scope)
        ? [{ uri: 'pantry://' + resource.kind + '/' + encodeURIComponent(result.id), name: resource.kind }] : []
      return { result, resources }
    },
  })
}
