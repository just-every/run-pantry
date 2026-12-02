import { useState } from 'react'
import { customReportsOnly } from './role-navigation'
import { Card, Chip, FileLink, Loading, Table, day, moneyText, useShared, useView, type D } from './kit'

export const reportFigureValue = (value: number | null, unit: string) => value === null ? 'undefined' : unit === 'money' ? moneyText(value) : unit === 'percent' ? `${value.toFixed(2)}%` : `${value.toFixed(2)} ratio`
const localPath = (href: string) => href.replace(/^\/api\/pantry\//, '')

export function CustomReportDrill({ path, onClose }: { path: string; onClose: () => void }) {
  const { state } = useShared(), restricted = customReportsOnly(state.actor)
  const [steps, setSteps] = useState([path])
  const { data: d, error } = useView<D>(localPath(steps.at(-1)!))
  const back = <div className="row-actions"><button className="btn btn-secondary" type="button" onClick={onClose}>Close figure</button>{steps.length > 1 && <button className="btn btn-secondary" type="button" onClick={() => setSteps(s => s.slice(0, -1))}>Back to operand</button>}</div>
  if (!d) return <>{back}<Loading error={error} what="the records behind this figure" /></>
  const current = new URL(localPath(steps.at(-1)!), 'https://pantry.invalid/')
  const query = new URLSearchParams(current.search)
  const exportPath = `/api/pantry/${current.pathname.replace(/^\//, '')}/export?${query}`
  const recordPath = (r: D) => `/app/reports?${new URLSearchParams({ report: 'custom', customId: d.context.reportId, row: d.context.row, column: d.context.column, node: d.context.node, from: d.context.from, to: d.context.to, basis: d.basis, origin: JSON.stringify(d.context), record: `${r.kind}:${r.id}` })}`
  return <Card title={<>Figure: {d.label} <Chip tone="info">{d.basis === 'cash' ? 'Cash basis' : 'Accrual basis'}</Chip></>} actions={back}>
    <p><strong>{reportFigureValue(d.value, d.unit)}</strong> · {d.from ? <>{day(d.from)} to {day(d.to)}</> : <>All activity through {day(d.to)}</>}</p>
    <p className="row-actions"><a href={`${exportPath}&format=json`}>Export figure JSON</a>{d.rows && <a href={`${exportPath}&format=csv`}>Export source lines CSV</a>}</p>
    {d.expression && <p>Formula: <code>{d.expression}</code></p>}
    {d.operands.length > 0 && <Table heads={['Operand', 'Value', 'Basis and range']} figures={[1]}>
      {d.operands.map((o: D, i: number) => <tr key={`${o.href}-${i}`}><td><button className="btn btn-link" type="button" onClick={() => setSteps(s => [...s, o.href])}>Open operand {o.label}</button></td><td className="fig">{reportFigureValue(o.value, o.unit)}{o.exact && o.exact.denominator !== '1' && <small className="sub block">Exact intermediate: {o.exact.numerator}/{o.exact.denominator} {o.unit === 'money' ? 'cents' : o.unit}</small>}</td><td>{o.basis === 'cash' ? 'Cash basis' : 'Accrual basis'} · {o.from || 'Beginning'} to {o.to}</td></tr>)}
    </Table>}
    {d.rows && <>
      <p><Chip tone={d.ties ? 'good' : 'bad'}>{d.ties ? 'Adds up to the report figure' : 'Does not add up to the report figure'}</Chip></p>
      <Table heads={['Date', 'Record', 'Account and description', 'Documents', 'Bank', 'Amount']} figures={[5]} empty="No posted lines behind this figure.">
        {d.rows.map((r: D, i: number) => <tr key={`${r.key}-${i}`}><td>{day(r.date)}</td><td>{restricted ? r.record.label : <a href={recordPath(r.record)}>{r.record.label}</a>}</td><td>{r.account.code} · {r.account.name}<small className="sub block">{r.description}</small>{r.settlement && <small className="sub block">Settled by {restricted ? r.settlement.by.label : <a href={recordPath(r.settlement.by)}>{r.settlement.by.label}</a>} · {r.settlement.share}</small>}</td><td>{r.documents.map((doc: D) => <FileLink key={doc.id} id={doc.id} name={doc.name} />)}</td><td>{r.bank.map((b: D) => <p key={b.id}>{day(b.date)} · {b.description} · {moneyText(b.amount)}{b.statementDocumentId && <> · <a href={`/api/pantry/documents/${b.statementDocumentId}`}>Statement</a></>}</p>)}</td><td className="fig">{moneyText(r.amount)}</td></tr>)}
        <tr className="total"><td>Total</td><td /><td /><td /><td /><td className="fig">{moneyText(d.total)}</td></tr>
      </Table>
    </>}
  </Card>
}
