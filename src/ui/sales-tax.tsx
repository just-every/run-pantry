// Sales tax by state and tax code for a period, INVOICE-015's early-payment
// columns when discounts were taken, and its tie to the ledger's sales tax
// liability accounts. Every amount opens to the lines behind it.
import { Link, useSearch } from '@tanstack/react-router'
import { useEffect, useId, useRef, useState } from 'react'
import { AskAccountant } from './ask-accountant'
import { Chip, command, day, Field, FileInput, FileLink, Form, Loading, readFileBase64, Table, moneyText, useView, type D } from './kit'
import { VatOwed } from './vat'

const rate = (milli: number) => `${(milli / 1000).toFixed(3)}%`
const FILING_STATUS = {
  upcoming: ['Upcoming', 'neutral'],
  due: ['Due today', 'warn'],
  overdue: ['Overdue', 'bad'],
  filed: ['Filed', 'good'],
} as const

function DeadlineForm({ r, filing, states, onDone, onCancel }: { r: D; filing?: D; states: string[]; onDone: () => Promise<void>; onCancel: () => void }) {
  return <Form label="Save deadline" submit={b => command('sales-tax.save-deadline', { ...b, id: filing?.id, revision: filing?.revision })} onDone={onDone}
    className="grid-form" secondary={<button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>}>
    <Field label="State" name="state" options={states.map(state => ({ value: state, label: state }))} defaultValue={filing?.state} required />
    <Field label="Period start" name="from" type="date" defaultValue={filing?.period_start ?? r.from} required />
    <Field label="Period end" name="to" type="date" defaultValue={filing?.period_end ?? r.to} required />
    <Field label="Due date" name="dueDate" type="date" defaultValue={filing?.due_date} required />
    <Field label="Filing basis" name="basis" options={[{ value: 'cash', label: 'Cash' }, { value: 'accrual', label: 'Accrual' }]} defaultValue={filing?.basis ?? r.basis} required />
  </Form>
}

function ReturnForm({ filing, today, onDone, onCancel }: { filing: D; today: string; onDone: () => Promise<void>; onCancel: () => void }) {
  const v = useView<D>(`sales-tax/calendar/${filing.id}/remittances`)
  const file = useRef<HTMLInputElement>(null), fileId = useId()
  const cancel = <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>
  if (!v.data) return <><Loading error={v.error} what="posted remittances" />{cancel}</>
  const { owed, remittances } = v.data
  if (owed > 0 && !remittances.length) return <>
    <p>Post the {moneyText(owed)} remittance against the {filing.state} sales tax liability account in <Link to="/app/books" search={{ tab: 'journal' }}>Journal entries</Link>, then return here to attach it.</p>
    {cancel}
  </>
  return <Form label="Record filed return" submit={async b => {
    if ((file.current?.files?.[0]?.size ?? 0) > 5_000_000) throw new Error('Return PDF must be 5 MB or less')
    return command('sales-tax.record-return', { ...b, ...await readFileBase64(file.current), id: filing.id, revision: filing.revision, expectedOwed: owed })
  }} onDone={onDone} className="grid-form" secondary={cancel}>
    <p className="field-wide">{filing.state} · {day(filing.period_start)} to {day(filing.period_end)} · {moneyText(owed)} liability</p>
    <Field label="Date filed" name="filedOn" type="date" min={filing.period_end} max={today} required />
    <div className="field"><label htmlFor={fileId}>Filed return PDF</label><FileInput id={fileId} ref={file} accept=".pdf,application/pdf" required /></div>
    {owed > 0 && <Field label="Posted remittance" name="remittanceId" required wide options={remittances.map((entry: D) => ({
      value: entry.id, label: `Entry #${entry.number} · ${entry.entry_date} · ${entry.memo}`,
    }))} />}
  </Form>
}

