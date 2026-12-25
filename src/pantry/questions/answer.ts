// Answering a question. A chosen answer is the owner's yes to the change it
// names: Pantry files the transaction (a category, an invoice or bill payment,
// a transfer), attaches the receipt or keeps the reason, and, when the owner
// says so, makes a bank rule so the next ones file themselves. Words the owner
// wrote are read by the install's model into one of those answers and wait for
// a yes. So does every answer or receipt that comes by email: its From address
// says who it may be from, and a signed-in person settles it. Nothing is ever
// filed without the owner's answer.
import type { Bindings } from '../../auth.server'
import { authority, allowed, who, type Person } from '../access'
import { aiFence, AiHeld, heldBy, heldWords, orHeld, type HeldBy } from '../ai-hold'
import { date, now, optionalText, requireThat, text, uid, moneyText, type Data } from '../core'
import { all, audit, changed, guard, one, periodOpen, q, run, type AuditActor, type Sql } from '../db'
import { documentInsert } from '../contacts'
import { journalReceiptOutstanding } from '../receipts/attachments'
import { matchInput, matchPlan } from '../matching'
import { newRuleStatements, payeeKey } from '../rules'
import { categoryEffect, NetIncome, type Choice } from './checks'
import { modelState, ModelError, readAnswer, type Reading } from './model'
import { AGENT, OPEN, question, say, type Question } from './store'
import { projectedBooks } from '../effects/projection'
import { effectsGuard, previewEffects } from '../effects/preview'

/** Who answered and the authority their write carries: a signed-in person, or the owner by email. */
export type Answerer = { person: Person; audit: AuditActor; authority: (need: 'record' | 'post') => Sql; via: 'app' | 'email' }

export const personAnswerer = (p: Person): Answerer => ({ person: p, audit: who(p), authority: need => authority(p, need), via: 'app' })

/** The owner answering by email: their write needs them still to be this install's active owner. */
export const ownerByEmail = (email: string): Answerer => ({
  person: { kind: 'person', id: '', email, name: '', session: '', role: 'owner', grants: { post: true, lock: true, reopen: true } },
  audit: { email, kind: 'person' },
  authority: () => guard("EXISTS (SELECT 1 FROM oa_operators WHERE lower(email) = ? AND role = 'owner' AND status = 'active')", email),
  via: 'email',
})

/** Email answers retain the invited member's current grants, checked again in the write. */
export async function memberByEmail(db: D1Database, email: string): Promise<Answerer | null> {
  const m = await one(db, "SELECT m.*, p.mask_tin, p.mask_bank, p.revision AS privacy_revision FROM pt_members m JOIN pt_role_privacy p ON p.role = m.role JOIN oa_operators o ON lower(o.email) = m.email AND o.status = 'active' WHERE m.email = ? AND m.active = 1 AND m.role IN ('accountant', 'bookkeeper')", email)
  if (!m) return null
  const person: Person = { kind: 'person', id: '', email, name: m.name, session: '', role: m.role, revision: m.revision, grants: { post: !!m.can_post, lock: !!m.can_lock, reopen: !!m.can_reopen }, policy: { bankAccounts: m.bank_accounts === null ? null : JSON.parse(m.bank_accounts), timePeople: JSON.parse(m.time_people), billLimit: m.bill_limit_cents, paymentLimit: m.payment_limit_cents, journalLimit: m.journal_limit_cents, maskTin: !!m.mask_tin, maskBank: !!m.mask_bank, privacyRevision: m.privacy_revision } }
  return { person, audit: { email, kind: 'person' }, via: 'email', authority: need => {
    requireThat(allowed(person, need), 'This answer needs the posting grant', 403)
    return guard(`EXISTS (SELECT 1 FROM pt_members m JOIN pt_role_privacy p ON p.role = m.role WHERE m.email = ? AND m.active = 1 AND m.role IN ('accountant', 'bookkeeper') AND m.revision = ? AND p.revision = ? AND m.bank_accounts IS ? AND m.bill_limit_cents IS ? AND m.payment_limit_cents IS ? AND m.journal_limit_cents IS ? AND EXISTS (SELECT 1 FROM oa_operators o WHERE lower(o.email) = m.email AND o.status = 'active')${need === 'post' ? ' AND m.can_post = 1' : ''})`, email, m.revision, m.privacy_revision, m.bank_accounts, m.bill_limit_cents, m.payment_limit_cents, m.journal_limit_cents)
  } }
}

