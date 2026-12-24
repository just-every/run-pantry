import { dimensionTags } from '../dimensions'
// Gusto payrolls, posted by themselves. Pantry reads each processed payroll
// with its totals from the connected company, posts it as one balanced entry
// on its check date, and matches the entry's bank lines to Gusto's debit(s)
// when they arrive. A payroll is posted once however often it is read again.
import type { Bindings } from '../../auth.server'
import { authority, pantry, who, type Actor } from '../access'
import { addDays, Fault, now, requireThat, uid, moneyText, type Data } from '../core'
import { all, audit, changed, one, q, run, type Sql } from '../db'
import { entryStatements } from '../journal'
import { entryMatch, matchEntry } from '../provider-match'
import { open, seal } from '../feeds/vault'
import { availability, gusto, GustoError, type Payroll } from './client'
import { payrollEntry, type PayrollEntry, type Role } from './entry'
import { changedSince, entryFree, goneSince, handEntries, mayRecord, payrollQuestions } from './questions'

const EVERY_MS = 6 * 3600_000, LEASE_MS = 5 * 60_000
const today = () => new Date().toISOString().slice(0, 10)

export async function gustoSettings(db: D1Database):Promise<Data|null> {
  const row=await one(db, 'SELECT * FROM pt_gusto WHERE id = 1')
  return row?{...row,dimension_mapping:Object.fromEntries((await all(db,'SELECT * FROM pt_payroll_dimensions')).map(r=>[r.role,dimensionTags(r)]))}:null
}

/** A working access token: the stored one, or a refreshed pair saved before it is used. */
export async function accessToken(env: Bindings, db: D1Database, g: Data) {
  if (Date.parse(g.access_expires_at) > Date.now() + 60_000) {
    const token = await open(env.SESSION_SECRET, g.access_sealed)
    if (token) return token
  }
  const refresh = await open(env.SESSION_SECRET, g.refresh_sealed)
  if (!refresh) throw new Fault(409, 'This Gusto connection was made by another installation; connect Gusto again here.')
  let tokens
  try { tokens = await gusto(env).refresh(refresh) } catch (e) {
    if (e instanceof GustoError && e.status >= 400 && e.status < 500) throw new Fault(409, 'Gusto no longer accepts this connection (it was revoked or expired); connect Gusto again.')
    throw e
  }
  // The old refresh token is spent: the new pair is stored first, guarded on the one it replaced.
  await run(db, [q('UPDATE pt_gusto SET access_sealed = ?, refresh_sealed = ?, access_expires_at = ? WHERE id = 1 AND refresh_sealed = ?',
    await seal(env.SESSION_SECRET, tokens.access_token), await seal(env.SESSION_SECRET, tokens.refresh_token), new Date(Date.now() + tokens.expires_in * 1000).toISOString(), g.refresh_sealed), changed()])
  return tokens.access_token
}

const uuidOf = (p: Payroll) => String(p.payroll_uuid ?? p.uuid)

function bookStatements(g: Data, p: Payroll, e: PayrollEntry, entryId: string, bankLedger: string): Sql[] {
  const account: Record<Role, string> = { wages: g.wages_account_id, taxes: g.taxes_account_id, benefits: g.benefits_account_id, reimbursements: g.reimbursements_account_id, liabilities: g.liabilities_account_id, bank: bankLedger }
  const period = p.pay_period?.start_date && p.pay_period?.end_date ? ` for ${p.pay_period.start_date} to ${p.pay_period.end_date}` : ''
  const by = pantry('gusto').email
  return entryStatements({ id: entryId, date: p.check_date, memo: `Gusto ${p.off_cycle ? 'off-cycle ' : ''}payroll paid ${p.check_date}${period}`, sourceKind: 'bank', sourceId: uuidOf(p), preparedBy: by, preparedKind: 'import',
    lines: e.lines.map(l => ({ ...g.dimension_mapping?.[l.role],accountId: account[l.role], debit: Math.max(l.signed, 0), credit: Math.max(-l.signed, 0), memo: l.memo })) }, by)
}

