import { authority, who } from './access'
import { cents, moneyText, monthBounds, now, requireThat, text } from './core'
import { all, assertOpen, audit, guard, one, periodOpen, q, run } from './db'
import { documentStatements } from './documents'
import { cancelled } from './gusto/questions'
import { STATES } from './states'
import { csvRows } from './statement-files'
import { requireEntity } from './settings'
import type { Command } from './context'

const TITLES = {
  '941-wages': 'Form 941 wages',
  '941-taxes': 'Form 941 taxes',
  'suta-wages': 'State unemployment wages',
  'suta-taxes': 'State unemployment taxes',
  'liability-payments': 'Payroll liability payments',
} as const

type Kind = keyof typeof TITLES
type EvidenceTotal = { kind: Kind; state: string; accountIds: string[]; providerCents: number }
type Account = { id: string; code: string; name: string; type: string; subtype: string }
type LedgerAccount = Account & { net: number; payments: number; mixedCash: 0 | 1; payrollLiability: 0 | 1 }
type PayRun = { id: string; date: string; entryId: string | null; problem: string | null }
type Evidence = { revision: string; fileName: string; uploadedAt: string; sha256: string; documentId: string | null; totals: EvidenceTotal[] }
type Snapshot = { evidence: string | null; runs: string; ledger: string }

export const isQuarterEnd = (period: string) => /-(03|06|09|12)$/.test(period)

function quarterBounds(period: string) {
  const { end } = monthBounds(period)
  requireThat(isQuarterEnd(period), 'Choose a calendar quarter ending in March, June, September or December')
  const month = String(Number(period.slice(5)) - 2).padStart(2, '0')
  return { start: `${period.slice(0, 4)}-${month}-01`, end }
}