/** The email transport carries the same full-book scope as the app. Its
 * authority is native email membership, never an invented browser session. */
export function financialQuestionAllowed(by: Answerer) {
  const p = by.person
  return p.role === 'owner' || (['bookkeeper', 'accountant'].includes(p.role) && p.policy?.bankAccounts == null && !p.policy?.maskBank && !p.policy?.maskTin)
}
function questionScope(by: Answerer) {
  requireThat(financialQuestionAllowed(by), 'This question requires unmasked access to all the books; ask the owner to answer', 403)
}
function answerAmountFence(by: Answerer, qn: Question, c: Choice): Sql[] {
  questionScope(by)
  if (by.person.role === 'owner' || c.action.type === 'posting') return []
  const kind = c.action.type === 'invoice' || c.action.type === 'bill' ? 'payment' : 'journal'
  const amount = Math.abs(qn.amount_cents), limit = by.person.policy?.[`${kind}Limit`]
  requireThat(limit == null || amount <= limit, 'This answer exceeds your approval limit; route it to the owner', 403)
  return [guard(`EXISTS (SELECT 1 FROM pt_members WHERE email = ? AND active = 1 AND revision = ? AND (${kind}_limit_cents IS NULL OR ${kind}_limit_cents >= ?))`, by.person.email, by.person.revision ?? '', amount)]
}

export type Answer = { choice?: string | null; accountId?: string | null; remember?: boolean; note?: string; date?: string; previewToken?: string; document?: { name: string; mediaType: string; bytes: Uint8Array } | null; words?: string; revision?: string }
const CHANGED = 'This question changed; read it again'
export const filesBooks = (c: Choice) => ['category', 'invoice', 'bill', 'transfer', 'posting'].includes(c.action.type)

/** The question's offered answer, or a category the owner picked for a transaction ("something else"). */
async function chosen(db: D1Database, qn: Question, a: Answer): Promise<Choice> {
  if (a.choice) {
    const c = qn.choices.find(x => x.id === a.choice)
    requireThat(c, 'That answer is not one of this question’s answers')
    return c
  }
  requireThat(a.accountId && qn.subject_kind === 'bank-line' && (qn.kind === 'unfiled' || qn.kind === 'unmatched-deposit'), 'Choose one of the answers')
  const account = await one(db, 'SELECT * FROM pt_accounts WHERE id = ?', a.accountId)
  requireThat(account && account.active && !['bank', 'receivable', 'payable', 'retained'].includes(account.subtype), 'Choose an income, expense or equity category')
  return { id: `account:${account.id}`, label: `${account.code} ${account.name}`, effect: await categoryEffect(new NetIncome(db), account, qn.amount_cents, qn.period), action: { type: 'category', accountId: account.id }, learn: true }
}

const settle = (qn: Question, status: string, by: Pick<Answerer, 'audit' | 'via'>, answer: string, result: { kind?: string; id?: string; rule?: string } = {}): Sql[] => [
  q(`UPDATE pt_questions SET status = ?, answer = ?, answered_by = ?, answered_via = ?, answered_at = ?, pending = NULL, result_kind = ?, result_id = ?, rule_id = ?, revision = ? WHERE id = ? AND revision = ? AND status IN ('open', 'confirm')`,
    status, answer.slice(0, 1000), by.audit.email, by.via, now(), result.kind ?? null, result.id ?? null, result.rule ?? null, uid(), qn.id, qn.revision), changed(),
]

