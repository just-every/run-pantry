import { MissingW9 } from './w9'
import { DimensionSplitPicker,DimensionSplits } from './dimension-splits'
import { DimensionReportPicker } from './dimensions'
// Calendar-year vendor payments, threshold flags and year-end filing data.
import { AskAccountant } from './ask-accountant'
import { useState } from 'react'
import { Link, useSearch } from '@tanstack/react-router'
import { Action, Card, Chip, Field, Form, Loading, Metrics, Table, command, currencyKnown, day, homeCurrency, moneyText, useShared, useView, type D } from './kit'

const METHODS = [{ value: 'check', label: 'Check' }, { value: 'ach', label: 'ACH' }, { value: 'wire', label: 'Wire' }, { value: 'cash', label: 'Cash' }, { value: 'card', label: 'Card (on a 1099-K)' }, { value: 'payment-network', label: 'Payment network, e.g. PayPal (on a 1099-K)' }]
const METHOD: Record<string, string> = { unrecorded: 'Not recorded', check: 'Check', ach: 'ACH', wire: 'Wire', cash: 'Cash', card: 'Card', 'payment-network': 'Payment network' }

function status(c: D): [string, 'good' | 'warn' | 'bad' | 'neutral'] {
  if (c.taxBox !== 'NEC-1' && !c.miscBox) return [`${c.taxBox} · separate filing review`, 'warn']
  const form = c.miscBox ? '1099-MISC' : '1099-NEC'
  if (c.overThreshold && c.missing.length) return [`${form} due · add ${c.missing.join(' and ')}`, 'bad']
  if (c.overThreshold && c.backupWithholding) return [`${form} due · review backup withholding`, 'bad']
  if (c.miscBox && (c.wholeUnknown ?? c.unrecorded) > 0) return ['Set payment methods', 'warn']
  if (c.overThreshold) return [`${form} due`, 'warn']
  if (c.mayReach) return ['Set payment methods', 'warn']
  return [`Under ${moneyText(c.filingThreshold)}`, 'neutral']
}

function TinReveal({ id }: { id: string }) {
  const { state } = useShared(), [tin, setTin] = useState(''), [notice, setNotice] = useState('')
  if (!['owner','accountant'].includes(state.actor.role)) return null
  return <div className="row-actions"><Action run={async()=>{const r=await command('contractor.step-up',{});setNotice(r.message)}}>Confirm sign-in</Action><Action run={async()=>{const r=await command('contractor.reveal',{contactId:id});setTin(r.tin);setTimeout(()=>setTin(''),30000)}}>Reveal TIN</Action>{tin && <><output aria-label="Full TIN">{tin}</output><button className="btn btn-link" type="button" onClick={()=>setTin('')}>Hide TIN</button></>}{notice&&<p role="status">{notice}</p>}</div>
}

function FilingDownloads({ year, wholeYear, form }: { year: number; wholeYear: boolean; form: '1099-NEC' | '1099-MISC' }) {
  const { state } = useShared(), [notice, setNotice] = useState('')
  const canFullTin = ['owner', 'accountant'].includes(state.actor.role) && !state.actor.policy?.maskTin
  const path = `/api/pantry/reports/contractors/${year}/${form.toLowerCase()}`
  const formats = form === '1099-NEC' ? ['csv', 'pdf', 'xlsx'] : ['csv']
  return <>
    {state.actor.can.post ? <>
      <p className="row-actions"><a className="btn btn-primary" href={`${path}.csv`} download>Download the {year} {wholeYear ? 'whole-year ' : ''}{form} CSV</a>{formats.slice(1).map(format => <a key={format} className="btn btn-secondary" download href={`${path}.${format}`}>Filing data {format === 'xlsx' ? 'Excel' : 'PDF'}</a>)}</p>
      <p className="hint">{form === '1099-MISC' ? 'The 1099-MISC CSV masks TINs by default.' : 'Default downloads mask TINs. Use a confirmed full-TIN download when your filing service needs tax identities. Every download is in the activity log.'}</p>
    </> : <p className="hint">The owner or someone with the posting grant can download filing data with masked TINs.</p>}
    {canFullTin && <details>
      <summary>{form === '1099-MISC' ? '1099-MISC downloads with full TINs' : 'Downloads with full TINs'}</summary>
      <p>Confirm your sign-in through your email in this browser, then download within five minutes. These files contain full tax identities.</p>
      <Action run={async () => { const r = await command('contractor.step-up', {}); setNotice(r.message) }}>Confirm sign-in</Action>
      {notice && <p role="status">{notice}</p>}
      <p className="row-actions">{formats.map(format => <a key={format} className="btn btn-secondary" download href={`${path}.${format}?fullTin=true`}>Full TIN {form === '1099-MISC' ? '1099-MISC ' : ''}{format === 'xlsx' ? 'Excel' : format.toUpperCase()}</a>)}</p>
    </details>}
  </>
}

