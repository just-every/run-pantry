// Overview: the business and its figures in one quiet line, then everything waiting for a person:
// the questions first, their first one done right here, and the overdue balances and every other
// job's card beside them. Setup steps follow while setup is open.
import { name as brandName } from '../branding.json'
import { Link } from '@tanstack/react-router'
import { Card, Chip, Loading, today, useShared, useView, type D } from './kit'
import { Figures, Overdue } from './home-figures'
import { NeedsAttention } from './attention'

const GO: Record<string, string> = { settings: '/app/settings/business', books: '/app/books', 'move-in': '/app/move-in', sales: '/app/sales', contacts: '/app/sales', bank: '/app/bank', close: '/app/close' }

function SetupSteps({ steps, prefilled }: { steps: D[]; prefilled: boolean }) {
  const done = steps.filter(s => s.done).length
  // One navy action on the page: the next step to do. Every other step is a white secondary.
  const next = steps.find(s => !s.done)?.key
  return <Card title="Setup steps" actions={<span className="progress-count">{done} of {steps.length} complete</span>}>
    <span className="progress-bar" aria-hidden="true"><span style={{ width: `${(done / steps.length) * 100}%` }} /></span>
    <ol className="steps">{steps.map((s, i) => <li key={s.key} className={`step${s.done ? ' done' : ''}`}>
      <span className="step-no">{i + 1}</span>
      <div className="step-text"><strong>{s.title}</strong><span>{s.key === 'business' && !s.done && prefilled ? 'Review the prefilled name and currency, then enter the legal and accounting details.' : s.detail}{s.key === 'chart' && !s.done && <>. Post opening balances as one journal entry. <a href="/app/books?tab=journal">Open journal entries</a>.</>}</span></div>
      {s.done ? <Chip tone="good">Complete</Chip> : <Chip tone="warn">To do</Chip>}
      <Link className={`btn ${s.key === next ? 'btn-primary' : 'btn-secondary'}`} to={GO[s.go]} search={(s.go === 'contacts' ? { tab: 'contacts' } : undefined) as any}>{s.done ? 'View' : 'Start'}</Link>
    </li>)}</ol>
  </Card>
}

export function Overview() {
  const { state, reload } = useShared(), { steps, entity } = state.overview
  const prefill = state.settings.accountingPrefill
  const { data, error, reload: again } = useView<D>(`home?to=${today()}`)
  const refresh = async () => { await again(); await reload() }
  return <>
    <div className="home-head"><h1>{entity?.legal_name ?? (prefill?.name ? brandName : `Get started with ${brandName}`)}</h1>{data && <Figures f={data.figures} />}</div>
    {data ? <NeedsAttention home={data} onDone={refresh} beside={(data.overdue.receivables.count > 0 || data.overdue.payables.count > 0) && <Overdue overdue={data.overdue} asOf={data.asOf} />} /> : <Loading error={error} what="what needs attention" />}
    {steps.some((s: D) => !s.done) && <SetupSteps steps={steps} prefilled={Boolean(prefill?.name)} />}
  </>
}