/** File the bank line the way the answer says: one match with the new entry or payment it needs. */
async function fileLine(db: D1Database, qn: Question, c: Choice, by: Answerer, selectedDate?: string, preview = false) {
  const line = await one(db, 'SELECT * FROM pt_bank_lines WHERE id = ?', qn.subject_id)
  requireThat(line && !line.removed_at, 'The bank removed this transaction', 409)
  const abs = Math.abs(line.amount_cents), amount = (abs / 100).toFixed(2), into = line.amount_cents > 0, a = c.action
  const day = date(selectedDate ?? line.posted_date, 'Correction date')
  const reading = preview ? await projectedBooks(db, [], { unlocked: true }) : db
  if (a.type === 'posting') return { ...await matchPlan(reading, by.person, { ...matchInput({ bankLineIds: [line.id], journalLineIds: [a.journalLineId], note: `Answer to Pantry's question: ${c.label}` }), proposalId: null }), day, dates: [], lockDates: [line.posted_date] }
  const item = a.type === 'category' ? { type: into ? 'income' : 'fee', amount, accountId: a.accountId, direction: into ? 'in' : 'out', memo: line.description }
    : a.type === 'invoice' ? { type: 'receipt', amount, contactId: a.contactId, date: day, reference: line.reference, allocations: [{ targetId: a.invoiceId, amount }] }
    : a.type === 'bill' ? { type: 'payment', amount, contactId: a.contactId, date: day, reference: line.reference, allocations: [{ targetId: a.billId, amount }] }
    : a.type === 'transfer' ? { type: 'transfer', amount, otherBankAccountId: a.otherBankAccountId, direction: into ? 'in' : 'out', memo: line.description } : null
  requireThat(item, 'This answer does not file a transaction')
  return { ...await matchPlan(reading, by.person, { ...matchInput({ bankLineIds: [line.id], create: [{ ...item, date: day }], note: `Answer to Pantry's question: ${c.label}` }), proposalId: null }), day, dates: [day], lockDates: [line.posted_date] }
}

export async function questionEffects(db: D1Database, id: string, a: Answer, by: Answerer) {
  questionScope(by)
  const qn = await question(db, id)
  requireThat(OPEN.includes(qn.status), 'This question is already answered', 409)
  const c = await chosen(db, qn, a)
  requireThat(filesBooks(c), 'This answer changes no financial report')
  answerAmountFence(by, qn, c)
  const plan = await fileLine(db, qn, c, by, a.date, true)
  return previewEffects(db, { question: qn.id, revision: qn.revision, choice: c.id, remember: !!a.remember, note: optionalText(a.note, 'Note', 500) }, plan, plan.day)
}

