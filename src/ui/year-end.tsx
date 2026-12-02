import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Action, Card, Chip, Field, Form, Loading, Table, command, day, monthName, moneyText, useShared, useView, type D } from './kit'
import { PayrollComparisons } from './payroll-tie-out'

function TaxTrialBalance({ year }: { year: number }) {
  const { data: report, error, reload } = useView<D>(`year-end/${year}/tax-trial-balance`)
  const { state } = useShared()
  const [editing, setEditing] = useState<string | null>(null)
  const canEdit = ['owner', 'accountant'].includes(state.actor.role)
  const account = report?.rows.find((row: D) => row.id === editing)
  return <section className="stack" aria-labelledby="tax-trial-balance-heading">
    <h3 id="tax-trial-balance-heading">Form 1120-S tax-mapped trial balance</h3>
    {!report ? <Loading error={error} what="tax mappings" /> : <>
      <p>Review accrual income and expenses from {day(report.start)} to {day(report.end)} alongside ending balance sheet accounts.</p>
      {report.priorEarnings !== 0 && <p className="hint">{moneyText(report.priorEarnings)} in unclosed prior-year earnings is included in retained earnings for this worksheet.</p>}
      <p><a href="https://www.thomsonreuters.com/en-us/help/ultratax-cs/integration/tax-code-listing">Look up UltraTax CS tax codes</a></p>
      {error && <p role="alert" className="error">{error}</p>}
      <p role="status">{report.unmapped > 0
        ? `${report.unmapped} unmapped ${report.unmapped === 1 ? 'account' : 'accounts'}. Map these accounts before downloading.`
        : report.rows.length > 0 && (report.balanced ? 'All worksheet accounts are mapped.' : 'Resolve the trial balance difference before downloading.')}</p>
      <Action run={reload}>Refresh tax trial balance</Action>
      {account && canEdit && <Form key={`${account.id}:${account.accountRevision}:${account.revision}:${report.entityRevision}`} label="Save tax mapping" className="grid-form"
        submit={b => command('tax-trial-balance.save', { year, entityRevision: report.entityRevision, accountId: account.id, accountRevision: account.accountRevision, revision: account.revision, taxCode: b.taxCode })}
        onDone={async () => { await reload(); setEditing(null) }}
        secondary={<button className="btn btn-secondary" type="button" onClick={() => setEditing(null)}>Cancel</button>}>
        <Field label={`Tax code for ${account.code} ${account.name}`} name="taxCode" defaultValue={account.taxCode ?? account.previousCode ?? ''} inputMode="numeric" maxLength={3}
          hint={`${account.suggestedCode ? `Suggested code ${account.suggestedCode}. ` : ''}Leave blank to mark this account unmapped.`} />
      </Form>}
      <Table heads={['Account', 'Debit', 'Credit', 'Tax mapping', ...(canEdit ? [''] : [])]} figures={[1, 2]} empty="No balances to export.">
        {report.rows.map((row: D) => <tr key={row.id}>
          <td>{row.code} · {row.name}</td><td className="fig">{moneyText(row.debit)}</td><td className="fig">{moneyText(row.credit)}</td>
          <td>{row.taxCode ? <>{row.taxCode} · {row.revision ? 'Override' : 'Suggested'}</> : <Chip tone="warn">{row.needsReview ? 'Review saved mapping' : 'Unmapped'}</Chip>}</td>
          {canEdit && <td><button className="btn btn-secondary" type="button" aria-label={`Edit tax mapping for ${row.code} ${row.name}`} onClick={() => setEditing(row.id)}>Edit</button></td>}
        </tr>)}
      </Table>
      {report.rows.length > 0 && <p>Total debits {moneyText(report.debit)} · Total credits {moneyText(report.credit)}</p>}
      {!error && report.rows.length > 0 && !report.unmapped && report.balanced && <>
        <a className="btn btn-secondary" href={`/api/pantry/year-end/${year}/ultratax.xlsx?revision=${report.revision}`} download>Download UltraTax CS worksheet</a>
        <p className="hint">The worksheet uses Unit 1, positive debits and negative credits. In UltraTax CS, open Utilities → Trial Balance Excel Import and map all five columns. Review the return totals after UltraTax summarizes by tax code and rounds to whole dollars.</p>
      </>}
    </>}
  </section>
}

