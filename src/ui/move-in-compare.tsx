// A past month of the old books beside what Pantry would have done with it.
import { useEffect, useState } from 'react'
import { Card, Chip, day, Field, Loading, Table, useView, type D } from './kit'

const verdict = (better: string | null) => better === 'old' ? <Chip tone="warn">Old books better</Chip> : better === 'new' ? <Chip tone="good">Pantry better</Chip> : better === 'same' ? <Chip>Same</Chip> : '—'

export function MoveInCompare() {
  const [days, setDays] = useState(() => { const p = new URLSearchParams(window.location.search); return { from: p.get('from') ?? '', to: p.get('to') ?? '' } })
  const query = new URLSearchParams(Object.entries(days).filter(([, v]) => v)).toString()
  const view = useView<D>(`move-in/compare${query ? '?' + query : ''}`), answer = view.data?.answer, rows = view.data?.rows as D[] | undefined
  // A link to one line arrives before its line does.
  useEffect(() => { const id = window.location.hash.slice(1); if (rows && /^(case-\d+|compare)$/.test(id)) document.getElementById(id)?.scrollIntoView({ block: 'center' }) }, [rows])
  const pick = (key: 'from' | 'to') => (e: any) => setDays({ from: days.from || answer?.period.from, to: days.to || answer?.period.to, [key]: e.target.value })
  return <div id="compare"><Card title="If you had already switched">
    <div className="grid-form line">
      <Field label="From" name="compare-from" type="date" value={days.from || (answer?.period.from ?? '')} onChange={pick('from')} />
      <Field label="To" name="compare-to" type="date" value={days.to || (answer?.period.to ?? '')} onChange={pick('to')} />
    </div>
    {!answer || view.error ? <Loading error={view.error} what="the comparison" /> : <>
      <p><strong>{answer.headline}</strong></p>
      {answer.measures.length > 0 && <Table caption="Old books and Pantry" heads={['', 'Old books', 'Pantry', 'Which was better']}>{answer.measures.map((m: D) => <tr key={m.label}><td>{m.label}</td><td>{m.old ?? 'Unknown'}</td><td>{m.new ?? 'Unknown'}</td><td>{verdict(m.better)}</td></tr>)}</Table>}
      {rows!.length > 0 && <Table caption="Every bank line" heads={['Date', 'Bank line', 'In the old books', 'In Pantry', 'Why', 'Which was better']}>{rows!.map(r => <tr key={r.id} id={`case-${r.id}`}><td>{day(r.at)}</td><td>{r.title}<br /><small className="hint">{r.what}</small></td><td>{r.old ?? 'Unknown'}</td><td>{r.new}</td><td>{r.note}</td><td>{verdict(r.better)}</td></tr>)}</Table>}
      <h3>What this cannot show</h3>
      <ul>{answer.not_compared.map((s: string) => <li key={s}>{s}</li>)}</ul>
      <p className="hint">A dash means the records do not show which was better. Looking at this changes nothing in Pantry or in the old books.</p>
    </>}
  </Card></div>
}