/** The financial summary carried by an email confirmation as well as its app card. */
export function effectMessage(e: Data) {
  const { before: b, after: a } = e.bases.accrual
  const changedRows = (before: Data[], after: Data[], field: string) => {
    const byId = new Map(before.map(r => [r.id ?? r.state, r])), toId = new Map(after.map(r => [r.id ?? r.state, r]))
    return [...new Set([...byId.keys(), ...toId.keys()])].map(id => {
      const was = byId.get(id), next = toId.get(id), from = was?.[field] ?? 0, to = next?.[field] ?? 0
      return from === to ? '' : `${(next ?? was)!.name ?? id}: ${moneyText(from)} → ${moneyText(to)}`
    }).filter(Boolean).join('; ') || 'no change'
  }
  const opening = changedRows(b.nextOpening.rows, a.nextOpening.rows, 'net')
  return ` Correction date ${e.date}. Net income ${moneyText(b.profitAndLoss.netIncome)} → ${moneyText(a.profitAndLoss.netIncome)}; trial balance debits ${moneyText(b.trialBalance.debit)} → ${moneyText(a.trialBalance.debit)} and credits ${moneyText(b.trialBalance.credit)} → ${moneyText(a.trialBalance.credit)}; assets ${moneyText(b.balanceSheet.totalAssets)} → ${moneyText(a.balanceSheet.totalAssets)}, liabilities ${moneyText(b.balanceSheet.totalLiabilities)} → ${moneyText(a.balanceSheet.totalLiabilities)}, equity ${moneyText(b.balanceSheet.totalEquity)} → ${moneyText(a.balanceSheet.totalEquity)}; cash change ${moneyText(b.cashFlow.netChange)} → ${moneyText(a.cashFlow.netChange)}; sales tax liability ${moneyText(b.salesTax.ledger.accounts.reduce((n: number, r: Data) => n + r.closing, 0))} → ${moneyText(a.salesTax.ledger.accounts.reduce((n: number, r: Data) => n + r.closing, 0))}; 1099 total ${moneyText(b.contractors.total)} → ${moneyText(a.contractors.total)}.` +
    `\nTrial balance changes: ${changedRows(b.trialBalance.rows, a.trialBalance.rows, 'net')}.` +
    `\nP&L changes: ${changedRows([...b.profitAndLoss.income, ...b.profitAndLoss.expenses], [...a.profitAndLoss.income, ...a.profitAndLoss.expenses], 'amount')}.` +
    `\nBalance sheet changes: ${changedRows([...b.balanceSheet.assets, ...b.balanceSheet.liabilities, ...b.balanceSheet.equity], [...a.balanceSheet.assets, ...a.balanceSheet.liabilities, ...a.balanceSheet.equity], 'amount')}.` +
    `\nCash flow changes: ${changedRows([...b.cashFlow.operating, ...b.cashFlow.investing, ...b.cashFlow.financing], [...a.cashFlow.operating, ...a.cashFlow.investing, ...a.cashFlow.financing], 'amount')}.` +
    `\nSales tax changes: ${changedRows(b.salesTax.ledger.accounts, a.salesTax.ledger.accounts, 'closing')}.` +
    `\n1099 changes: ${changedRows(b.contractors.vendors, a.contractors.vendors, 'box1')}; payment method unrecorded: ${changedRows(b.contractors.vendors, a.contractors.vendors, 'unrecorded')}.` +
    `\nNext opening balances (${a.nextOpening.date}): ${opening}.` +
    (e.locks.length ? ` Reopening required: ${e.locks.map((l: Data) => l.name).join(', ')}.` : '') + (e.issued.length ? ` Issued copies affected: ${e.issued.map((i: Data) => i.name).join(', ')}.` : '')
}

/** A rule for future arrivals from this payee. Existing open lines retain their
 * own questions and previews; approving this answer posts only this answer. */
async function learn(db: D1Database, qn: Question, accountId: string, by: Answerer) {
  const line = (await one(db, 'SELECT * FROM pt_bank_lines WHERE id = ?', qn.subject_id))!, key = payeeKey(line)
  if (!key) return null
  const account = (await one(db, 'SELECT name FROM pt_accounts WHERE id = ?', accountId))!
  const payee = key.toLowerCase().replace(/\b[a-z]/g, ch => ch.toUpperCase())
  const rule = await newRuleStatements(db, { name: `${payee} → ${account.name}`.slice(0, 120), payee, direction: line.amount_cents < 0 ? 'out' : 'in', splits: [{ accountId, percent: '100' }] }, by.audit)
  await run(db, [by.authority('record'), ...rule.statements, q('UPDATE pt_questions SET rule_id = ? WHERE id = ?', rule.id, qn.id),
    say(qn.id, AGENT.email, 'agent', `Learned: a bank rule now files ${payee} ${line.amount_cents < 0 ? 'payments' : 'deposits'} to ${account.name}. Undo any filing, or retire the rule, in Bank → Rules.`)])
  return { id: rule.id }
}

const recordName = (qn: Question) => qn.subject_kind === 'bill' ? 'bill' : 'entry'

/** Keep the original and settle the exact question in the same write. */
export async function attachQuestionReceipt(db: D1Database, qn: Question, file: NonNullable<Answer['document']>, note: string, by: Pick<Answerer, 'audit' | 'via'>, fence: Sql) {
  const doc = await documentInsert({ actor: by.audit }, { ...file, linkedKind: qn.subject_kind, linkedId: qn.subject_id, note: `Sent in answer to Pantry's question${by.via === 'email' ? ' by email' : ''}` })
  return receiptAttached(db, qn, { id: doc.id, name: file.name, sha256: doc.sha256 }, note, by, fence, doc.statements)
}

