// For a company that counts tax when it is paid: what the invoices and bills
// that moved in open are made of, and from when the late ones count.
import { useState } from 'react'
import { dateText } from './display-time'
import { accountOptions, Action, Card, Chip, command, day, Field, Form, moneyText, sourceMoneyText, Table, useShared, useView, type D } from './kit'

const NONE = { value: 'none', label: 'No tax code' }
const HOW: Record<string, string> = { payment: 'Paid', 'payment-reversed': 'Payment reversed', credit: 'Credit used', 'credit-reversed': 'Credit reversed', 'bad-debt': 'Written off', refund: 'Refunded' }
const blank = () => ({ description: '', accountId: '', net: '', tax: '', taxCode: '' })
const RETURNS = [{ value: 'when-paid', label: 'When invoices were paid, so this tax is still to come' }, { value: 'when-invoiced', label: 'On the invoice date, so this tax is already filed' }]

/** The lines of one item, as the old books or the document show them. */
function Lines({ item, codes, returns, done }: { item: D; codes: D[]; returns?: string; done: () => Promise<void> }) {
  const { state } = useShared(), [lines, setLines] = useState([blank()])
  const change = (i: number, v: D) => setLines(ls => ls.map((l, j) => j === i ? { ...l, ...v } : l))
  return <Form label={`Save the lines of ${item.number}`} submit={b => command('move-in.split', { items: [{ kind: item.kind, id: item.id, lines: lines.map(l => ({ ...l, accountId: l.accountId || undefined, taxCode: l.taxCode || undefined, tax: l.tax || '0' })) }], evidence: b.evidence, earlierReturns: b.earlierReturns || undefined })} onDone={done}>
    <p className="hint">Lines add up to {item.currency ? sourceMoneyText(item.openInCurrency, item.currency) : moneyText(item.open)}, or to the whole {item.kind === 'bill' ? 'bill' : 'invoice'} if part was paid before the move. Copy the tax. Do not work it out from a rate.</p>
    {lines.map((l, i) => <div className="grid-form" key={i}>
      <Field label="Description" name={`d${i}`} value={l.description} onChange={(e: any) => change(i, { description: e.target.value })} />
      <Field label="Account" name={`a${i}`} value={l.accountId} onChange={(e: any) => change(i, { accountId: e.target.value })} options={accountOptions(state.accounts, a => a.subtype === 'other')} empty="Not known" />
      <Field label="Before tax" name={`n${i}`} value={l.net} onChange={(e: any) => change(i, { net: e.target.value })} required />
      <Field label="Tax" name={`t${i}`} value={l.tax} onChange={(e: any) => change(i, { tax: e.target.value })} />
      <Field label="Tax code" name={`c${i}`} value={l.taxCode} onChange={(e: any) => change(i, { taxCode: e.target.value })} options={codes as { value: string; label: string }[]} empty="Not known" />
    </div>)}
    <button type="button" className="btn btn-secondary" onClick={() => setLines(ls => [...ls, blank()])}>Add a line</button>
    <Field label="Where these lines come from" name="evidence" required wide />
    <Field label="The old books’ tax returns counted tax" name="earlierReturns" options={RETURNS} defaultValue={item.earlierReturns ?? returns ?? ''} empty="Not known yet" wide />
  </Form>
}