// The lock rechecks this same snapshot. A liability amendment backed entirely
// by cash is a payment or refund. Mixed funding needs separate journal lines
// in a separate entry before the cash portion can be determined.
const SNAPSHOT = `
WITH window(start, end, period) AS (VALUES (?, ?, ?)),
report AS (
  SELECT p.*, d.id AS document_id FROM pt_payroll_evidence p JOIN window w ON p.period = w.period
  LEFT JOIN pt_documents d ON d.id = p.revision AND d.linked_kind = 'payroll-evidence' AND d.linked_id = p.period
    AND d.sha256 = p.file_sha256 AND d.erased_at IS NULL
),
pay_runs AS (
  SELECT p.uuid AS id, p.check_date AS day, p.entry_id, CASE
    WHEN ${cancelled} THEN NULL
    WHEN p.status <> 'booked' THEN COALESCE(NULLIF(p.reason, ''), 'Payroll is held')
    WHEN e.status IS NOT 'posted' OR reversal.entry_date <= w.end THEN 'Payroll journal is missing or reversed'
    WHEN p.reason <> '' THEN p.reason
  END AS problem
  FROM pt_gusto_payrolls p JOIN window w ON p.check_date BETWEEN w.start AND w.end
  LEFT JOIN pt_journal_entries e ON e.id = p.entry_id
  LEFT JOIN pt_journal_entries reversal ON reversal.id = e.reversed_by_id
),
mapped AS (
  SELECT DISTINCT account.value AS id FROM report,
    json_each(report.totals) total, json_each(total.value, '$.accountIds') account
),
known_liabilities AS (
  SELECT m.id FROM mapped m JOIN pt_accounts a ON a.id = m.id AND a.type = 'liability'
  UNION
  SELECT liabilities_account_id FROM pt_gusto
  UNION
  SELECT l.account_id FROM pt_gusto_payrolls p JOIN window w ON p.check_date <= w.end
  JOIN pt_journal_lines l ON l.entry_id = p.entry_id
  JOIN pt_accounts a ON a.id = l.account_id AND a.type = 'liability'
),
quarter_entries AS (
  SELECT e.id,
    SUM(CASE WHEN a.subtype = 'bank' AND a.type = 'asset' THEN l.debit_cents - l.credit_cents ELSE 0 END) AS cash,
    SUM(CASE WHEN a.subtype = 'bank' AND a.type = 'asset' THEN 0 ELSE l.debit_cents END) AS other_debits,
    SUM(CASE WHEN a.subtype = 'bank' AND a.type = 'asset' THEN 0 ELSE l.credit_cents END) AS other_credits,
    CASE WHEN counterpart.entry_date BETWEEN w.start AND w.end THEN 1 ELSE 0 END AS cancelled
  FROM (SELECT DISTINCT l.entry_id FROM pt_journal_lines l
    WHERE l.account_id IN (SELECT id FROM mapped UNION SELECT id FROM known_liabilities)) relevant
  JOIN pt_journal_entries e ON e.id = relevant.entry_id
  JOIN window w ON e.entry_date BETWEEN w.start AND w.end
  JOIN pt_journal_lines l ON l.entry_id = e.id
  JOIN pt_accounts a ON a.id = l.account_id
  LEFT JOIN pt_journal_entries counterpart ON counterpart.id = COALESCE(e.reverses_id, e.reversed_by_id)
  WHERE e.status = 'posted'
  GROUP BY e.id
),
liability_movements AS (
  SELECT l.account_id, e.id, SUM(l.debit_cents - l.credit_cents) AS movement
  FROM quarter_entries e JOIN pt_journal_lines l ON l.entry_id = e.id
  WHERE l.account_id IN (SELECT id FROM known_liabilities) AND e.cancelled = 0
  GROUP BY l.account_id, e.id
),
payments AS (
  SELECT m.account_id,
    SUM(CASE WHEN e.cash < 0 AND m.movement > 0 AND e.other_credits = 0 THEN m.movement
             WHEN e.cash > 0 AND m.movement < 0 AND e.other_debits = 0 THEN m.movement ELSE 0 END) AS amount,
    MAX(CASE WHEN (e.cash < 0 AND m.movement > 0 AND e.other_credits > 0)
               OR (e.cash > 0 AND m.movement < 0 AND e.other_debits > 0) THEN 1 ELSE 0 END) AS mixed_cash
  FROM liability_movements m JOIN quarter_entries e ON e.id = m.id
  GROUP BY m.account_id
),
balances AS (
  SELECT a.id, a.code, a.name, a.type, a.subtype,
    COALESCE(SUM(l.debit_cents - l.credit_cents), 0) AS net,
    COALESCE(p.amount, 0) AS payments, COALESCE(p.mixed_cash, 0) AS mixed_cash,
    CASE WHEN k.id IS NOT NULL AND COUNT(l.id) > 0 THEN 1 ELSE 0 END AS payroll_liability
  FROM pt_accounts a
  LEFT JOIN known_liabilities k ON k.id = a.id
  LEFT JOIN payments p ON p.account_id = a.id
  LEFT JOIN (pt_journal_lines l JOIN quarter_entries e ON e.id = l.entry_id) ON l.account_id = a.id
  WHERE k.id IS NOT NULL OR a.id IN (SELECT id FROM mapped)
  GROUP BY a.id
)
SELECT
  (SELECT json_object('revision', revision, 'fileName', file_name, 'uploadedAt', uploaded_at, 'sha256', file_sha256,
    'documentId', document_id, 'totals', json(totals)) FROM report) AS evidence,
  (SELECT json_group_array(json_object('id', id, 'date', day, 'entryId', entry_id, 'problem', problem) ORDER BY day, id) FROM pay_runs) AS runs,
  (SELECT json_group_array(json_object('id', id, 'code', code, 'name', name, 'type', type, 'net', net,
    'subtype', subtype, 'payments', payments, 'mixedCash', mixed_cash, 'payrollLiability', payroll_liability) ORDER BY code, id) FROM balances) AS ledger`

async function quarterSnapshot(db: D1Database, period: string) {
  const { start, end } = quarterBounds(period)
  return (await one<Snapshot>(db, SNAPSHOT, start, end, period))!
}

export async function payrollTieOut(db: D1Database, period: string) {
  return comparePayroll(period, await quarterSnapshot(db, period))
}

function compatibleAccount(a: Account, kind: Kind) {
  const liability = a.type === 'liability' && !['bank', 'payable'].includes(a.subtype)
  if (kind === 'liability-payments') return liability
  return a.type === 'expense' || (kind.endsWith('-taxes') && liability)
}