/** Settle a receipt question with its file. `from` is the address an emailed file arrived from. */
async function receiptAttached(db: D1Database, qn: Question, file: { id: string; name: string; sha256: string }, note: string, by: Pick<Answerer, 'audit' | 'via'>, fence: Sql, link: Sql[], from?: string) {
  requireThat(qn.kind === 'missing-receipt' && OPEN.includes(qn.status), 'This question no longer needs a receipt', 409)
  await run(db, [fence,
    ...(qn.subject_kind === 'journal' ? [guard(journalReceiptOutstanding('?'), qn.subject_id), periodOpen(qn.record_date)] : []),
    ...link, ...settle(qn, 'filed', by, `${from ? `The receipt emailed from ${from}` : 'Sent the receipt'} (${file.name})${note ? `: ${note}` : ''}`, { kind: 'document', id: file.id }),
    say(qn.id, by.audit.email, by.via, from ? `Yes, attach ${file.name}` : `Sent ${file.name}${note ? ` — ${note}` : ''}`),
    say(qn.id, AGENT.email, 'agent', `Attached ${file.name} to the ${recordName(qn)}.`),
    audit(by.audit, 'question.answer', 'question', qn.id, { kind: qn.kind, via: by.via, document: file.id, sha256: file.sha256, ...(from ? { emailedFrom: from } : {}) })])
  return question(db, qn.id)
}

/** Settle a person's question with the words of its answer. */
async function answerKept(db: D1Database, qn: Question, words: string, by: Answerer, from?: string) {
  await run(db, [by.authority('record'), ...settle(qn, 'answered', by, from && from !== by.audit.email ? `By email from ${from}: ${words}` : words),
    say(qn.id, by.audit.email, by.via, from ? 'Yes, keep this answer' : words),
    audit(by.audit, 'question.answer', qn.subject_kind, qn.subject_id, { question: qn.id, via: by.via, ...(from ? { emailedFrom: from } : {}) })])
  return question(db, qn.id)
}

/** How words that a model read land: with the fence that no Pause or Stop came, and whether the thread already has them. */
export type Landing = { fence?: Sql[]; inThread?: boolean }

/** Keep an answer on the question until someone signed in says yes. An emailed one names the address it came from. */
const hold = (qn: Question, said: string, pending: Data, message: string, by: Answerer, { fence = [], inThread = false }: Landing = {}): Sql[] => [
  by.authority('record'), ...fence,
  q("UPDATE pt_questions SET status = 'confirm', pending = ?, revision = ? WHERE id = ? AND revision = ?", JSON.stringify(pending), uid(), qn.id, qn.revision), changed(),
  ...(inThread ? [] : [say(qn.id, by.audit.email, by.via, said)]), say(qn.id, AGENT.email, 'agent', message), audit(AGENT, 'question.read', 'question', qn.id, { via: by.via, read: pending.label }),
]