export function MoveInSplits() {
  const { state } = useShared(), view = useView<D>('move-in/items'), [open, setOpen] = useState(''), r = view.data
  // A company that counts tax on the invoice date needs none of this.
  if (!r || r.taxMethod === 'accrual' || !r.counts.all) return null
  const codes = [NONE, ...state.taxCodes.filter((t: D) => t.active !== 0).map((t: D) => ({ value: t.id, label: t.name }))]
  const items = r.items as D[], lacking = items.filter(i => i.state === 'lacking'), waiting = items.filter(i => i.state === 'owner'), unasked = lacking.some(i => i.missing.some((m: D) => m.what === 'earlier-returns'))
  const may = state.actor.can.record, decides = ['owner', 'accountant'].includes(state.actor.role), refresh = async () => { setOpen(''); await view.reload() }
  return <Card title="Tax in the invoices and bills that came in open" actions={r.needed ? <Chip tone="warn">{r.counts.counting} of {r.counts.all} count</Chip> : <Chip tone="good">All count when paid</Chip>}>
    <p>{r.taxMethod === 'cash' ? 'This business counts tax when it is paid.' : 'This business has declared no tax method. Choose it in Settings with your accountant. The cash method needs this. The accrual method does not.'} An item that came in open counts in the tax report and the cash profit once Pantry knows its amount before tax, its tax and its accounts. The opening balances stay as they are.</p>
    {may && (r.oldTaxNames.length > 0 || unasked) && <Form label="Save" submit={b => {
      const taxNames = (r.oldTaxNames as D[]).flatMap((n, i) => b[`name-${i}`] && n.name ? [{ name: n.name, taxCode: b[`name-${i}`] }] : [])
      return command('move-in.split', { ...(taxNames.length ? { taxNames } : {}), ...(b.earlierReturns ? { earlierReturns: b.earlierReturns } : {}) })
    }} onDone={refresh}>
      <div className="grid-form">
        {(r.oldTaxNames as D[]).map((n, i) => n.name && <Field key={n.name} label={`“${n.name}” in the old books`} name={`name-${i}`} options={codes} hint={`${n.on.join(' and ')}: ${moneyText(n.tax)} of tax on ${moneyText(n.net)}`} />)}
        {unasked && <Field label="The old books’ tax returns counted tax" name="earlierReturns" options={RETURNS} />}
      </div>
    </Form>}
    {waiting.length > 0 && <>
      <h3>{r.openingLocked ? 'Not counted in locked months' : 'Paid in a month that has ended'}</h3>
      {r.openingLocked && <p>The first month is locked. Counting an item now changes the cash balances of locked months from {day(r.lastDayInOldBooks)} on. Leave it waiting to keep those figures.</p>}
      <p>Counting these where they were paid changes the tax and cash profit of those months. Do that only if their return is not filed yet, or if you will correct it. Otherwise choose a first day in an open month, and the earlier payments count then. Cash balances from {day(r.lastDayInOldBooks)} on leave these items out until they are paid, in either case.</p>
      <Table heads={['Item', 'With', 'Open at the move', 'Money that moved']} figures={[2]}>{waiting.map(i => <tr key={i.id}><td>{i.number}</td><td>{i.party}</td><td className="fig">{moneyText(i.open)}</td><td>{i.settled.map((s: D) => `${HOW[s.how]} ${moneyText(Math.abs(s.amount))} on ${dateText(s.date)}${s.monthLocked ? ', month locked' : ''}${s.returnFiled ? ', return filed' : ''}`).join('; ') || 'None yet'}</td></tr>)}</Table>
      {decides ? <div className="split even">
        <Action run={async () => { await command('move-in.split-decide', { from: 'when-paid' }); await refresh() }}>Count them when they were paid</Action>
        <Form label="Count them from this day" tone="secondary" submit={b => command('move-in.split-decide', { from: b.from })} onDone={refresh}><Field label="First day" name="from" type="date" required /></Form>
      </div> : <p className="hint">The owner or accountant decides this.</p>}
    </>}
    {lacking.length > 0 && <Table heads={['Does not count yet', 'With', 'Open at the move', 'What is missing', '']} figures={[2]}>{lacking.map(i => <tr key={i.id}><td>{i.number}</td><td>{i.party}</td><td className="fig">{moneyText(i.open)}</td>
      <td>{i.missing.map((m: D) => <span className="sub block" key={m.why}>{m.why}</span>)}{i.settled.length > 0 && <span className="sub block">{i.settled.length === 1 ? 'A payment or credit waits' : `${i.settled.length} payments or credits wait`} for this.</span>}</td>
      <td>{may && <button type="button" className="btn btn-secondary" onClick={() => setOpen(open === i.id ? '' : i.id)}>{open === i.id ? 'Close' : i.lines ? 'Replace lines' : 'Add lines'}</button>}</td></tr>)}</Table>}
    {lacking.filter(i => i.id === open).map(i => <Lines key={i.id} item={i} codes={codes} returns={items.find(x => x.earlierReturns)?.earlierReturns} done={refresh} />)}
  </Card>
}
