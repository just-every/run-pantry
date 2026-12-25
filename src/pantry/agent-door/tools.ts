import type { Bindings } from '../../auth.server'
import {
  defineTool, preparedRead, ToolRefusal, type ClassAndFacts, type JsonSchemaObject,
  type ToolContext, type ToolDefinition,
} from '../../modules/agent-door/index.ts'
import { must } from '../access'
import type { Command } from '../context'
import { Fault, sha256, type Data } from '../core'
import { one } from '../db'
import { CurrencyRefusal } from '../currency/foreign'
import { COUNT_LATER } from '../journal-tax'
import { requireEntity } from '../settings'
import { bookkeeper, rehearse, requireDelegation } from './authority'
import { ownerSummary, readSummary, type OwnerWords } from './owner-words'
import { askFor, missingGrants, namingGrants, reads, type Grant, type Kind } from './read-grants'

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
  provider_unavailable: ['The payment provider did not confirm.', 'Nothing in the books changed. Try again in a few minutes. If it keeps failing, ask the owner to check the connection.'],
  invalid_record: ['Pantry could not validate this record.', 'Check the dates, amounts and source references.'],
}

// Say what to do about a native refusal without repeating its amounts or names.
export type NextStep = [message: RegExp, next: string]
const nextSteps: NextStep[] = [
  [/^Set up the business/, 'The company has no business details yet. Record them with pantry.company.record, or ask the owner to enter them.'],
  [/^The business is already set up/, 'The company is set up. Ask the owner to change business details in Settings.'],
  [/^Resolve before importing|rows were refused|changed since your preview/, 'Run pantry.move_in.preview again with exactly the arguments you will stage, clear every check and refused row, and use the fingerprint it returns. Move-in needs empty books and one import at a time: read pantry.move_in.inspect for one already started, then continue or undo it.'],
  [/^These files hold/, 'The files of one move can hold up to 500 KB together. Leave out generalLedger, keep it with the old records, and preview again.'],
  [/^This credit opens when/, 'A person signs off the opening balances first. Then apply the credit.'],
  [/^This item is in another currency/, 'Reverse this payment, then record it again against the item with foreignAmount: pantry.receipt.record for an invoice, pantry.bill.payment.record for a bill.'],
  [/^This item is in the book currency/, 'fee, rate, foreignAmount and exchangeAccountId belong to an item in another currency. Here give amount only, as the full sum the item was settled with. When a payment service kept a fee, the bank line is smaller: match it to this record with pantry.match.record and give the fee under create.'],
  [/^Allocations exceed/, 'The credit or payment has less left than this amount, and may already be applied. Read what remains first.'],
  [/^The opening balances are posted/, 'A person has signed off the opening balances, so the move is final. Correct it with an ordinary entry.'],
  [/^Records entered after the import|^An imported record has changed/, 'Someone has worked on the imported records. Ask the owner before removing anything.'],
  [/^Some of these hours are not waiting/, 'Leave hoursBilled out: the refusal then lists the hours that still wait for this customer.'],
  [/^separateFrom names no equal entry/, 'Leave separateFrom out. Use it only after a refusal, with the journal ID that the refusal names.'],
  [/^Entry does not balance/, 'Total debits must equal total credits. Correct the line amounts.'],
  [/needs either a debit or a credit$/, 'Give each line either a debit or a credit.'],
  [/is a control account/, 'Receivables and payables change only through invoices, bills and their payments. Bring open items from earlier books through move-in.'],
  [/account not found or inactive|choose an active (income|expense)|^Choose an active bank account|^Wrong account type/, 'Use an active account ID of the right type from pantry.books.inspect: income for sales and bank income, expense for fees, expense or asset for bills, subtype bank for a bank account.'],
  [/^Bank account not found/, 'bankAccountId takes an ID from banks in pantry.books.inspect, not a ledger account ID from accounts. An account that is not under banks, such as a cash tin, cannot take a receipt or bill payment: record a cash sale or cash purchase with pantry.journal.record instead of an invoice or bill. Give a line for VAT or GST in it taxCode, taxSide and taxNet, so that pantry.tax.inspect counts it.'],
  [/unknown or retired sales tax code|^Every invoice line needs a tax code/, 'Use a tax code ID from pantry.books.inspect, or exempt where the owner says no sales tax applies. Add a missing VAT or GST rate with pantry.tax.code.record. Ask the owner to add a US sales tax rate.'],
  [/choose an active VAT or GST code|choose the VAT or GST code/, 'Use a tax code ID with a country from pantry.books.inspect, or add one with pantry.tax.code.record.'],
  [/tax does not match its code/, 'Give each line’s amount before tax and the tax the supplier printed for it. Check that the code has the rate on the bill.'],
  [/a tax line needs its code|the tax side is|amount before tax (is required|must be|cannot be|is too)/, 'Give the line for the tax all three: taxCode, taxSide as sales or purchases, and taxNet, the amount before tax. A line without tax takes none of them.'],
  [/choose an active tax code\. Purchases/, 'Use an active tax code ID from pantry.books.inspect. The purchases side takes one with a country. Add a missing VAT or GST rate with pantry.tax.code.record.'],
  [/charges no tax, so no tax line/, 'A zero-rated or exempt sale or purchase has no tax line, so leave the code out. Record a reverse charge as a supplier bill with pantry.bill.record.'],
  [/put the tax on the account of its code/, 'Give taxCode only to the line for the tax itself, on the tax account of that code. pantry.books.inspect names it. Sales and costs go on lines of their own without a code.'],
  [/the tax does not fit its amount before tax/, 'taxNet is the amount before tax, not the total with tax. Leave out of it any part sold or bought without tax. Use one line for each rate.'],
  [/^(The rate must|A zero-rated or exempt code|Enter the rate for this treatment|Rate is a percentage)/, 'Give a percentage such as 23 or 13.5. Leave rate out for zero and exempt. For reverse-charge give the rate the company would have been charged.'],
  [/^Choose a time zone by its name/, 'Ask the owner where the company works and give that place’s zone name, such as Australia/Sydney or Europe/Dublin.'],
  [/^Enter a two-letter country code/, 'Use the country’s two-letter code, such as IE or AU. The owner adds US state sales tax codes in Pantry.'],
  [/^Choose an active account with the tax role/, 'Read the accounts with pantry.books.inspect and give the ID of one with subtype tax. Add one with pantry.account.record if there is none.'],
  [/^Issue the invoice before sending/, 'Only an issued invoice can be sent. Issue it with pantry.invoice.issue.'],
  [/^This invoice is paid/, 'Nothing is owed on this invoice, so there is nothing to send.'],
  [/^This invoice is void/, 'Do not send it. Send the invoice that replaced it, if there is one.'],
  [/^Reminders for this invoice are stopped/, 'Do not send it. Ask the owner, who can send it or start its reminders again.'],
  [/^The customer already has this invoice another way/, 'Do not email it. Someone recorded the day the customer got it, and its reminders follow from that. Ask the owner if the customer needs a copy.'],
  [/^This invoice already counts as sent/, 'Nothing is left to record. Its reminders already follow the company’s schedule.'],
  [/^Give a day from the invoice date/, 'Use the day the customer got the invoice, not before its own date and not in the future.'],
  [/^Issue the invoice before recording/, 'Only an issued invoice can be recorded as given to the customer. Issue it with pantry.invoice.issue.'],
  [/^This invoice is being paid/, 'Do not send it. Read the invoice, and ask the owner if it is disputed.'],
  [/^Add the customer's email address|is not an email address$/, 'The customer has no usable billing email. Ask the owner to add it to the customer.'],
  [/^Pantry already reads payouts/, 'The owner connected Stripe under Connections and Pantry books its payouts itself. Match the bank line to the posting with pantry.statement.inspect and pantry.match.record.'],
  [/^Give (the payout as one of|payout with)|^The file has no lines for this payout/, 'Give one of stripe, file or lines. With file or lines also give payout, with the ID the file uses for it.'],
  [/^(Line|Row|Transaction) \d+|^Two payout lines|^The file and the payout/, 'Check that line’s sign, currency, fee and net against the processor’s own record. Sales are positive, refunds and disputes negative. Give each line once.'],
  [/^This payout is already in the books|^A line is already in the books inside/, 'Pantry holds this payout or line with other figures. Send the lines exactly as before, or ask the owner which record is right.'],
  [/^Payout line not found/, 'Record the payout with pantry.payout.record first. Its answer lists each line ID.'],
  [/ was sold in \w{3}\. Record its receipt/, 'This invoice is in another currency, and the line cannot say how much of that it settled. Record the receipt with pantry.receipt.record: amount is the line’s gross and foreignAmount what the customer paid. Then give its ID here as receiptId.'],
  [/ was sold in \w{3}\. Record its refund/, 'This sale is in another currency, and the line cannot say how much of that went back. Record the refund with pantry.refund.record: amount is the line’s gross and foreignAmount what the customer got back. Then give its ID here as refundId.'],
  [/^Name one invoice, credit, bill/, 'Give one of invoiceId, creditId, billId, receiptId or refundId, or an accountId alone.'],
  [/^Pantry’s Stripe connection has not finished/, 'Nothing was recorded. Pantry follows open payments by itself. Send the same payout again in an hour, and ask the owner to check the Stripe connection if it still fails after three days.'],
  [/^That receipt or refund is|^Pantry’s Stripe connection recorded|^Choose a receipt for money/, 'Read the payout again with pantry.payout.record: a waiting line names the record that fits it. A receipt matched to a statement line reached the bank by itself and is not part of a payout.'],
  [/^This would give up /, 'Settle the line without accountId: it pays what it paid and the rest stays open on the record. A receipt typed for more than the line is reversed first and recorded with the line’s amount. Ask the owner whether to write the rest off in Pantry or to raise the limit.'],
  [/^The (receipt|refund) is .* and the line is/, 'The two amounts differ. Give the account for the difference as accountId, or choose another record.'],
  [/^Settle to an income|^Choose (an issued|a posted|a credit)|^Fees: /, 'Money received settles an issued invoice, money sent back an issued credit, and money the processor took a posted bill. Read the IDs with pantry.investigation.inspect and accounts with pantry.books.inspect.'],
  [/ has nothing open$|^The money received for/, 'That record cannot take this money. Read what is applied to it, then choose another or issue the missing credit.'],
  [/^Match does not balance/, 'The postings and new items must total the bank lines. Compare them with pantry.statement.inspect, then add the missing fee or income or choose other postings.'],
  [/is already matched/, 'A chosen line or posting is already matched. Read its match with pantry.statement.inspect.'],
  [/matched to a bank statement line/, 'Undo the bank match with pantry.match.undo first.'],
  [/^(Reconcile the statement|Statement (opening|lines total)|The books show|Cleared books|Correct the opening|Bank balance)|statement lines? not matched|removed by the bank/, 'Read the blockers and the difference with pantry.statement.inspect and settle each one.'],
  [/^The payment is more than|has [\d.]+ open$/, 'The amount is more than the item has open. Check what is already applied to it.'],
  [/^The credit is more than/, 'Credits for a sale cannot add up to more than its invoice. Read the credits already issued with pantry.investigation.inspect.'],
  [/exchange revaluation depends on/, 'The month end already counted what was open that day. Date the correction on or after the first day of the next month.'],
  [/^Enter \w{3} per one foreign unit|^Rate is outside/, 'Give the rate as a plain decimal with at most eight places: the book currency one unit of the other currency costs.'],
  [/two-decimal (foreign )?currency/, 'Give the three-letter code of a listed currency other than the book currency.'],
  [/active expense account for the bank fee/, 'Use an active expense account ID from pantry.books.inspect for the fee.'],
  [/^The fee is as large/, 'fee is only the part the bank kept, in the book currency.'],
  [/payments or vendor credits allocated/, 'Reverse the bill’s payments first, then the bill on or after those dates.'],
  [/^That record already exists/, 'A record with this name, code or reference already exists. Use that record. Do not add another.'],
  [/is before the books start and counts in their first month/, 'This date is before the books start and counts in their first month, which is locked. If the day is wrong, use one in an open month. If it belongs in the opening balances, ask the accountant to have the first month reopened.'],
  [/^This contact is inactive|(Customer|Vendor) is inactive/, 'Ask the owner to reactivate this contact.'],
]

/** `steps` are a tool's own answers, read before the shared ones. */
export async function checked<T>(work: () => Promise<T>, steps: NextStep[] = []) {
  try { return await work() } catch (error) {
    if (error instanceof CurrencyRefusal) throw new ToolRefusal(error.code, error.message, { next: error.next })
    if (!(error instanceof Fault)) throw error
    const code = error.status === 403 ? 'native_denied' : error.status === 404 ? 'record_unavailable'
      : /locked/i.test(error.message) ? 'period_locked'
      : /already records/.test(error.message) ? 'already_recorded'
      : error.status === 409 ? 'books_conflict' : error.status === 502 ? 'provider_unavailable' : 'invalid_record'
    const [message, next] = refusals[code]
    const held = code === 'already_recorded' && /^(Payment|Journal|Refund) ([\w-]+)/.exec(error.message)
    const step = held && /without its tax code/.test(error.message)
      ? `pantry://journal/${held[2]} is this entry without its tax code. Do not post the money again. If the tax reports do not count its tax yet, ${COUNT_LATER} If this is separate money of the same amount, call again with a new idempotency_key and separateFrom set to ${held[2]}.`
      : held && /already records this entry/.test(error.message)
      ? `Read pantry://journal/${held[2]} before deciding. If this is a second, separate purchase, call pantry.journal.record again with the same arguments, a new idempotency_key and separateFrom set to ${held[2]}. The memo can stay the same.`
      : held ? `${next} It is pantry://${held[1].toLowerCase()}/${held[2]}.`
      : [...steps, ...nextSteps].find(([pattern]) => pattern.test(error.message))?.[1] ?? next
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

/** `asked` is what an owner reads where their policy holds this read. Without it they read the arguments as the agent sent them. */
export function readTool({ asked, ...def }: Definition & { asked?(b: Data, db: D1Database): Promise<OwnerWords> }, read: (b: Data, ctx: ToolContext) => Promise<{ result: Data; count: number }>) {
  const reader = preparedRead((b: Data, ctx: ToolContext) => checked(() => read(b, ctx)))
  return defineTool({
    ...base(def), readOnly: true, classes: ['standard'],
    ...(asked ? { summary: async (b: Data, ctx: ToolContext) => readSummary(await asked(b, ctx.db)) } : {}),
    async classify(b, ctx) {
      const { count } = await reader.prepare(b, ctx)
      return [{ class: 'standard', facts: { measure: count } }]
    },
    async run(b, ctx) { return { result: (await reader.take(b, ctx)).result } },
  })
}

/** When this call was first made, or now. A held call is judged by what people had confirmed then, so one yes never closes the others that wait. */
export async function askedAt({ db, agent, idempotencyKey }: ToolContext) {
  const call = await one(db, 'SELECT created_at FROM agent_door_calls WHERE agent=? AND key=?', agent.id, idempotencyKey)
  return new Date(call?.created_at ?? Date.now()).toISOString()
}

export type Dispatch = { env: Bindings; request: Request; seq: number }
type Effect = OwnerWords & {
  count: number; value?: number; currency?: string; source?: unknown
  /** What a company limit counts, where that is not the sum the owner reads. */
  limit?: { value: number; currency?: string }
  body?: Data
  /** For a tool that sends or starts mail: how many people get it, and whether each has had mail from the company before. */
  recipients?: { count: number; known: boolean } | null
}
type Write = Definition & {
  command: Command; financial?: boolean; statement?: boolean; external?: boolean
  /** The command moves money at a provider. */
  money?: boolean
  steps?: NextStep[]
  /** A new way of writing to customers. The first of its kind waits for the owner, also where policy lets the call run. */
  standing?: { words: Record<string, string>; kind(args: Data, ctx: ToolContext): Promise<string | null> }
  inspect(db: D1Database, args: Data, ctx: ToolContext): Promise<Effect>
  /** Grants this call needs beside its own scope. */
  alsoNeeds?: Grant[]
  /** Refuses a copy of work the books already hold, once policy allows the write. */
  repeats?(db: D1Database, body: Data): Promise<unknown>
  receipt?(row: Data): Data
  resource?: { scope: string; kind: Kind }
  /** The reads that give the IDs this call takes and what a refusal turns on. A refusal names the ones the grant lacks. */
  evidence?: (Kind | Grant)[]
  /** The reads the step after this one needs. The answer names the ones the grant lacks. */
  nextReads?: Kind[]
}

export function writeTool(dispatch: Dispatch, def: Write): ToolDefinition {
  const { command } = def, valued = def.money ? 'money' : def.financial ? 'commitment' : null
  const grants = (kinds: (Kind | Grant)[]) => kinds.map(kind => typeof kind === 'string' ? reads[kind].scope : kind.scope).join(', ')
  const prepare = async (b: Data, ctx: ToolContext) => namingGrants(ctx.scopes, def.evidence ?? [], () => checked(async () => {
    const { db } = ctx
    const watermark = (await one(db, 'SELECT coalesce(max(rowid),0) AS n FROM pt_audit'))!.n
    requireDelegation(ctx, command.need)
    const effect = await def.inspect(db, b, ctx)
    // Only recording the company itself precedes its book currency.
    const currency = effect.currency ?? (await requireEntity(db)).book_currency
    const facts: ClassAndFacts[] = [{ class: 'standard', facts: { measure: effect.count } }]
    if (valued) {
      if (!Number.isSafeInteger(effect.value)) throw new ToolRefusal('invalid_amount', 'The amount is outside the supported range.', { next: 'Check the amounts and currency.' })
      facts.push({ class: valued, facts: { measure: effect.limit?.value ?? effect.value!, currency: effect.limit?.currency ?? currency, counterparty: def.money ? 'known' : 'internal' } })
    }
    if (def.statement) facts.push({ class: 'sensitive', facts: { measure: effect.count, kind: 'statement' } })
    if (effect.recipients) facts.push({ class: 'external', facts: { measure: effect.recipients.count, counterparty: effect.recipients.known ? 'known' : 'new' } })
    // What the books can already refuse is refused here, before a person is asked to approve it.
    const body = effect.body ?? b
    await rehearse(ctx, command.need, (db, actor) => command.run({ db, actor, env: dispatch.env, request: dispatch.request, rehearsal: true }, body))
    const digest = await sha256(JSON.stringify([b, effect.source]))
    return { watermark, facts, body, summary: ownerSummary(effect, valued ? effect.value : undefined, currency, digest) }
  }, def.steps))
  // Each request constructs its own registry. The shared door reclassifies
  // held work and compares the full summary before calling run.
  const plans = new WeakMap<Data, Awaited<ReturnType<typeof prepare>>>()
  return defineTool({
    ...base(def), description: def.description + (def.evidence ? ` Read its evidence with ${grants(def.evidence)}.` : '') + (def.nextReads ? ` The next step needs ${grants(def.nextReads)}.` : ''),
    readOnly: false, classes: valued ? ['standard', valued] : def.statement ? ['standard', 'sensitive'] : def.external ? ['standard', 'external'] : ['standard'],
    async classify(b, ctx, completed) {
      const lacking = missingGrants(ctx.scopes, def.alsoNeeds ?? [])
      if (lacking.missingGrants) {
        throw new ToolRefusal('native_denied', refusals.native_denied[0], { next: askFor(lacking.missingGrants), ...lacking })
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
    ...(def.standing ? { standing: { words: def.standing.words, kind: def.standing.kind } } : {}),
    async run(b, ctx) {
      const plan = plans.get(b)
      if (!plan) throw new ToolRefusal('evidence_unavailable', 'The reviewed evidence is unavailable.', { next: 'Inspect the current records before proceeding.' })
      plans.delete(b)
      const { body, watermark } = plan
      const actor = bookkeeper(ctx, command.need, dispatch.seq, watermark)
      must(actor, command.need)
      const row = await namingGrants(ctx.scopes, def.evidence ?? [], () => checked(async () => {
        await def.repeats?.(ctx.db, body)
        return command.run({ db: ctx.db, actor, env: dispatch.env, request: dispatch.request }, body)
      }, def.steps))
      const resource = def.resource
      const result: Data = { ...(def.receipt ? def.receipt(row) : { id: row.id }),
        ...missingGrants(ctx.scopes, [...(resource ? [resource.kind] : []), ...(def.nextReads ?? [])]) }
      const resources = resource && ctx.scopes.includes(resource.scope)
        ? [{ uri: 'pantry://' + resource.kind + '/' + encodeURIComponent(result.id), name: resource.kind }] : []
      return { result, resources }
    },
  })
}
