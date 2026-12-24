import { readableTimes } from './display-time'
import { Help } from './help'
import { CloseBoard, ReviewTasks } from './close-workflow'
// Close: calculated checks, reviewed tasks, the lock, and reopening by request and approval.
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Action, Card, Chip, command, Field, Form, Loading, PageHead, Table, day, monthName, thisMonth, moneyText, useShared, useView, useWho, type D } from './kit'
import { Icon } from './icons'
import { invoiceHref } from './estimate-progress'
import { CaptureButtons } from './receipt-capture'
import { YearEnd } from './year-end'
import { RecognitionSchedules } from './recognition-schedules'
import { RecurringJournals } from './recurring-journals'
import { MonthQuestions } from './questions'
import { ContinuousChecks } from './continuous-checks'
import { PayrollTieOut } from './payroll-tie-out'

/** Every entry keeps its receipt: spending and bills without one, each with "add receipt" right here. */
function ReceiptsCard({ s, onChange }: { s: D; onChange: () => Promise<void> }) {
  const can = useShared().state.actor.can, [waiving, setWaiving] = useState<string | null>(null), open = s.status !== 'locked'
  const bills = s.checks.find((c: D) => c.key === 'evidence')?.items ?? []
  const cards: D[] = s.checks.find((c: D) => c.key === 'card-receipts')?.items ?? []
  const count = s.receipts.missing.length + bills.length
  // The list holds every entry without a receipt, so say how many of them the month waits for.
  const asked = new Set([...cards.map(c => c.id), ...s.questions.filter((q: D) => q.kind === 'missing-receipt' && ['open', 'confirm'].includes(q.status)).map((q: D) => q.subject_id)])
  const needed = bills.length + s.receipts.missing.filter((m: D) => asked.has(m.id)).length
  return <div id="close-receipts"><Card title={<><Icon name="receipt" /> Receipts</>} actions={count ? <Chip tone="warn">{count} without a receipt</Chip> : <Chip tone="good">Every entry has its receipt</Chip>}>
    {open && count > 0 && <p className="hint">{needed ? `The month cannot close until ${needed === count ? (count === 1 ? 'this one has' : 'each of these has') : `${needed} of these ${needed === 1 ? 'has' : 'have'}`} a receipt or a reason: every bill, each larger card charge and what Pantry asked about.${needed < count ? ' The others can stay as they are.' : ''}` : 'None of these keeps the month from closing.'}</p>}
    <Table heads={['Date', 'Entry', 'Amount', '']} figures={[2]} empty={s.receipts.waived.length ? `Every entry in ${monthName(s.id)} has its receipt or a recorded reason.` : `Every entry in ${monthName(s.id)} has its receipt.`}>
      {s.receipts.missing.map((m: D) => {
        const charges = cards.filter(c => c.id === m.id)
        return <tr key={m.id}><td>{day(m.entry_date)}</td><td>{m.memo}{m.number ? <small className="sub"> · entry {m.number}</small> : null}
          {charges.length > 0 && <small className="sub"> · {charges.map(c => `${c.card} ending ${c.last4}`).join(', ')}</small>}</td><td className="fig">{moneyText(m.amount_cents)}</td>
        <td>{open && can.record && <div className="row-actions"><span className="hint">Add receipt</span><CaptureButtons compact target={{ kind: 'journal', id: m.id }} onDone={onChange} />
          {can.post && (waiving === m.id
            ? <Form label="Save reason" submit={b => command('receipt.not-needed', { entryId: m.id, ...b })} onDone={async () => { setWaiving(null); await onChange() }} className="inline-form"><Field label="Why no receipt" name="reason" required /></Form>
            : <button type="button" className="btn btn-link" onClick={() => setWaiving(m.id)}>No receipt needed</button>)}</div>}</td></tr>
      })}
      {bills.map((b: D) => <tr key={b.id}><td>{day(b.date)}</td><td>Bill {b.label}</td><td className="fig">{moneyText(b.amount_cents)}</td><td>{open && can.record && <div className="row-actions"><span className="hint">Add receipt</span><CaptureButtons compact target={{ kind: 'bill', id: b.id }} onDone={onChange} /></div>}</td></tr>)}
    </Table>
    {s.receipts.waived.length > 0 && <p className="hint">No receipt needed: {s.receipts.waived.map((w: D) => `${w.memo} (${w.reason})`).join('; ')}.</p>}
  </Card></div>
}