/** Apply a definite answer. Returns the question as it now stands. */
export async function answer(env: Bindings, db: D1Database, id: string, a: Answer, by: Answerer): Promise<Question> {
  questionScope(by)
  const qn = await question(db, id)
  requireThat(OPEN.includes(qn.status), qn.status === 'resolved' ? 'This no longer needs an answer' : 'This question is already answered', 409)
  requireThat(!a.revision || a.revision === qn.revision, CHANGED, 409)
  const note = optionalText(a.note, 'Note', 500)
  // A receipt sent for a cost without one: kept byte for byte and attached to the record.
  // One sent by email is kept too, and attached once someone signed in says yes.
  if (a.document && by.via === 'email') {
    const { name, mediaType } = a.document, from = by.audit.email, said = `${name}${note ? ` — ${note}` : ''}`
    const doc = await documentInsert({ actor: { email: `mail:${from}` } }, { ...a.document, note: `Emailed from ${from} in answer to Pantry's question` })
    const effect = `Yes attaches it to the ${recordName(qn)}. If it is not the receipt, choose Not that.`
    await run(db, [...doc.statements, ...hold(qn, said, { document: { id: doc.id, name, mediaType, sha256: doc.sha256 }, note, read: said, label: `Attach ${name}`, effect, from },
      `${name} came by email from ${from}. It is kept, and waits for a yes in Pantry before it is attached.`, by)])
    return question(db, id)
  }
  if (a.document) return attachQuestionReceipt(db, qn, a.document, note, by, by.authority('record'))
  const c = await chosen(db, qn, a)
  const said = `${c.label}${note ? ` — ${note}` : ''}`
  // A From header identifies where a proposal should wait, not who has authority to apply it.
  if (by.via === 'email') {
    if (c.action.type === 'no-receipt') requireThat(by.person.role === 'owner' || by.person.grants.post, 'Recording why there is no receipt needs the posting grant', 403)
    return (await awaitYes(db, qn, a.words || said, { choice: c.id, accountId: null, remember: !!a.remember, note }, by)).question
  }
  const base = (status: string, result: { kind?: string; id?: string } = {}) => [...settle(qn, status, by, said, result), say(qn.id, by.audit.email, by.via, a.words ? `${a.words}` : said)]
  switch (c.action.type) {
    case 'category': case 'invoice': case 'bill': case 'transfer': case 'posting': {
      const amountFences = answerAmountFence(by, qn, c)
      const effects = await questionEffects(db, id, a, by)
      requireThat(a.previewToken === effects.token, 'The books, locks, issued reports or correction date changed; review the effects again before filing', 409)
      requireThat(!effects.locks.length, `Reopen ${effects.locks.map(l => l.name).join(', ')} before filing`, 409)
      const plan = await fileLine(db, qn, c, by, effects.date)
      await run(db, [by.authority('record'), ...amountFences, effectsGuard(effects.auditCount), ...plan.statements, ...base('filed', { kind: 'match', id: plan.id }), say(qn.id, AGENT.email, 'agent', `Filed: ${c.label}.${effectMessage(effects)}`),
        audit(by.audit, 'question.answer', 'question', qn.id, { kind: qn.kind, via: by.via, answer: c.label, match: plan.id })])
      if (a.remember && c.action.type === 'category' && c.learn) await learn(db, qn, c.action.accountId, by)
      break
    }
    case 'no-receipt': {
      requireThat(note, 'Say in a few words why there is no receipt')
      // Recording why there is no receipt is the same act as waiving it on the bill or entry, which needs the posting grant.
      requireThat(by.person.role === 'owner' || by.person.grants.post, 'Recording why there is no receipt needs the posting grant', 403)
      if (qn.subject_kind === 'bill') {
        await run(db, [by.authority('post'), q('UPDATE pt_bills SET evidence_waived = ?, revision = ? WHERE id = ? AND evidence_waived IS NULL', `${note} — ${by.audit.email}`, uid(), qn.subject_id), changed(),
          ...base('filed', { kind: 'bill', id: qn.subject_id }), say(qn.id, AGENT.email, 'agent', 'Recorded your reason on the bill.'), audit(by.audit, 'bill.evidence-waived', 'bill', qn.subject_id, { reason: note, question: qn.id })])
      } else await run(db, [by.authority('post'), guard(journalReceiptOutstanding('?'), qn.subject_id), periodOpen(qn.record_date),
        q('INSERT INTO pt_receipt_waivers (entry_id, reason, waived_by, waived_at) VALUES (?, ?, ?, ?)', qn.subject_id, note.slice(0, 300), by.audit.email, now()),
        ...base('filed', { kind: 'journal', id: qn.subject_id }), say(qn.id, AGENT.email, 'agent', 'Recorded your reason on the entry: no receipt needed.'), audit(by.audit, 'receipt.not-needed', 'journal', qn.subject_id, { reason: note, question: qn.id })])
      break
    }
    case 'note': await run(db, [by.authority('record'), ...base('answered'), audit(by.audit, 'question.answer', 'question', qn.id, { kind: qn.kind, via: by.via, answer: c.label })]); break
    case 'dismiss': await run(db, [by.authority('record'), ...base('dismissed'), say(qn.id, AGENT.email, 'agent', 'Understood; Pantry will not ask about this again.'), audit(by.audit, 'question.dismiss', 'question', qn.id, { kind: qn.kind, via: by.via })]); break
  }
  return question(db, id)
}