const row = (p: Payroll, e: PayrollEntry, status: 'booked' | 'held', reason: string, entryId: string | null) =>
  q(`INSERT INTO pt_gusto_payrolls (uuid, check_date, period_start, period_end, off_cycle, gross_cents, employer_tax_cents, withheld_cents, net_cents, debit_cents, status, reason, entry_id, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (uuid) DO UPDATE SET check_date = excluded.check_date, gross_cents = excluded.gross_cents, employer_tax_cents = excluded.employer_tax_cents, withheld_cents = excluded.withheld_cents, net_cents = excluded.net_cents, debit_cents = excluded.debit_cents, status = excluded.status, reason = excluded.reason, entry_id = excluded.entry_id, read_at = excluded.read_at
    WHERE pt_gusto_payrolls.status <> 'booked' OR EXISTS (SELECT 1 FROM pt_journal_entries WHERE id = pt_gusto_payrolls.entry_id AND reversed_by_id IS NOT NULL)`,
    uuidOf(p), p.check_date, p.pay_period?.start_date ?? null, p.pay_period?.end_date ?? null, p.off_cycle ? 1 : 0, e.gross, e.employerTaxes, e.withheld, e.net, e.debit, status, reason, entryId, now())

/** The batch that posts one payroll, once. */
function postPayroll(g: Data, p: Payroll, e: PayrollEntry, bankLedger: string): Sql[] {
  const entryId = uid()
  return [...bookStatements(g, p, e, entryId, bankLedger), row(p, e, 'booked', '', entryId), changed(),
    audit(pantry('gusto'), 'gusto.payroll', 'gusto-payroll', uuidOf(p), { checkDate: p.check_date, gross: e.gross, employerTaxes: e.employerTaxes, withheld: e.withheld, net: e.net, debit: e.debit })]
}

/** Gusto's figures as a payroll row keeps them, or null when it sent none that can be read. */
function figures(p: Payroll): Data | null {
  const e = payrollEntry(p.totals)
  const read = { uuid: uuidOf(p), check_date: p.check_date, gross_cents: e.gross, employer_tax_cents: e.employerTaxes, withheld_cents: e.withheld, net_cents: e.net, debit_cents: e.debit }
  return p.totals && !Object.values(read).some(Number.isNaN) ? read : null
}

/** What a person said about one waiting payroll: the entry that records it, or none, to post it now. */
export type PayrollAnswer = { payroll: Data; entryId: string | null; actor: Actor }

async function settle(db: D1Database, g: Data, p: Payroll | undefined, { payroll, entryId, actor }: PayrollAnswer, bankLedger: string) {
  const said = (detail: Data) => [authority(actor, 'record'), audit(who(actor), 'gusto.payroll-decide', 'gusto-payroll', payroll.uuid, detail)]
  if (entryId) {
    requireThat((await handEntries(db, g, payroll)).some(e => e.id === entryId), 'That entry was reversed or records another payroll; reload and choose again', 409)
    const f = p && figures(p) || payroll
    return run(db, [...said({ entryId, ...(p ? {} : { gone: true }) }), entryFree(entryId, payroll.uuid),
      q("UPDATE pt_gusto_payrolls SET status = 'booked', reason = '', entry_id = ?, check_date = ?, gross_cents = ?, employer_tax_cents = ?, withheld_cents = ?, net_cents = ?, debit_cents = ?, read_at = ? WHERE uuid = ? AND entry_id IS ?",
        entryId, f.check_date, f.gross_cents, f.employer_tax_cents, f.withheld_cents, f.net_cents, f.debit_cents, now(), payroll.uuid, payroll.entry_id), changed()])
  }
  requireThat(p, 'Gusto no longer lists this payroll, so there is nothing to post', 409)
  requireThat(!payroll.live, `Entry ${payroll.entry_number} still records this payroll; reverse it first, then post the payroll`, 409)
  const e = payrollEntry(p.totals)
  requireThat(e.ok, e.reason, 409)
  return run(db, [...said({ post: true }), ...postPayroll(g, p, e, bankLedger)])
}

