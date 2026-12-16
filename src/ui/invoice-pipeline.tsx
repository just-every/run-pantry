// Where the invoices stand: one bar whose parts are the amounts at each stage, from draft to paid,
// with each stage's total and count beneath it. A stage with nothing in it stays, quietly, in place.
import { moneyText } from './kit'

export type Stage = { label: string; cents: number; count: number }

export function InvoicePipeline({ stages }: { stages: Stage[] }) {
  const total = stages.reduce((s, x) => s + x.cents, 0)
  return <section className="pipeline" aria-label="Invoices by stage">
    {total > 0 && <div className="pipeline-bar" aria-hidden="true">{stages.map((x, i) => x.cents > 0 && <span key={x.label} className={`stage-${i}`} style={{ flexGrow: x.cents }} />)}</div>}
    <dl className="pipeline-stages">{stages.map((x, i) => <div key={x.label} className={x.count ? '' : 'pipeline-empty'}>
      <dt><span className={`pipeline-key stage-${i}`} aria-hidden="true" />{x.label}</dt>
      <dd><strong>{moneyText(x.cents)}</strong><small>{x.count} invoice{x.count === 1 ? '' : 's'}</small></dd>
    </div>)}</dl>
  </section>
}