/** A waiting draft opens where a person can decide it: an invoice and a bill under Sales & bills, a journal under Books. */
const DraftLinks = ({ items }: { items: D[] }) => <>{items.slice(0, 5).map((d, n) => <span key={d.id}>{n > 0 && ', '}<a href={d.kind === 'invoice' ? invoiceHref(d.id) : d.kind === 'bill' ? '/app/sales?tab=bills' : '/app/books'}>{`Open ${d.label || d.kind}`}</a></span>)}{items.length > 5 && ` and ${items.length - 5} more`}</>
const LINK: Record<string, string> = { 'stripe-clearing': '/app/settings/stripe', 'card-sales': '/app/settings/stripe', 'card-sales-twice': '/app/settings/stripe', bank: '/app/bank', feeds: '/app/bank', drafts: '/app/books', evidence: '/app/sales', subledgers: '/app/reports', 'trial-balance': '/app/reports', proposals: '/app/agents', 'year-end-1099': '/app/reports?report=contractors', 'year-end-payroll': '/app/settings/payroll', questions: '/app/questions' }
const CLOSE_ANCHORS: Record<string, string> = { 'routine-evidence': '#review-tasks', recognition: '#recognition', 'card-receipts': '#close-receipts', 'payroll-tie-out': '#payroll-tie-out', 'year-end-payroll-tie-out': '#fiscal-year-end' }