export type Heard = { result: 'filed' | 'answered' | 'confirm' | 'unclear'; question: Question; message: string }

/**
 * Words the owner wrote, in the app or in a reply. The install's model reads
 * them into one of the question's answers, which then waits for the owner's
 * yes. Without a model the words are kept in the thread and the question stays
 * open for the owner to choose. While Pantry's own AI is held they are kept too:
 * emailed ones wait and are read once when it goes on (`takeUpReplies`, which
 * passes `inThread`); a person in the app is told and chooses an answer.
 */
export async function hear(env: Bindings, db: D1Database, id: string, words: string, by: Answerer, inThread = false): Promise<Heard> {
  questionScope(by)
  const qn = await question(db, id), said = text(words, 'Your answer', 4000)
  requireThat(OPEN.includes(qn.status), 'This question is already answered', 409)
  if (qn.kind === 'accountant') {
    if (by.via === 'app') return { result: 'answered', question: await answerKept(db, qn, said, by), message: 'Answer kept with the record.' }
    const from = by.audit.email, message = `An answer came by email from ${from}. It is kept with the question, and waits for a yes in Pantry before it settles it.`
    await run(db, hold(qn, said, { read: said, label: 'Answer by email', effect: 'Yes keeps it with this record and settles the question. It does not post an entry.', from }, message, by))
    return { result: 'confirm', question: await question(db, id), message }
  }
  const model = await modelState(db, env)
  const unclear = async (message: string, fence: Sql[] = []) => {
    // An emailed reply Pantry cannot read leaves the answer that already waits as it is.
    const waits = by.via === 'email' && qn.status === 'confirm'
    await run(db, [by.authority('record'), ...fence, ...(waits ? [] : [q("UPDATE pt_questions SET status = 'open', pending = ?, revision = ? WHERE id = ? AND revision = ?", qn.pending?.waits ? JSON.stringify({ waits: qn.pending.waits }) : null, uid(), qn.id, qn.revision), changed()]),
      ...(inThread ? [] : [say(qn.id, by.audit.email, by.via, said)]), say(qn.id, AGENT.email, 'agent', message)])
    return { result: 'unclear' as const, question: await question(db, id), message }
  }
  if (!('config' in model)) return unclear(`Pantry keeps your words, but reads answers in your own words only with an AI model (${'unavailable' in model ? model.unavailable : model.missing}) Choose one of the answers, or a category.`)
  const held = async (holder: HeldBy): Promise<Heard> => {
    if (by.via === 'app') return unclear(`${heldWords[holder]} Your words are kept here. Choose one of the answers, or a category.`)
    const message = 'This answer is kept and not read yet: Pantry’s own AI stands still. It is read once when the AI goes on. Someone signed in can also choose an answer now.'
    const waits = { words: [qn.pending?.waits?.words, said].filter(Boolean).join('\n\n').slice(0, 4000), from: by.audit.email }
    await run(db, [by.authority('record'), q("UPDATE pt_questions SET pending = json_set(COALESCE(pending, '{}'), '$.waits', json(?)), revision = ? WHERE id = ? AND revision = ?", JSON.stringify(waits), uid(), qn.id, qn.revision), changed(),
      ...(inThread ? [] : [say(qn.id, by.audit.email, by.via, said)]), say(qn.id, AGENT.email, 'agent', message)])
    return { result: 'unclear', question: await question(db, id), message }
  }
  const stopped = await heldBy(env)
  if (stopped) return held(stopped)
  const accounts = await all(db, 'SELECT * FROM pt_accounts ORDER BY code'), fence = [await aiFence(env)]
  let read
  try { read = await readAnswer(model.config, qn, qn.choices, accounts, said) }
  catch (e) { return unclear(`Pantry could not read your answer: ${e instanceof ModelError ? e.message : 'the AI model failed.'} Choose one of the answers instead.`) }
  try {
    if (!read.understood) return await unclear(`Pantry could not tell what it was${read.note ? ` (${read.note})` : ''}. Choose one of the answers, or say what the money was for.`, fence)
    return await awaitYes(db, qn, said, read, by, { fence, inThread })
  } catch (error) {
    // A Pause or Stop came while the model read: its answer is not used.
    const holder = await orHeld(env, error) instanceof AiHeld && await heldBy(env)
    if (holder) return held(holder)
    throw error
  }
}