function comparePayroll(period: string, snapshot: Snapshot) {
  const evidence: Evidence | null = snapshot.evidence === null ? null : JSON.parse(snapshot.evidence)
  const runs: PayRun[] = JSON.parse(snapshot.runs), ledger: LedgerAccount[] = JSON.parse(snapshot.ledger)
  const accounts = new Map(ledger.map(a => [a.id, a]))
  const totals = (evidence?.totals ?? []).map(total => {
    const mapped = total.accountIds.map(id => accounts.get(id))
    const issue = mapped.some(a => !a || !compatibleAccount(a, total.kind)) ? 'uses a missing or incompatible ledger account'
      : mapped.some(a => a?.mixedCash) ? 'has a mixed cash journal. Review the ledger and record the payment separately' : null
    const ledgerCents = issue ? null : mapped.reduce((sum, account) => {
      const a = account!
      return sum + (total.kind === 'liability-payments' ? a.payments : a.type === 'liability' ? a.payments - a.net : a.net)
    }, 0)
    return { ...total, label: TITLES[total.kind] + (total.state ? ` (${total.state})` : ''),
      accounts: mapped.map(a => a ? `${a.code} ${a.name}` : 'Missing account'), issue,
      ledgerCents, differenceCents: ledgerCents === null ? null : ledgerCents - total.providerCents }
  })
  const paymentAccounts = new Set(totals.filter(t => t.kind === 'liability-payments').flatMap(t => t.accountIds))
  const liabilities = ledger.filter(a => a.payrollLiability)
  const missingPayments = evidence ? liabilities.filter(a => !paymentAccounts.has(a.id)) : []
  const active = !!evidence || runs.length > 0 || liabilities.length > 0
  const mismatches = totals.filter(t => t.differenceCents !== 0)
  const problems = [
    ...(!evidence && active ? ['Upload the quarter’s payroll payment, Form 941 and state unemployment totals.'] : []),
    ...missingPayments.map(a => `Payment evidence is missing for ${a.code} ${a.name}.`),
    ...mismatches.map(t => t.differenceCents === null ? `${t.label} · ${t.accounts.join(', ')} · ${t.issue}.`
      : `${t.label} · ${t.accounts.join(', ')} · ledger ${moneyText(t.ledgerCents!)}, provider ${moneyText(t.providerCents)}, difference ${moneyText(t.differenceCents)}.`),
  ]
  const affectedRuns = runs.filter(p => p.problem || problems.length)
  const items = affectedRuns.map(p => ({ kind: 'gusto-payroll', id: p.id, label: `${p.date} · ${p.id}${p.problem ? ` · ${p.problem}` : ''}` }))
  const ok = !problems.length && !items.length
  const detail = [...problems, ...items.map(i => i.label)].join(' ') ||
    (evidence ? `${evidence.fileName} · ${totals.length} provider totals tie to the posted ledger.` : 'Nothing to compare for this quarter: no pay run came from a payroll provider and no payroll liability moved. Wages booked straight from the bank as a cost are in the books and are not checked here.')
  return { period, active, evidence: evidence && { revision: evidence.revision, fileName: evidence.fileName,
      uploadedAt: evidence.uploadedAt, sha256: evidence.sha256, documentId: evidence.documentId },
    totals, runs: affectedRuns, problems, check: { key: 'payroll-tie-out', title: 'Quarterly payroll ties to provider evidence', ok, detail, items } }
}

export async function payrollCloseGuard(db: D1Database, period: string) {
  const { start, end } = quarterBounds(period)
  const snapshot = await quarterSnapshot(db, period)
  requireThat(comparePayroll(period, snapshot).check.ok, 'Resolve the quarterly payroll differences before locking', 409)
  return guard(`EXISTS (SELECT 1 FROM (${SNAPSHOT}) WHERE evidence IS ? AND runs = ? AND ledger = ?)`,
    start, end, period, snapshot.evidence, snapshot.runs, snapshot.ledger)
}