type Window = { start: string; end: string }
/** Processed payrolls since `from`, read in windows Gusto allows (a year at most each), and the windows read to their last page. */
async function processedPayrolls(env: Bindings, token: string, company: string, from: string) {
  const client = gusto(env), payrolls: Payroll[] = [], whole: Window[] = []
  // Gusto filters on the pay period, which starts before the check date.
  for (let start = addDays(from, -45); start <= today(); start = addDays(start, 365)) {
    const end = [addDays(start, 364), today()].sort()[0]
    for (let page = 1; page <= 20; page++) {
      const list = await client.payrolls(token, company, start, end, page)
      payrolls.push(...list)
      if (list.length < 100) { whole.push({ start, end }); break }
    }
  }
  return { payrolls, whole }
}

/** Compare each posted payroll with what Gusto lists now. A difference asks a person and never touches the entry; agreement ends the question.
 *  One is missing only if its whole pay period was read, from the company it came from, and nobody kept it. */
async function comparePosted(db: D1Database, company: string, listed: Payroll[], whole: Window[]) {
  const posted = await all(db, `SELECT p.*, e.number AS entry_number,
      (SELECT json_extract(d.detail, '$.companyUuid') FROM pt_audit d WHERE d.action = 'gusto.connect' AND d.at <= p.read_at ORDER BY d.at DESC LIMIT 1) AS company,
      EXISTS (SELECT 1 FROM pt_audit d WHERE d.action = 'gusto.payroll-decide' AND d.subject_id = p.uuid AND json_extract(d.detail, '$.entryId') = p.entry_id AND json_extract(d.detail, '$.gone') = 1) AS kept
    FROM pt_gusto_payrolls p JOIN pt_journal_entries e ON e.id = p.entry_id WHERE p.status = 'booked'`)
  const current = new Map(listed.map(p => [uuidOf(p), figures(p)]))
  for (const p of posted) {
    const f = current.get(p.uuid)
    const first = p.period_start ?? p.check_date, last = p.period_end ?? p.check_date
    const reason = f ? changedSince(p, f) : current.has(p.uuid) || !whole.some(w => first >= w.start && last <= w.end) || p.company !== company ? p.reason : p.kept ? '' : goneSince(p)
    if (reason !== p.reason) await run(db, [q("UPDATE pt_gusto_payrolls SET reason = ?, read_at = ? WHERE uuid = ? AND status = 'booked' AND entry_id = ?", reason, now(), p.uuid, p.entry_id)])
  }
}