function YearEndPanel({ year, payrollRevision }: { year: number; payrollRevision?: string }) {
  const { data: s, error, reload } = useView<D>(`year-end/${year}`), shared = useShared()
  const reviewedPayroll = useRef(payrollRevision)
  useEffect(() => {
    if (reviewedPayroll.current === payrollRevision) return
    reviewedPayroll.current = payrollRevision
    void reload()
  }, [payrollRevision, reload])
  const [selectedBasis, setBasis] = useState<string | null>(null), basis = selectedBasis ?? (shared.state.settings?.entity?.tax_method === 'cash' ? 'cash' : 'accrual')
  if (!s) return <Loading error={error} what="year-end" />
  const earnings = (bs: D, id: string) => bs.equity.find((e: D) => e.id === id)?.amount ?? 0
  return <div className="stack">
    <p>{day(s.start)} to {day(s.end)} · Accrual books. Earnings roll by calculation; no closing journal is posted.</p>
    <Table heads={['At fiscal year end', 'First day of the next year']}>
      <tr><td>Current earnings {moneyText(earnings(s.closingBalanceSheet, 'current-earnings'))}<br />Prior earnings {moneyText(earnings(s.closingBalanceSheet, 'prior-earnings'))}</td><td>Current earnings {moneyText(earnings(s.openingBalanceSheet, 'current-earnings'))}<br />Prior earnings {moneyText(earnings(s.openingBalanceSheet, 'prior-earnings'))}</td></tr>
    </Table>
    <h3>Year-end readiness</h3>
    <Table heads={['Check', 'Status', 'Details']}>
      {s.checks.map((c: D) => <tr key={c.key}><td>{c.title}</td><td><Chip tone={c.ok ? 'good' : 'warn'}>{c.ok ? 'Ready for review' : 'Resolve'}</Chip></td><td>{c.detail}
        {c.key === 'year-end-1099' && <><br /><Link to="/app/reports" search={{ report: 'contractors', year: String(s.taxYear) }}>Review {s.taxYear} 1099s</Link></>}
      </td></tr>)}
    </Table>
    <p>Recorded payroll totals: gross {moneyText(s.payrollTotals.gross)} · employer taxes {moneyText(s.payrollTotals.employerTax)} · withheld {moneyText(s.payrollTotals.withheld)} · net pay {moneyText(s.payrollTotals.net)} · bank debits {moneyText(s.payrollTotals.debit)}.</p>
    {s.payrollQuarters.filter((q: D) => q.active).map((q: D) => <details className="details" key={q.period}>
      <summary>Payroll quarter ending {monthName(q.period)} · {q.check.ok ? 'Tied' : 'Review needed'}</summary>
      <PayrollComparisons value={q} />
      <p><a href={`/app/close?period=${q.period}#payroll-tie-out`}>Open quarter close</a></p>
    </details>)}
    <p><Link to="/app/reports" search={{report:'adjusting-entries',from:s.start,to:s.end,basis}}>Filter and split adjusting entries by dimension</Link></p>
    <h3>Adjusting entries <Chip tone="info">{basis === 'cash' ? 'Cash basis' : 'Accrual basis'}</Chip></h3>
    <div className="field inline"><label htmlFor="adjusting-basis">Adjusting report basis</label><select id="adjusting-basis" value={basis} onChange={e => setBasis(e.target.value)}><option value="cash">Cash</option><option value="accrual">Accrual</option></select></div>
    <p className="hint">Manual adjusting journals have the same lines on both bases. The earnings roll above uses the accrual books.</p>
    <a className="btn btn-secondary" href={`/api/pantry/year-end/${year}/adjusting-entries.pdf?basis=${basis}`} download>Download adjusting entries PDF</a>
    <Table heads={['Entry', 'Prepared by', 'Posted by', 'Debits', 'Credits']} figures={[3, 4]} empty="No posted adjusting entries. Flag a draft in Books and date it at fiscal year end.">
      {s.adjusting.entries.map((e: D) => <tr key={e.id}><td><Link to="/app/reports" search={{ report: 'profit-and-loss', from: s.start, to: s.end, basis: 'accrual', record: `entry:${e.id}` }}>Entry {e.number} · {e.memo}</Link></td><td>{e.prepared_by}</td><td>{e.posted_by}</td><td className="fig">{moneyText(e.lines.reduce((n: number, l: D) => n + l.debit_cents, 0))}</td><td className="fig">{moneyText(e.lines.reduce((n: number, l: D) => n + l.credit_cents, 0))}</td></tr>)}
    </Table>
    {shared.state.settings?.entity?.entity_type === 's-corporation' && <TaxTrialBalance year={year} />}
    <h3>Monthly closes</h3>
    <Table heads={['Month', 'Status', 'What is left']}>
      {s.months.map((m: D) => <tr key={m.id}><td><a href={`/app/close?period=${m.id}`}>{monthName(m.id)}</a></td><td><Chip tone={m.status === 'locked' ? 'good' : m.ready ? 'info' : 'warn'}>{m.status === 'locked' ? 'Locked' : m.ready ? 'Ready' : 'Open'}</Chip></td><td>{m.checks.map((c: D) => c.title).join('; ')}{!m.hasTasks ? ' Add review tasks.' : m.tasksOpen ? ` ${m.tasksOpen} review tasks open.` : ''}</td></tr>)}
    </Table>
    {s.locked ? <p role="status"><strong>Fiscal year {year} locked.</strong> Reopening uses each month’s existing request and approval.</p>
      : <><p>Complete every month’s checks and review tasks, including the final month’s 1099 and payroll reviews. This locks all twelve months together under the existing lock grant.</p>
        <Action tone="primary" disabled={!s.ready || !shared.state.actor.can.lock} run={async () => { await command('year-end.lock', { year, revision: s.revision }); await reload(); await shared.reload() }}>Lock fiscal year {year}</Action></>}
  </div>
}

export function YearEnd({ period, payrollRevision }: { period: string; payrollRevision?: string }) {
  const shared = useShared(), [open, setOpen] = useState(false)
  const startMonth = Number(shared.state.settings?.entity?.fiscal_year_start ?? 1)
  const initialYear = Number(period.slice(0, 4)) + (startMonth > 1 && Number(period.slice(5)) >= startMonth ? 1 : 0)
  const [chosen, setChosen] = useState<number | null>(null), year = chosen ?? initialYear
  return <div id="fiscal-year-end"><Card title="Fiscal year-end">
    <details onToggle={e => setOpen(e.currentTarget.open)}><summary>Review and lock a fiscal year</summary>
      <div className="field inline"><label htmlFor="fiscal-end-year">Fiscal year ending in</label><input id="fiscal-end-year" type="number" min="2000" max="9998" value={year} onChange={e => { const value = Number(e.target.value); if (value >= 2000 && value <= 9998) setChosen(value) }} /></div>
      {open && <YearEndPanel key={year} year={year} payrollRevision={payrollRevision} />}
    </details>
  </Card></div>
}