function Details({ c, onDone }: { c: D; onDone: () => Promise<void> }) {
  const { state } = useShared(), t = c.tax
  return <Form key={c.id + (t?.tin ?? '')} label="Save 1099 details" submit={b => command('contractor.save', { ...b, contactId: c.id, is1099: b.is1099 === 'on', ...(['owner','accountant'].includes(state.actor.role) ? {backupWithholding:b.backupWithholding === 'on'} : {}) })} onDone={onDone} className="grid-form">
    <label className="check field-wide"><input type="checkbox" name="is1099" defaultChecked={c.is1099} /> 1099 reporting applies to this vendor</label>
    <Field label="Legal name (as on the W-9)" name="legalName" defaultValue={t?.legalName ?? c.name} />
    <Field label="TIN type" name="tinKind" defaultValue={t?.tinKind ?? 'ssn'} options={[{ value: 'ssn', label: 'SSN or ITIN' }, { value: 'ein', label: 'EIN' }]} />
    <Field label="TIN" name="tin" autoComplete="off" inputMode="numeric" hint={t ? `On file: ${t.tin}. Leave blank to keep it.` : 'Nine digits from the W-9. Shown only as its last four.'} />
    <Field label="Street address" name="address" defaultValue={t?.address} />
    <Field label="City" name="city" defaultValue={t?.city} />
    <Field label="State" name="state" defaultValue={t?.state} options={state.settings.choices.states.map((s: string) => ({ value: s, label: s }))} />
    <Field label="ZIP code" name="zip" defaultValue={t?.zip} inputMode="numeric" />
    {['owner','accountant'].includes(state.actor.role) && <label className="check"><input type="checkbox" name="backupWithholding" value="on" defaultChecked={c.backupWithholding} />Backup withholding requires review</label>}
  </Form>
}

function Payments({ c, onDone }: { c: D; onDone: () => Promise<void> }) {
  const { state } = useShared(), search = useSearch({ from: '/app/reports' })
  return <Table heads={['Date', 'Reference', 'Paid by', 'Amount', c.miscBox ? `In ${c.miscBox.label.toLowerCase()}` : c.taxBox === 'NEC-1' ? 'In box 1' : 'Eligible payment method']} figures={[3]} empty="No payments recorded in this year.">
    {c.payments.map((p: D) => <tr key={p.id} className={p.reversed ? 'muted' : ''}><td>{day(p.date)}</td><td className="nowrap">{p.reference || '—'}</td>
      <td>{p.method === 'unrecorded' && state.actor.can.record
        ? <select aria-label={`How the ${p.date} payment was made`} defaultValue="" onChange={async e => { if (e.target.value) { await command('payment.set-method', { id: p.id, method: e.target.value }); await onDone() } }}><option value="">Not recorded — choose…</option>{METHODS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}</select>
        : METHOD[p.method]}</td>
      <td className="fig"><Link to="/app/reports" search={{ ...search, record: `payment:${p.id}` }}>{moneyText(p.amount)}</Link></td><td>{p.reversed ? 'Reversed' : p.counts ? 'Yes' : p.method === 'unrecorded' ? 'Not until the method is set' : 'No, reported on a 1099-K'}</td></tr>)}
  </Table>
}