/** Read processed payrolls and post each one not yet posted. One reader at a time. An answer to a waiting payroll is taken first. */
export async function syncPayrolls(env: Bindings, db: D1Database, answer?: PayrollAnswer) {
  const claim = await db.prepare('UPDATE pt_gusto SET claim_until = ? WHERE id = 1 AND bank_account_id IS NOT NULL AND (claim_until IS NULL OR claim_until < ?)').bind(new Date(Date.now() + LEASE_MS).toISOString(), now()).run()
  if (claim.meta.changes !== 1) return { claimed: false, error: '', refusal: '' }
  const counts = { read: 0, booked: 0, held: 0, matched: 0 }
  let error = '', refusal = ''
  try {
    const g = (await gustoSettings(db))!, token = await accessToken(env, db, g)
    const bank = (await one(db, 'SELECT * FROM pt_bank_accounts WHERE id = ?', g.bank_account_id))!
    const seen = new Set<string>()
    const { payrolls, whole } = await processedPayrolls(env, token, g.company_uuid, g.payrolls_from)
    const listed = payrolls.filter(p => p.processed && !p.external && !seen.has(uuidOf(p)) && seen.add(uuidOf(p)))
      .sort((a, b) => a.check_date.localeCompare(b.check_date))
    if (answer) try { await settle(db, g, listed.find(p => uuidOf(p) === answer.payroll.uuid), answer, bank.account_id) } catch (x) {
      if (!(x instanceof Fault)) throw x
      refusal = x.message
    }
    await comparePosted(db, g.company_uuid, listed, whole)
    const known = new Map((await all(db, 'SELECT uuid, status FROM pt_gusto_payrolls')).map(r => [r.uuid, r.status]))
    for (const p of listed.filter(p => p.check_date >= g.payrolls_from && known.get(uuidOf(p)) !== 'booked')) {
      counts.read++
      const e = payrollEntry(p.totals)
      if (!e.ok) { await run(db, [row(p, e, 'held', e.reason, null)]); counts.held++; continue }
      // While it was held somebody may have posted it by hand, as Pantry asks.
      const alike = known.has(uuidOf(p)) ? (await handEntries(db, g, figures(p)!)).filter(x => x.alike) : []
      if (alike.length) { await run(db, [row(p, e, 'held', mayRecord(alike), null)]); counts.held++; continue }
      try {
        await run(db, postPayroll(g, p, e, bank.account_id))
        counts.booked++
      } catch (x) {
        if (!(x instanceof Fault)) throw x
        if ((await one(db, 'SELECT status FROM pt_gusto_payrolls WHERE uuid = ?', uuidOf(p)))?.status === 'booked') continue
        await run(db, [row(p, e, 'held', x.message, null)]); counts.held++
      }
    }
    counts.matched = await matchPayrolls(db)
  } catch (e) {
    error = e instanceof Fault || e instanceof GustoError ? e.message : String((e as Error)?.message ?? e)
    if (!(e instanceof Fault || e instanceof GustoError)) console.error('Pantry Gusto payrolls failed:', e)
  }
  await run(db, [q('UPDATE pt_gusto SET synced_at = ?, sync_error = ?, claim_until = NULL WHERE id = 1', now(), error)])
  return { claimed: true, ...counts, error, refusal }
}

/** Posted payrolls whose bank debits are not matched yet, matched where one set of lines fits. */
export async function matchPayrolls(db: D1Database) {
  const g = await one(db, 'SELECT bank_account_id FROM pt_gusto WHERE id = 1')
  if (!g?.bank_account_id) return 0
  const open_ = await all(db, `SELECT p.uuid, p.check_date, p.debit_cents, p.entry_id FROM pt_gusto_payrolls p WHERE p.status = 'booked' AND p.check_date >= ?
    AND NOT EXISTS (SELECT 1 FROM pt_journal_lines l JOIN pt_match_postings m ON m.journal_line_id = l.id WHERE l.entry_id = p.entry_id)`, addDays(today(), -120))
  let matched = 0
  for (const p of open_) if (await matchEntry(db, { entryId: p.entry_id, bankAccountId: g.bank_account_id, day: p.check_date, before: 6, after: 2, hint: /gusto/i, note: `Matched automatically: Gusto payroll paid ${p.check_date}, ${moneyText(p.debit_cents)} debited` })) matched++
  return matched
}

/** Due work: read payrolls every few hours. */
export async function syncDuePayrolls(env: Bindings, db: D1Database) {
  if (!availability(env).available) return
  const g = await one(db, 'SELECT bank_account_id, synced_at FROM pt_gusto WHERE id = 1')
  if (!g?.bank_account_id || (g.synced_at && Date.parse(g.synced_at) > Date.now() - EVERY_MS)) return
  await syncPayrolls(env, db)
}

export async function payrollsView(db: D1Database) {
  const g = await one(db, 'SELECT * FROM pt_gusto WHERE id = 1'), waiting = await payrollQuestions(db)
  const rows = await all(db, 'SELECT * FROM pt_gusto_payrolls ORDER BY check_date DESC, uuid LIMIT 50')
  const older = waiting.filter(w => !rows.some(r => r.uuid === w.uuid))
  return Promise.all([...rows, ...older].map(async r => {
    const asked = waiting.find(w => w.uuid === r.uuid)
    return { ...r, match: await entryMatch(db, r.entry_id), ...(asked ? { question: asked.question, live: asked.live, choices: g ? await handEntries(db, g, r) : [] } : {}) }
  }))
}