/** The owner's words, read into one answer that waits for their yes. */
export async function awaitYes(db: D1Database, qn: Question, said: string, read: Omit<Reading, 'understood'>, by: Answerer, landing: Landing = {}): Promise<Heard> {
  const c = await chosen(db, qn, { choice: read.choice, accountId: read.accountId })
  const pending: Data = { choice: read.choice, accountId: read.accountId, remember: read.remember && !!c.learn, note: read.note, read: said, label: c.label, effect: c.effect, ...(by.via === 'email' ? { from: by.audit.email } : {}) }
  let message = `I read that as: ${c.label}. ${c.effect}${pending.remember ? ' And from now on, the same for this payee.' : ''} Nothing changes until you say yes.`
  await run(db, hold(qn, said, pending, message, by, landing))
  if (filesBooks(c)) {
    pending.effects = await questionEffects(db, qn.id, pending, by)
    pending.date = pending.effects.date; pending.previewToken = pending.effects.token
    message += effectMessage(pending.effects)
    const current = await question(db, qn.id)
    await run(db, [by.authority('record'), q("UPDATE pt_questions SET pending = ? WHERE id = ? AND revision = ? AND status = 'confirm'", JSON.stringify(pending), qn.id, current.revision), changed()])
  }
  return { result: 'confirm', question: await question(db, qn.id), message }
}

/** A signed-in person's yes (or no) to an answer read from words, or one that came by email. */
export async function confirm(env: Bindings, db: D1Database, id: string, revision: unknown, yes: boolean, by: Answerer): Promise<Question> {
  questionScope(by)
  const qn = await question(db, id)
  requireThat(qn.status === 'confirm' && qn.pending, 'There is nothing waiting for your yes on this question', 409)
  // Another reply may have changed what waits since this person read it.
  requireThat(revision === qn.revision, CHANGED, 409)
  if (!yes) {
    await run(db, [by.authority('record'), q("UPDATE pt_questions SET status = 'open', pending = NULL, revision = ? WHERE id = ? AND revision = ?", uid(), qn.id, qn.revision), changed(),
      say(qn.id, by.audit.email, by.via, 'Not that.'), say(qn.id, AGENT.email, 'agent', `Understood; nothing changed.${qn.pending.document ? ' The file stays in Documents.' : ''} Choose an answer, or tell Pantry in other words.`)])
    return question(db, id)
  }
  const p = qn.pending
  if (qn.kind === 'accountant') return answerKept(db, qn, p.read, by, p.from)
  if (p.document) return receiptAttached(db, qn, p.document, p.note, by, by.authority('record'),
    [q('UPDATE pt_documents SET linked_kind = ?, linked_id = ? WHERE id = ? AND linked_kind IS NULL', qn.subject_kind, qn.subject_id, p.document.id), changed()], p.from)
  return answer(env, db, id, { choice: p.choice, accountId: p.accountId, remember: p.remember, note: p.note, date: p.date, previewToken: p.previewToken, revision: qn.revision }, by)
}