function FilingCalendar({ r }: { r: D }) {
  const search = useSearch({ from: '/app/reports' }), v = useView<D>('sales-tax/calendar')
  const [editor, setEditor] = useState<{ mode: 'add' } | { mode: 'edit' | 'return'; id: string } | null>(null)
  const editorHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { if (editor) editorHeading.current?.focus() }, [editor])
  const close = () => setEditor(null)
  const saved = async () => { close(); await v.reload() }
  if (!v.data) return <Loading error={v.error} what="the sales tax filing calendar" />
  const { periods, states, today, canManage } = v.data
  const filing = editor && 'id' in editor ? periods.find((p: D) => p.id === editor.id) : undefined
  return <section className="gl-account" aria-label="Sales tax filing calendar">
    <h3>Sales tax filing calendar</h3>
    {canManage && <p className="hint">Recording a return saves the filed amount. Manage posting locks separately in Close.</p>}
    <Table heads={['State', 'Filing period', 'Due date', 'Tax owed', 'Status', 'Return and payment']} figures={[3]} empty="No filing deadlines scheduled.">
      {periods.map((p: D) => {
        const [status, tone] = FILING_STATUS[p.status as keyof typeof FILING_STATUS]
        return <tr key={p.id}>
          <td>{p.state}</td><td>{day(p.period_start)} to {day(p.period_end)}<small className="sub"> · {p.basis === 'cash' ? 'Cash' : 'Accrual'}</small></td>
          <td>{day(p.due_date)}</td>
          <td className="fig">{p.filed_on ? moneyText(p.owed) : !states.includes(p.state) ? 'Tax code needed' : <Link to="/app/reports" search={{ ...search, from: p.period_start, to: p.period_end, basis: p.basis, dimension: undefined, dimensionValue: undefined, split: undefined, record: undefined, line: JSON.stringify(['state', p.state, 'owed']) }} className="figure-link">{moneyText(p.owed)}</Link>}</td>
          <td><Chip tone={tone}>{status}</Chip>{p.filed_on && <small className="sub"> · {day(p.filed_on)}</small>}</td>
          <td>{p.filed_on ? <>
            <FileLink id={p.document_id} name={p.document_name} />
            {p.remittance_id && <p><Link to="/app/reports" search={{ ...search, from: p.period_start, to: p.period_end, basis: p.basis, line: undefined, record: `entry:${p.remittance_id}` }}>Remittance entry #{p.remittance_number}</Link>
              {p.remittance_reversed && <> <Chip tone="warn">Reversed</Chip></>}</p>}
          </> : canManage ? <div className="row-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setEditor({ mode: 'edit', id: p.id })}>Edit deadline</button>
            {p.period_end <= today && states.includes(p.state) && <button type="button" className="btn btn-secondary" onClick={() => setEditor({ mode: 'return', id: p.id })}>Record return</button>}
          </div> : '—'}</td>
        </tr>
      })}
    </Table>
    {canManage && !editor && (states.length ? <p><button type="button" className="btn btn-secondary" onClick={() => setEditor({ mode: 'add' })}>Add filing deadline</button></p>
      : <p className="hint">Add a state tax code under Books › Sales tax to schedule a deadline.</p>)}
    {editor && <div className="gl-account">
      <h4 ref={editorHeading} tabIndex={-1}>{editor.mode === 'add' ? 'New filing deadline' : editor.mode === 'edit' ? `Edit ${filing?.state} deadline` : `Record ${filing?.state} return`}</h4>
      {editor.mode === 'add' && <DeadlineForm key="add" r={r} states={states} onDone={saved} onCancel={close} />}
      {editor.mode === 'edit' && filing && <DeadlineForm key={filing.id} r={r} filing={filing} states={states} onDone={saved} onCancel={close} />}
      {editor.mode === 'return' && filing && <ReturnForm key={filing.id} filing={filing} today={today} onDone={saved} onCancel={close} />}
    </div>}
  </section>
}