export function Close() {
  const shared = useShared(), who = useWho(), [period, setPeriod] = useState(() => new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).get('period') ?? shared.state.overview.closing ?? thisMonth())
  const validPeriod = /^\d{4}-(0[1-9]|1[0-2])$/.test(period)
  const { data: s, error, reload } = useView<D>(validPeriod ? `close/${period}` : null)
  const can = shared.state.actor.can
  const [basis, otherBasis] = shared.state.settings?.entity?.tax_method === 'cash' ? ['cash', 'accrual'] : ['accrual', 'cash']
  const { data: board, reload: reloadBoard } = useView<D>(validPeriod ? `close-board?year=${period.slice(0, 4)}` : null)
  const refresh = async () => { await reload(); await reloadBoard(); await shared.reload() }
  const pending = s?.requests.find((r: D) => r.status === 'pending')
  if (!validPeriod) return <><PageHead title="Close — period not found" /><Card title="Period not found"><p>This address does not name a close period. Use a month in YYYY-MM format, such as {thisMonth()}, or open the current close.</p><a className="btn btn-primary" href="/app/close">Open current close</a></Card></>
  return <>
    <PageHead title={<>Close — {monthName(period)}</>} chip={s && (s.status === 'locked' ? <Chip tone="info"><Icon name="lock" /> Locked</Chip> : s.ready ? <Chip tone="good">Ready to lock</Chip> : <Chip tone="warn">In progress</Chip>)}
      actions={<div className="field inline"><label htmlFor="close-period">Period</label><input id="close-period" type="month" value={period} onChange={e => e.target.value && setPeriod(e.target.value)} /></div>} />
    {board && <CloseBoard board={board} period={period} select={setPeriod} />}
    {!s ? <Loading error={error} what="the close" /> : <div className="split split-wide-left">
      <div className="stack">
        <Card title="Close checklist" actions={s.checks.every((c: D) => c.ok) ? <Chip tone="good">All checks passed</Chip> : <Chip tone="warn">{s.checks.filter((c: D) => !c.ok).length} to resolve</Chip>}>
          <Help label="Before locking"><p>Every check must pass and every review task be done before the period locks. A lock stops all changes dated in the period, by people and agents alike.</p></Help>
          <Table heads={['Check', 'Status', 'Details']}>
            {s.checks.map((c: D) => <tr key={c.key}><td><strong>{c.title}</strong></td><td>{c.ok ? <Chip tone="good">Passed</Chip> : <Chip tone="bad">Not yet</Chip>}</td><td>{readableTimes(c.detail)} {!c.ok && (c.key === 'drafts' ? <DraftLinks items={c.items} /> : CLOSE_ANCHORS[c.key] ? <a href={CLOSE_ANCHORS[c.key]}>Open</a> : <Link to={LINK[c.key]}>Open</Link>)}</td></tr>)}
          </Table>
        </Card>
        {s.payrollTieOut && <PayrollTieOut key={period} value={s.payrollTieOut} locked={s.status === 'locked'} onChange={refresh} />}
        <ContinuousChecks />
        <RecurringJournals />
        <div id="recognition"><RecognitionSchedules to={s.end} onChange={refresh} /></div>
        <MonthQuestions questions={s.questions} month={monthName(period)} onDone={refresh} />
        <div id="review-tasks"><ReviewTasks key={period} s={s} canRecord={can.record} onChange={refresh} /></div>
        <ReceiptsCard s={s} onChange={async () => { await reload(); await shared.reload() }} />
        {s.notes.length > 0 && <Card title="Approved notes">{s.notes.map((n: D) => <div key={n.id} className="note"><strong>{n.kind === 'variance' ? 'Variance explanation' : 'Close packet'}</strong><p>{n.body || JSON.parse(n.evidence).join('; ')}</p><small>Approved by {who(n.approved_by)}, {day(n.approved_at)}</small></div>)}</Card>}
      </div>
      <div className="stack">
        <Card title={<><Icon name="lock" /> Period lock</>}>
          {s.openBefore.length > 0 && <div className="callout callout-warn">
            <strong>{s.openBefore.length === 1 ? `${monthName(s.openBefore[0])} is still open` : `${s.openBefore.length} earlier months are still open, from ${monthName(s.openBefore[0])}`}</strong>
            <span>Anything dated there changes the balances {monthName(period)} starts from. Lock {s.openBefore.length === 1 ? 'it' : 'them'} too.</span>
            <button type="button" className="btn btn-link" onClick={() => setPeriod(s.openBefore[0])}>Open {monthName(s.openBefore[0])}</button>
          </div>}
          {s.beforeStart.length > 0 && <div className="callout callout-warn">
            <strong>{s.beforeStart.length === 1 ? '1 entry is' : `${s.beforeStart.length} entries are`} dated before your books start</strong>
            <span>{s.beforeStart.some((e: D) => e.after_lock) ? `Posted after ${monthName(period)} was locked, ${s.beforeStart.length === 1 ? 'it' : 'some'} changed the balances the month starts from.` : `The balances ${monthName(period)} starts from include ${s.beforeStart.length === 1 ? 'it' : 'them'}.`} Ask your accountant whether {s.beforeStart.length === 1 ? 'it belongs' : 'they belong'} there.</span>
            <ul>{s.beforeStart.map((e: D) => <li key={e.id}>Entry {e.number} · {day(e.date)} · {e.memo}{e.after_lock ? ' · after the lock' : ''}</li>)}</ul>
          </div>}
          {s.status === 'locked' ? <>
            <div className="lock-note"><span className="lock-disc"><Icon name="lock" /></span><p><strong>Locked by {who(s.period.locked_by)} on {day(s.period.locked_at)}.</strong> Nothing dated {day(s.start)} to {day(s.end)} can change.</p></div>
            <p><a className="btn btn-secondary" href={`/api/pantry/package/${period}/accountant-package.zip?basis=${basis}`} download>Download the accountant package for {monthName(period)} · {basis} basis</a></p>
            <p><a href={`/api/pantry/package/${period}/accountant-package.zip?basis=${otherBasis}`} download>Your accountant reads {otherBasis} reports? Download it on the {otherBasis} basis</a></p>
            <p className="hint">A ZIP your accountant opens in any spreadsheet program: the trial balance, profit and loss, balance sheet, general ledger, agings, reconciliations and this checklist, each as a CSV, with a README.</p>
            {pending ? <div className="callout callout-warn"><strong>Reopening requested</strong><span>{who(pending.requested_by)}: “{pending.reason}”</span>
              {can.reopen && (shared.state.actor.role === 'owner' || pending.requested_by !== shared.state.actor.email) ? <div className="row-actions"><Action tone="primary" run={async () => { await command('period.decide-reopen', { id: pending.id, decision: 'approve' }); await refresh() }}>Approve reopening</Action><Action run={async () => { await command('period.decide-reopen', { id: pending.id, decision: 'reject' }); await refresh() }}>Decline</Action></div> : <span className="hint">Someone with the reopen grant, other than the requester, decides.</span>}</div>
              : can.record && <Form label="Request reopening" submit={b => command('period.request-reopen', { period, ...b })} onDone={refresh}><Field label="Why must this period change?" name="reason" type="textarea" required wide /></Form>}
          </> : <>
            <p>Locking prevents every change dated in {monthName(period)} until a reopening request is approved.</p>
            <Action tone="primary" disabled={!s.ready || !can.lock} run={async () => { await command('period.lock', { period }); await refresh() }}>{`Lock ${monthName(period)}`}</Action>
            {can.lock && !s.ready && <p className="hint">Not yet: {[
              s.checks.some((c: D) => !c.ok) && 'clear the checks above that say “Not yet”',
              !s.tasks.length && 'add the standard review tasks and mark each done',
              s.tasks.some((t: D) => t.status !== 'done') && `mark ${s.tasks.filter((t: D) => t.status !== 'done').map((t: D) => `“${t.title}”`).join(', ')} done under Review tasks`,
            ].filter(Boolean).join(', and ')}.</p>}
            {!can.lock && <p className="hint">Locking needs the lock grant.</p>}
          </>}
        </Card>
        <Card title="Approval history">
          {s.approvals.length ? <ol className="timeline">{s.approvals.map((a: D) => <li key={a.id}><strong>{a.action === 'lock' ? 'Locked' : a.decision === 'approved' ? 'Reopened' : 'Reopening declined'}</strong><span>{who(a.actor_email)}, {day(a.at)}</span>{a.note && <em>“{a.note}”</em>}</li>)}</ol> : <p>No locks or reopenings yet.</p>}
        </Card>
      </div>
    </div>}
    <YearEnd period={period} payrollRevision={s?.payrollTieOut?.evidence?.revision} />
  </>
}