async function evidenceTotals(db: D1Database, content: string) {
  const [header, ...rows] = csvRows(content).map(row => row.map(cell => cell.trim()))
  requireThat(header?.length === 4 && header.join(',') === 'kind,state,account_codes,amount' && rows.length <= 150,
    'Use the CSV header kind,state,account_codes,amount and at most 150 totals')
  const chart = new Map((await all<Account & { revision: string }>(db, 'SELECT id, code, name, type, subtype, revision FROM pt_accounts')).map(a => [a.code, a]))
  const revisions = new Map<string, string>()
  const seen = new Set<string>(), states = new Set<string>(), stateAccounts = new Set<string>()
  const totals = rows.map((row, i) => {
    const [kind, state, codes, amount] = row, label = `Row ${i + 2}`
    requireThat(row.length === 4 && Object.hasOwn(TITLES, kind), `${label} needs a supported kind, state, account codes and amount`)
    const metric = kind as Kind, isState = metric.startsWith('suta-'), isPayment = metric === 'liability-payments'
    requireThat(isState ? STATES.includes(state) : state === '', `${label} needs a US state code for unemployment totals and a blank state otherwise`)
    if (isState) states.add(state)
    const accountCodes = codes.split('|').map(code => code.trim())
    requireThat(accountCodes.length <= 20 && new Set(accountCodes).size === accountCodes.length && (!isPayment || accountCodes.length === 1),
      `${label} needs distinct account codes and one account per liability payment total`)
    const accountIds = accountCodes.map(code => {
      const a = chart.get(code)
      requireThat(a && compatibleAccount(a, metric),
        `${label}: ${code || 'account code'} must identify a ${isPayment ? 'liability' : metric.endsWith('-taxes') ? 'payroll expense or tax liability' : 'wage expense'} account`)
      if (isState) {
        const key = `${metric}:${a.id}`
        requireThat(!stateAccounts.has(key), `${label} reuses an account for different states’ unemployment totals`)
        stateAccounts.add(key)
      }
      revisions.set(a.id, a.revision)
      return a.id
    })
    const key = isPayment ? `${kind}:${accountIds[0]}` : `${kind}:${state}`
    requireThat(!seen.has(key), `${label} repeats a provider total`)
    seen.add(key)
    return { kind: metric, state, accountIds, providerCents: cents(amount, `${label} amount`, { zero: true, signed: true }) }
  })
  requireThat(seen.has('941-wages:') && seen.has('941-taxes:') && states.size > 0 &&
    [...states].every(s => seen.has(`suta-wages:${s}`) && seen.has(`suta-taxes:${s}`)),
  'Include Form 941 wages and taxes and both unemployment totals for every state reported')
  return { totals, revisions }
}

export const uploadPayrollEvidence: Command = { need: 'record', async run(c, b) {
  requireThat(c.actor.kind === 'person' && ['owner', 'accountant'].includes(c.actor.role), 'Only the owner or accountant uploads payroll evidence', 403)
  requireThat((await requireEntity(c.db)).book_currency === 'USD', 'US payroll evidence requires USD books', 409)
  const period = text(b.period, 'Quarter end'), { end } = quarterBounds(period)
  const fileName = text(b.fileName, 'CSV filename', 160), content: unknown = b.content
  requireThat(/^[^/\\\r\n]+\.csv$/i.test(fileName), 'Choose a CSV file')
  requireThat(typeof content === 'string' && content.trim() && content.length <= 64_000, 'Choose a UTF-8 CSV file with at most 64,000 bytes')
  const bytes = new TextEncoder().encode(content)
  requireThat(bytes.length <= 64_000, 'Choose a UTF-8 CSV file with at most 64,000 bytes')
  await assertOpen(c.db, end)
  const previous = b.revision == null ? null : text(b.revision, 'Evidence revision', 100)
  const { totals, revisions } = await evidenceTotals(c.db, content)
  const source = await documentStatements(c.actor.email, { name: fileName, mediaType: 'text/csv', bytes, linkedKind: 'payroll-evidence', linkedId: period })
  const revision = source.id
  await run(c.db, [authority(c.actor, 'record'), periodOpen(end),
    guard("EXISTS (SELECT 1 FROM pt_entity WHERE id = 1 AND book_currency = 'USD')"),
    guard('(SELECT revision FROM pt_payroll_evidence WHERE period = ?) IS ?', period, previous),
    guard('NOT EXISTS (SELECT 1 FROM json_each(?) r LEFT JOIN pt_accounts a ON a.id = r.key WHERE a.revision IS NOT r.value)',
      JSON.stringify(Object.fromEntries(revisions))),
    ...source.statements,
    q(`INSERT INTO pt_payroll_evidence (period, totals, file_name, file_sha256, uploaded_by, uploaded_at, revision)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(period) DO UPDATE SET totals = excluded.totals, file_name = excluded.file_name,
       file_sha256 = excluded.file_sha256, uploaded_by = excluded.uploaded_by, uploaded_at = excluded.uploaded_at,
       revision = excluded.revision`,
    period, JSON.stringify(totals), fileName, source.sha256, c.actor.email, now(), revision),
    audit(who(c.actor), 'payroll.evidence-upload', 'payroll-evidence', period, { revision, documentId: source.id, sha256: source.sha256 })])
  return payrollTieOut(c.db, period)
} }