export function SalesTax({ r }: { r: D }) {
  const ask = (line: string, label: string) => <AskAccountant subjectKind="report-line" subjectId={JSON.stringify({ report: 'sales-tax', line, from: r.from, to: r.to, basis: r.basis })} label={`${label} · ${r.from} to ${r.to}`} />
  const cash = r.basis === 'cash', search = useSearch({ from: '/app/reports' })
  const open = (line: unknown[], amount: number) => <Link to="/app/reports" search={{ ...search, line: JSON.stringify(line), record: undefined }} className="figure-link">{moneyText(amount)}</Link>
  const early = r.states.some((s: D) => s.early.kept || s.early.reduced || s.early.taxReduced)
  const heads = ['Tax code', 'Rate', cash ? 'Taxable sales paid' : 'Taxable sales', ...(cash ? [] : ['Tax charged']), 'Tax collected', r.vat ? 'Tax on sales' : 'Tax owed', ...(early ? r.earlyColumns : [])]
  const figures = (scope: string[], row: D) => [open([...scope, 'taxable'], row.taxable), ...(cash ? [] : [open([...scope, 'charged'], row.charged)]), open([...scope, 'collected'], row.collected), open([...scope, 'owed'], row.owed),
    ...(early ? [open([...scope, 'kept'], row.early.kept), open([...scope, 'reduced'], row.early.reduced), open([...scope, 'taxReduced'], row.early.taxReduced)] : [])]
  return <>
    <FilingCalendar r={r} />
    <VatOwed from={r.from} to={r.to} basis={r.basis} />
    <p className="hint">{cash ? `Cash basis: sales and tax count when customers pay; tax ${r.vat ? 'on sales' : 'owed'} is the tax collected.` : 'Accrual basis: sales and tax count when an invoice is issued, less credits issued; tax collected is what customers paid in the period.'} Rates are the ones your business entered; Pantry files no returns.</p>
    {r.states.length ? r.states.map((s: D) => <div key={s.state || 'none'} className="gl-account"><h3>{s.state || 'State not set'}</h3>
      <Table heads={heads} figures={heads.map((_, i) => i).slice(1)}>
        {[...s.codes.map((c: D) => <tr key={c.id}><td>{c.name}{ask(`code:${c.id}`, `${s.state} · ${c.name}`)}</td><td className="fig">{rate(c.rate)}</td>{figures(['code', c.id], c).map((f, i) => <td key={i} className="fig">{f}</td>)}</tr>),
          <tr key="total" className="total"><td>Total {s.state || 'without a state'}</td><td />{figures(['state', s.state], s).map((f, i) => <td key={i} className="fig">{f}</td>)}</tr>]}
      </Table></div>) : <p>No sales tax codes yet. Add them under Books › Sales tax.</p>}
    <Table heads={['', 'Amount']} figures={[1]}>
      <tr><td>Exempt sales {cash ? 'paid' : 'invoiced'} in the period{ask('exempt', 'Exempt sales')}</td><td className="fig">{open(['exempt', 'taxable'], r.exempt)}</td></tr>
      {r.earlyExempt !== 0 && <tr><td>Early-payment discounts on exempt sales (for information)</td><td className="fig">{open(['exempt', 'exempt'], r.earlyExempt)}</td></tr>}
      <tr className="total"><td>{r.vat ? 'Tax on sales, all codes. What the business owes is in the VAT and GST section above' : 'Tax owed for the period, all states'}{ask('total', r.vat ? 'Tax on sales, all codes' : 'Tax owed, all states')}</td><td className="fig">{open(['total', 'owed'], r.totals.owed)}</td></tr>
    </Table>
    <div className="gl-account"><h3>Tie to the ledger {r.ledger.ties ? <Chip tone="good">Ties</Chip> : <Chip tone="bad">Does not tie</Chip>}</h3>
      <Table heads={['Liability account', 'Opening', 'From sales, credits and refunds', 'Paid to the state and other', 'Closing', r.vat ? 'Tax on sales above' : 'Tax owed above']} figures={[1, 2, 3, 4, 5]}>
        {r.ledger.accounts.map((a: D) => <tr key={a.id}><td>{a.code} · {a.name}{ask(`account:${a.id}`, `${a.code} · ${a.name}`)}</td><td className="fig">{open(['account', a.id, 'opening'], a.opening)}</td><td className="fig">{open(['account', a.id, 'fromSales'], a.fromSales)}</td><td className="fig">{open(['account', a.id, 'other'], a.other)}</td><td className="fig">{open(['account', a.id, 'closing'], a.closing)}</td><td className="fig">{open(['account', a.id, 'owed'], a.owed)} {a.ties ? '' : '≠'}</td></tr>)}
      </Table></div>
  </>
}