export function Contractors({ year, onYear }: { year: number; onYear: (y: number) => void }) {
  const search=useSearch({from:'/app/reports'}),scope=new URLSearchParams(search.dimension?{dimension:search.dimension,dimensionValue:search.dimensionValue??''}:{}).toString()
  const { state } = useShared()
  const supportsFiling = currencyKnown() && homeCurrency() === 'USD'
  const { data: r, error, reload } = useView<D>(supportsFiling ? `reports/contractors?year=${year}&${scope}` : null)
  const [selected, setSelected] = useState<string | null>(null), [adding, setAdding] = useState('')
  const thisYear = new Date().getFullYear()
  const years = [...new Set([year, thisYear - 2, thisYear - 1, thisYear])].sort((a, b) => a - b)
  const current = r?.contractors.find((c: D) => c.id === selected)
  if (!supportsFiling) return <Card title="US contractor filing"><p>Form 1099 comparisons and filing downloads require USD books.</p></Card>
  // Each 1099 figure opens to the year's payments that make it.
  const open = (id: string, metric: string, amount: number, wholeYear = false) => <Link to="/app/reports" search={{ ...search, ...(wholeYear ? { dimension: undefined, dimensionValue: undefined, split: undefined } : {}), report: 'contractors', year: String(year), line: JSON.stringify([id, metric]), record: undefined }} className="figure-link" onClick={e => e.stopPropagation()}>{moneyText(amount)}</Link>
  return <>
    <div className="callout"><div><strong>Review 1099 payments and W-9 details.</strong><span>Pantry totals check, ACH, wire and cash payments in the box assigned on each vendor’s contact. Card and payment-network payments are reported by the processor on Form 1099-K. After year end, use the 1099-NEC and 1099-MISC CSVs to prepare your filing.</span></div></div>
    <div className="inline-fields year-pick"><DimensionReportPicker /><DimensionSplitPicker /><div className="field inline"><label htmlFor="tax-year">Tax year</label><select id="tax-year" value={year} onChange={e => onYear(Number(e.target.value))}>{years.map(y => <option key={y} value={y}>{y}</option>)}</select></div></div>
    <p className="row-actions">{state.actor.policy?.maskTin ? <span>Contractor review files · original restricted. Ask the owner to export them.</span> : ['pdf','csv','xlsx'].map(format=><a key={format} className="btn btn-secondary" download href={`/api/pantry/reports/contractors/export?${new URLSearchParams({year:String(year),from:`${year}-01-01`,to:`${year}-12-31`,format,...(search.dimension?{dimension:search.dimension,dimensionValue:search.dimensionValue??''}:{})})}`}>Contractor review {format==='xlsx'?'Excel':format.toUpperCase()}</a>)}</p>
    {search.split&&<DimensionSplits slug="contractors" from={`${year}-01-01`} to={`${year}-12-31`} basis="cash" />}
    {r?.dimension&&<p className="hint">Dimension subset: {r.dimension.label}. Payment figures below use the selected bank-line coding. Threshold decisions and filing figures always use each vendor’s whole year of payments.</p>}
    {!r ? <Loading error={error} what="1099 contractors" /> : <>
      <MissingW9 year={year} />
      <Metrics items={[{ label: 'General threshold', value: moneyText(r.threshold), note: r.thresholdNote }, { label: 'Contractors', value: String(r.contractors.length), note: 'marked for 1099 reporting' }, { label: '1099-NEC forms due', value: String(r.forms.length), note: r.yearEnded ? <>file by {day(r.dueBy)}</> : 'so far this year' }]} />
      <Card title={<>1099 contractors · {year} <Chip tone="info">Payment basis</Chip></>}>
          <Table heads={['Contractor', 'TIN', r.dimension?'Selected eligible-method payments':'Eligible-method payments', 'Card and networks (left out)', 'Method not recorded', r.dimension?'Whole-year status':'Status']} figures={[2, 3, 4]} empty="No vendor is marked as a 1099 contractor yet.">
            {r.contractors.map((c: D) => { const [label, tone] = status(c); return <tr key={c.id} tabIndex={0} className={selected === c.id ? 'selected' : ''} onClick={() => setSelected(c.id)} onKeyDown={k => { if (k.key === 'Enter') setSelected(c.id) }}>
              <td>{c.name}<AskAccountant subjectKind="report-line" subjectId={JSON.stringify({ report: 'contractors', line: c.id, from: `${year}-01-01`, to: `${year}-12-31`, basis: 'cash' })} label={`1099 contractor · ${c.name} · ${year}`} />{c.miscBox && <><br /><small>{c.miscBox.label}</small></>}</td><td className="nowrap">{c.tax?.tin ?? <Chip tone="warn">Missing</Chip>}</td><td className="fig">{open(c.id, 'box1', c.box1)}</td><td className="fig">{open(c.id, 'excluded', c.excluded)}</td><td className="fig">{open(c.id, 'unrecorded', c.unrecorded)}</td><td><Chip tone={tone}>{label}</Chip></td></tr> })}
          </Table>
          {r.unmarked.length > 0 && <p className="hint">Review 1099 classification for these unmarked vendors who reached their box threshold: {r.unmarked.map((u: D, i: number) => <span key={u.id}>{i ? ', ' : ''}{u.name} ({open(u.id, 'box1', u.box1)} of {moneyText(u.filingThreshold)})</span>)}.</p>}
      </Card>
      <div className="split split-wide-left">
        <div className="stack">
          {current ? <Card title={current.name}><TinReveal key={current.id} id={current.id} /><p>{current.miscBox ? `1099-MISC · ${current.miscBox.label}` : current.taxBox}. {current.backupWithholding ? 'Backup withholding flagged for review.' : ''}</p><Payments c={current} onDone={reload} />{state.actor.can.record && <Details c={current} onDone={reload} />}</Card>
            : <Card title="Contractor"><p>Choose a contractor to see the year's payments and their W-9 details.</p></Card>}
        </div>
        <div className="stack">
          {state.actor.can.record && r.vendors.length > 0 && <Card title="Mark a vendor as a 1099 contractor">
            <Form label="Mark as 1099 contractor" submit={() => command('contractor.save', { contactId: adding, is1099: true })} onDone={async () => { setSelected(adding); setAdding(''); await reload() }}>
              <Field label="Vendor" name="vendor" value={adding} onChange={(e: any) => setAdding(e.target.value)} required options={r.vendors.map((v: D) => ({ value: v.id, label: v.name }))} />
            </Form></Card>}
        </div>
      </div>
      {r.otherBoxes.length > 0 && <Card title="Other 1099 boxes need filing review"><p>{r.otherBoxes.map((c: D) => `${c.name} (${c.taxBox})`).join(', ')}</p></Card>}
      <Card title={`1099-NEC forms for ${year}`}>
        {!r.yearEnded ? <p>The {year} forms are ready after December 31, {year}. Until then the figures above are this year's payments so far.</p> : <>
          <p>Due to recipients and the IRS by {day(r.dueBy)}. Box 4 is $0.00: Pantry records no backup withholding.</p>
          <Table heads={['Recipient', 'TIN', 'Box 1 nonemployee compensation', 'Box 4 federal income tax withheld', 'Ready to file']} figures={[2, 3]} empty={`No contractor reached ${moneyText(r.threshold)} in ${year}.`}>
            {r.forms.map((f: D) => <tr key={f.id}><td>{f.name}</td><td className="nowrap">{f.tin ?? 'Missing'}</td><td className="fig">{open(f.id, 'box1', f.box1)}</td><td className="fig">{moneyText(f.box4)}</td><td>{f.ready ? <Chip tone="good">Ready</Chip> : <Chip tone="bad">Review details and withholding</Chip>}</td></tr>)}
          </Table>
          {r.forms.length > 0 && <FilingDownloads year={year} wholeYear={!!r.dimension} form="1099-NEC" />}
        </>}
      </Card>
      <Card title={`1099-MISC forms for ${year}`}>
        <p>The general threshold applies to rents and other income. The threshold for attorney gross proceeds is {moneyText(r.attorneyProceedsThreshold)}.</p>
        {!r.yearEnded ? <p>The {year} forms are available after December 31, {year}.</p> : <>
          <Table heads={['Recipient', 'TIN', 'W-9 status', ...r.miscBoxes.map((box: D) => box.label), 'Ready to file']} figures={[3, 4, 5]} empty={`No vendor reached a supported 1099-MISC box threshold in ${year}.`}>
            {r.miscForms.map((f: D) => <tr key={f.id}><td>{f.name}</td><td className="nowrap">{f.tin ?? 'Missing'}</td><td>{f.w9Certified ? 'Certified in Pantry' : 'No certification in Pantry'}</td>{r.miscBoxes.map((box: D) => <td key={box.code} className="fig">{f.box.code === box.code ? open(f.id, 'box1', f.amount, true) : '—'}</td>)}<td>{f.ready ? <Chip tone="good">Ready</Chip> : <Chip tone="bad">{f.unknownMethods ? 'Set payment methods' : 'Review details and withholding'}</Chip>}</td></tr>)}
          </Table>
          {r.miscUnknownMethods.length > 0 ? <p className="hint">Record payment methods before downloading the CSV: {r.miscUnknownMethods.map((v: D) => v.name).join(', ')}.</p>
            : r.miscForms.length > 0 && (r.miscForms.every((f: D) => f.ready) ? <FilingDownloads year={year} wholeYear={!!r.dimension} form="1099-MISC" /> : <p className="hint">Resolve filing details and backup withholding before downloading the CSV.</p>)}
        </>}
      </Card>
    </>}
  </>
}
