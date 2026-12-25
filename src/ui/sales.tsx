import { ProviderPaymentStatus } from './provider-payment-status'
import { PaymentNoticeHistory,SendPaymentReceipt } from './payment-notices'
import { RefundCustomerBalance } from './customer-refunds'
import { InvoicePayments } from './invoice-payments'
import { InvoiceRefunds } from './invoice-refunds'
// Sales & bills: invoices and credits (sent, viewed, reminded, paid online),
// recurring invoices, bills with their evidence, payments recorded from outside
// Pantry, every delivery, and the customers and vendors behind them.
import { DimensionFormFields } from './dimensions'
import { useEffect, useState } from 'react'
import { useAddressTab } from './address-tabs'
import { Outlet, useChildMatches, useLocation, useParams } from '@tanstack/react-router'
import { GuardProvider, RecordSplit, useNarrow, useTrackPrevious } from './record-layout'
import { Action, Card, Chip, command, contactOptions, Details, Field, Form, Loading, PageHead, Table, Tabs, accountOptions, day, today, moneyText, useShared, useView, useWho, type D } from './kit'
import { canSelfApprove } from './issuing-limits'
import { Bills } from './bills'
import { DraftDocument, InvoiceTemplates } from './invoice-templates'
import { InvoiceEditor } from './invoice-editor'
import { invoiceFields } from '../pantry/invoice-fields'
import { Deliveries, SendPanel } from './invoice-delivery'
import { Recurring } from './recurring'
import { ExemptionCitation } from './exemption-certificates'
import { Items } from './items'
import { InvoicePipeline } from './invoice-pipeline'
import { OtherBills } from './other-bills'
import { Contacts } from './contacts'
import { Estimates } from './estimates'
import { CustomerDeposits } from './customer-deposits'
import { SalesReceipts } from './sales-receipts'
import { mayRecordDeposits } from './estimate-economics'
import type { JurisdictionTax } from '../pantry/address-tax'
import { moneyForCurrency } from '../money'

/** What a customer abroad was asked for, or still owes, under the same amount in the books. */
const abroad = (i: D, key: 'total_cents' | 'open_cents') => i.foreign && <small className="sub block">{i.foreign[key] === null ? `${i.foreign.currency} not known` : `${moneyForCurrency(i.foreign.currency)(i.foreign[key])} ${i.foreign.currency}`}</small>

/** The rest of this invoice was given up as a bad debt. Nobody paid it. */
const writtenOff = (i: D, all: D[]) => i.kind === 'invoice' && i.open_cents === 0 && all.some(c => c.write_off && c.kind === 'credit' && c.status === 'issued' && c.credit_for === i.id)

function invoiceStatus(i: D, all: D[]): [string, 'good' | 'warn' | 'info' | 'neutral'] {
  if (i.status === 'void') return ['Voided','neutral']
  if (i.disputed_cents > 0) return ['Disputed','warn']
  if (i.status === 'draft') return ['Draft', 'neutral']
  if (i.status === 'approved') return ['Approved', 'info']
  if (i.kind === 'credit') return [i.open_cents ? 'Unapplied credit' : 'Applied', 'good']
  if (writtenOff(i, all)) return ['Written off', 'neutral']
  if (i.open_cents === 0) return ['Paid', 'good']
  if (i.open_cents < i.total_cents) return ['Part paid', 'warn']
  return [i.opening ? 'Open (moved in)' : 'Issued', 'info']
}

function InvoicePanel({ i, data, onChange, onEdit, onCredit }: { i: D; data: D; onChange: () => Promise<void>; onEdit: () => void; onCredit: () => void }) {
  const { state } = useShared(), who = useWho(), [label, tone] = invoiceStatus(i, data.invoices)
  const mayApprove = state.actor.can.post && (state.actor.role === 'owner' || i.prepared_by !== state.actor.email)
  const selfAllowed = canSelfApprove(state, i) && !(i.kind === 'credit' && data.invoices.some((target: D) => target.id === i.credit_for && target.self_approval && JSON.parse(target.self_approval).person === state.actor.email))
  const issuedCredits = data.invoices.filter((c: D) => c.kind === 'credit' && c.credit_for === i.id && c.status === 'issued' && !c.early_reversal_id)
  const untaxed = i.lines.filter((l: D) => !l.tax_code).length
  return <Card className="invoice-detail" title={<>{i.customer_name} — {i.number}</>} actions={<Chip tone={tone}>{label}</Chip>}>
    <p>{i.kind === 'credit' ? 'Credit' : 'Invoice'} for {moneyText(i.total_cents)}{i.kind === 'invoice' && ['issued','void'].includes(i.status) ? `, ${moneyText(i.open_cents)} open, due ` : ', due '}{day(i.due_date)}.</p>
    {['draft','approved'].includes(i.status) && <>
      <p>{i.status === 'draft' ? <>{/^agent:/.test(i.prepared_by) ? <>Your agent {who(i.prepared_by)} prepared this draft. </> : null}It is not in the books and nobody has sent it. Only a person can approve it.</> : 'A person has approved it. It enters the books when you choose Issue, and goes to the customer when you send it after that.'}</p>
      <p>Dated {day(i.issue_date)}{invoiceFields(i).filter(field => field.value).map(({ key, label, value }) => <span key={key}> · {label}: {value}</span>)}{i.memo ? <> · Memo: {i.memo}</> : null} · <a href={`/api/pantry/invoice-documents/${encodeURIComponent(i.id)}/pdf`} target="_blank" rel="noreferrer">Read it as the customer will get it (PDF, marked as a draft)</a></p>
      {/^agent:/.test(i.prepared_by) && <details className="details"><summary>What an agent may do alone</summary><p>With the grant <strong>invoices:draft</strong> an agent prepares, corrects and takes back drafts like this one. No agent can approve or issue a draft, whatever else it may do. With the grant <strong>invoices:issue</strong> an agent can also post an invoice of its own without a draft, as far as your company’s policy lets it, and with <strong>invoices:send</strong> it can email an issued one. The owner chooses an agent’s grants on the company’s Business, where they approve its access, and sees and takes them away there too. To have every invoice wait for you, leave those two out or take them away.</p></details>}
    </>}
    {i.status === 'issued' && !i.opening && <p><a href={`/api/pantry/invoice-documents/${encodeURIComponent(i.id)}/pdf?issued=1`} target="_blank" rel="noreferrer">Read it as issued (PDF)</a></p>}
    {i.estimate_id && <div className="callout"><strong><a href={`/app/sales?tab=estimates&estimate=${encodeURIComponent(i.estimate_id)}`}>View accepted estimate</a></strong><span>Previously billed: {moneyText(i.estimate_billed_before_cents)} · This invoice: {moneyText(i.total_cents)} · Remaining: {moneyText(i.estimate_remaining_cents)}</span><span>This invoice keeps the accepted estimate's pricing.</span></div>}
    <ExemptionCitation invoice={i} />
    <OtherBills i={i} />
    {i.tax_address && <p className="hint">{i.tax_address.source === 'service' ? 'Service address for tax' : 'Ship-to address for tax'} · {i.tax_address.street}, {i.tax_address.city}, {i.tax_address.state} {i.tax_address.postalCode}</p>}
    {!!i.write_off && <p>Bad-debt write-off · {i.memo}</p>}
    {untaxed > 0 && <div className="callout callout-warn"><strong>Tax treatment needed before approval</strong><span>{untaxed} line{untaxed === 1 ? '' : 's'} without a sales tax code.</span></div>}
    {i.lines.length > 0 && <Table heads={['Description', 'Quantity', 'Amount', 'Tax']} figures={[1, 2, 3]}>{i.lines.map((l: D) => <tr key={l.id}><td>{l.description}{['draft', 'approved'].includes(i.status) && l.quantity_milli !== 1000 && <><br /><small>{moneyText(l.unit_cents)} each</small></>}</td><td className="fig">{l.quantity_milli / 1000}</td><td className="fig">{moneyText(l.amount_cents)}</td><td className="fig">
      {l.tax_code === 'exempt' ? 'Exempt' : l.tax_code ? moneyText(l.tax_cents) : 'Needed'}
      {l.tax_jurisdictions?.map((part: JurisdictionTax) => <small className="sub" key={part.kind}>{part.name} · {(part.rateMilliPercent / 1000).toFixed(3)}% · {moneyText(part.taxCents)}</small>)}
    </td></tr>)}</Table>}
    {['draft', 'approved'].includes(i.status) && <DraftDocument key={i.revision} invoiceId={i.id} />}
    <div className="row-actions">
      {['draft','approved'].includes(i.status) && !i.estimate_id && !i.write_off && !i.early_detail?.honoredAfterWindow && state.actor.can.record && <button type="button" className="btn btn-secondary" onClick={onEdit}>Edit</button>}
      {['draft','approved'].includes(i.status) && !i.estimate_id && !i.write_off && !i.early_detail?.honoredAfterWindow && state.actor.can.record && <Action tone="danger" run={async () => { if (window.confirm(`Discard ${i.number} for ${i.customer_name}, ${moneyText(i.total_cents)}? It cannot be brought back.`)) { await command('invoice.discard', { id: i.id, revision: i.revision }); await onChange() } }}>Discard draft</Action>}
      {i.status === 'draft' && i.estimate_id && (i.early_terms || i.early_offer) && state.actor.can.record && <Action run={async () => { await command('estimate.refresh-invoice', { id: i.estimate_id, invoiceId: i.id, revision: i.revision }); await onChange() }}>Refresh early-payment treatment</Action>}
      {i.self_approval && <p className="hint">Self-approved within limit · {moneyText(JSON.parse(i.self_approval).limit)} · {JSON.parse(i.self_approval).source}</p>}
      {i.status === 'draft' && selfAllowed && <Action tone="primary" run={async () => { await command('invoice.approve-issue', { id: i.id, revision: i.revision, limitRevision: state.settings.issuingLimits.effective.revision }); await onChange() }}>Approve and issue within limit</Action>}
      {i.status === 'draft' && (mayApprove ? <Action tone="primary" run={async () => { await command('invoice.approve', { id: i.id, revision: i.revision }); await onChange() }}>Approve</Action> : <span className="hint">Approval needs the posting grant and a different person from the preparer, unless an issuing limit permits self-approval.</span>)}
      {i.status === 'approved' && state.actor.can.record && (!(i.write_off || i.early_detail?.honoredAfterWindow) || state.actor.can.post) && <Action tone="primary" run={async () => { await command('invoice.issue', { id: i.id }); await onChange() }}>Issue</Action>}
      {i.kind === 'invoice' && i.status === 'issued' && !i.opening && state.actor.can.record && <button type="button" className="btn btn-secondary" onClick={onCredit}>Issue a credit</button>}
    </div>
    {i.kind === 'invoice' && <InvoicePayments invoice={i} payments={data.payments} />}
    {i.kind === 'invoice' && <InvoiceRefunds invoice={i} receipts={data.invoiceRefunds.filter((r: D) => r.invoice_id === i.id)} onDone={onChange} />}
    {i.kind === 'invoice' && <ProviderPaymentStatus payments={data.onlinePayments.filter((p:D)=>p.invoice_id===i.id)} />}
    {i.kind === 'invoice' && i.status === 'issued' && state.actor.can.record && <details className="details"><summary>Payment receipts and notices</summary><PaymentNoticeHistory notices={(data.paymentNotices??[]).filter((n:D)=>n.invoice_id===i.id)} />{data.payments.filter((p:D)=>!p.reversal_id&&p.direction==='received'&&p.allocations.some((a:D)=>a.target_id===i.id&&!a.voided_by)).map((p:D)=><SendPaymentReceipt key={p.id} paymentId={p.id} invoiceId={i.id} onChange={onChange} />)}</details>}
    {i.kind === 'invoice' && i.status === 'issued' && <SendPanel i={i} data={data} onChange={onChange} />}
    {i.kind === 'invoice' && i.status === 'issued' && i.open_cents > 0 && state.actor.can.record && ['owner', 'accountant', 'bookkeeper'].includes(state.actor.role) && state.actor.policy?.bankAccounts == null && <details className="details"><summary>Prepare a write-off</summary>
      <p>Prepare a marked bad-debt credit for {moneyText(i.open_cents)}. Review and approve the exact credit before issuing it. Bulk write-offs keep their separate ceiling.</p>
      <Form label="Prepare write-off credit" submit={b => command('write-off.prepare', { ...b, invoiceId: i.id })} onDone={async result => { await onChange(); window.location.assign(`/app/sales?invoice=${encodeURIComponent(result.id)}`) }}>
        <Field label="Write-off date" name="date" type="date" defaultValue={today()} required />
        <Field label="Bad-debt account" name="accountId" required options={accountOptions(state.accounts, a => a.subtype === 'other' && ['income', 'expense'].includes(a.type))} />
        <Field label="Write-off reason" name="reason" required />
        <DimensionFormFields label="Write-off" />
      </Form>
    </details>}
    {i.kind === 'invoice' && i.status === 'issued' && i.early_offer && !i.early_withdrawn_by && !data.invoices.some((credit: D) => credit.credit_for === i.id && credit.early_discount && !credit.early_reversal_id) && state.actor.can.record && ['owner', 'accountant', 'bookkeeper'].includes(state.actor.role) && state.actor.policy?.bankAccounts == null && <details className="details"><summary>Honor a late discount</summary>
      <p>Prepare the approved early-payment discount of {moneyText(i.early_offer.discount + i.early_offer.reduction)} as a credit honored after window. Normal credit approval is required.</p>
      <Form label="Prepare late discount credit" submit={b => command('early-discount.prepare-late', { ...b, invoiceId: i.id })} onDone={async result => { await onChange(); window.location.assign(`/app/sales?invoice=${encodeURIComponent(result.id)}`) }}>
        <Field label="Honor date" name="date" type="date" defaultValue={today()} required />
        <Field label="Reason for honoring the discount" name="reason" required />
      </Form>
    </details>}
    {!!i.early_detail?.honoredAfterWindow && <p>Early-payment discount honored after window · {i.memo}</p>}
    {i.kind === 'credit' && i.status === 'issued' && i.open_cents > 0 && !i.early_reversal_id && state.actor.can.record && ['owner', 'accountant', 'bookkeeper'].includes(state.actor.role) && state.actor.policy?.bankAccounts == null && <ApplyCustomerCredit credit={i} invoices={data.invoices} onDone={onChange} />}
    {i.kind === 'credit' && i.status === 'issued' && state.actor.can.record && <RefundCustomerBalance sourceKind="credit" source={i} data={data} onDone={onChange} />}
    {i.status === 'void' && <p>Voided on {day(i.void_date)} · {i.void_reason} · <a href={`/app/reports?record=${encodeURIComponent(`entry:${i.void_reversal_id}`)}`}>View linked reversal</a></p>}
    {i.kind === 'invoice' && i.status === 'issued' && state.actor.role === 'owner' && <details className="details"><summary>Void invoice</summary>
      {issuedCredits.length ? <>
        <p>This invoice cannot be voided. Review the credits issued for it{issuedCredits.map((c: D) => <span key={c.id}> · <a href={`/app/sales?invoice=${encodeURIComponent(c.id)}`}>{c.number}</a></span>)}</p>
        <p>If a credit was used elsewhere, reconcile it first. For an unpaid duplicate, choose <strong>Apply customer credit</strong> on each available credit and apply it here. Then choose <strong>Issue a credit</strong> only for the balance left.</p>
      </> : <>
        <p>Void only an invoice with no payments or credits against it. Even an unapplied credit issued for it counts. Voiding stops its payment link, reminders and collections and keeps the original record and a linked reversal.</p>
        <Form label="Void invoice" submit={b => command('invoice.void',{...b,id:i.id,revision:i.revision})} onDone={onChange}>
          <Field label="Void date" name="date" type="date" defaultValue={today()} required />
          <Field label="Void reason" name="reason" required />
        </Form>
      </>}
    </details>}
    <Details facts={{ id: i.id, revision: i.revision, 'prepared by': who(i.prepared_by), 'approved by': i.approved_by && who(i.approved_by), 'issued by': i.issued_by && who(i.issued_by), journal: i.journal_id, ...(i.recurring_id ? { 'recurring invoice': (data.recurring as D[]).find(t => t.id === i.recurring_id)?.number } : {}) }} />
  </Card>
}

function ApplyCustomerCredit({ credit, invoices, onDone }: { credit: D; invoices: D[]; onDone: () => Promise<void> }) {
  const [alloc, setAlloc] = useState<Record<string, string>>({})
  const open = invoices.filter(i => i.kind === 'invoice' && i.status === 'issued' && i.customer_id === credit.customer_id && i.open_cents > 0)
  return <details className="details"><summary>Apply customer credit</summary>
    <p>{moneyText(credit.open_cents)} is available for this customer's invoices. This applies an existing credit; it does not send money.</p>
    <Form label="Apply customer credit" submit={b => command('customer-credit.allocate', { ...b, creditId: credit.id, allocations: Object.entries(alloc).filter(([, amount]) => amount).map(([targetId, amount]) => ({ targetId, amount })) })} onDone={onDone}>
      <Field label="Credit application date" name="date" type="date" defaultValue={today()} required />
      <OpenItems open={open} alloc={alloc} setAlloc={setAlloc} legend="Apply credit to these invoices" />
    </Form>
  </details>
}

function Invoices({ data, reload }: { data: D; reload: () => Promise<void> }) {
  const search=useLocation({select:location=>location.searchStr})
  const { state } = useShared()
  const [selected, setSelected] = useState<string | null>(() => new URLSearchParams(search).get('invoice')), [editing, setEditing] = useState<{ invoice?: D; creditFor?: D } | null>(null)
  useEffect(()=>{setSelected(new URLSearchParams(search).get('invoice'))},[search])
  const invoices = data.invoices as D[], current = invoices.find(i => i.id === selected)
  const sum = (f: (i: D) => boolean) => invoices.filter(i => i.kind === 'invoice' && f(i)).reduce((s, i) => s + i.total_cents, 0)
  const count = (f: (i: D) => boolean) => invoices.filter(i => i.kind === 'invoice' && f(i)).length
  if (editing) return <InvoiceEditor {...editing} invoices={invoices} onCancel={() => setEditing(null)} onDone={async saved => { await reload(); setSelected(saved.id); setEditing(null) }} />
  const groups: [string, (i: D) => boolean][] = [['Draft', i => i.status === 'draft'], ['Approved', i => i.status === 'approved'], ['Issued', i => i.status === 'issued' && i.open_cents === i.total_cents], ['Part paid', i => i.status === 'issued' && i.open_cents > 0 && i.open_cents < i.total_cents], ['Paid', i => i.status === 'issued' && i.open_cents === 0 && !writtenOff(i, invoices)],
    ...(invoices.some(i => writtenOff(i, invoices)) ? [['Written off', i => writtenOff(i, invoices)] as [string, (i: D) => boolean]] : [])]
  // The list has the page to itself until an invoice is chosen; then its record opens beside it.
  return <>
    <InvoicePipeline stages={groups.map(([label, f]) => ({ label, cents: sum(f), count: count(f) }))} />
    <div className={current ? 'split split-wide-left' : 'invoice-list-only'}>
      <Card title="Invoices" actions={<>
        {invoices.length > 0 && <a className="btn btn-secondary" href="/api/pantry/sales/invoices.csv" download>Download invoice CSV</a>}
        {state.actor.can.record && <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>Create invoice</button>}
      </>}>
        {!current && invoices.length > 0 && <p className="hint">Choose an invoice to review, approve or issue it.</p>}
        <Table heads={['Customer', 'Number', 'Issue date', 'Due date', 'Amount', 'Open balance', 'Status']} figures={[4, 5]} empty={state.contacts.some((c: D) => c.kind === 'customer') ? 'No invoices yet.' : 'Add a customer first, then create an invoice.'}>
          {invoices.map(i => { const [label, tone] = invoiceStatus(i, invoices); return <tr key={i.id} className={selected === i.id ? 'selected' : ''} tabIndex={0} onClick={() => setSelected(i.id)} onKeyDown={k => { if (k.key === 'Enter') setSelected(i.id) }}>
            <td>{i.customer_name}</td><td><span className="nowrap">{i.number}</span>{invoiceFields(i).filter(field => field.value).map(({ key, label, value }) => <small className="sub block" key={key}>{label}: {value}</small>)}</td><td>{day(i.issue_date)}</td><td>{day(i.due_date)}</td><td className="fig">{i.kind === 'credit' ? '−' : ''}{moneyText(i.total_cents)}{abroad(i, 'total_cents')}</td><td className="fig">{['issued','void'].includes(i.status) ? <>{moneyText(i.open_cents)}{abroad(i, 'open_cents')}</> : '—'}</td><td><Chip tone={tone}>{label}</Chip>{i.viewed_at ? <small className="sub"> · Viewed</small> : i.sent_at ? <small className="sub"> · Sent</small> : null}</td></tr> })}
        </Table>
      </Card>
      {current && <InvoicePanel key={current.id + current.revision} i={current} data={data} onChange={reload} onEdit={() => setEditing({ invoice: current })} onCredit={() => setEditing({ creditFor: current })} />}
    </div>
  </>
}

/** A customer's open invoices or a vendor's open bills, the items a payment can pay. */
const openFor = (data: D, direction: string, contact: string): D[] => direction === 'received'
  ? (data.invoices as D[]).filter(i => i.kind === 'invoice' && i.status === 'issued' && i.open_cents > 0 && i.customer_id === contact)
  : (data.bills as D[]).filter(b => b.status !== 'void' && b.status !== 'draft' && b.open_cents > 0 && b.vendor_id === contact)

function OpenItems({ open, alloc, setAlloc, legend = 'Apply to open items' }: { open: D[]; alloc: Record<string, string>; setAlloc: (f: (a: Record<string, string>) => Record<string, string>) => void; legend?: string }) {
  return <fieldset className="allocations"><legend>{legend}</legend>{open.map(o => <div className="field" key={o.id}><label htmlFor={`al-${o.id}`}>{o.number ?? o.reference} — {moneyText(o.open_cents)} open</label><input id={`al-${o.id}`} inputMode="decimal" value={alloc[o.id] ?? ''} onChange={e => setAlloc(a => ({ ...a, [o.id]: e.target.value }))} /></div>)}</fieldset>
}

/** Apply what is still unapplied of a recorded payment (one recorded from a bank line, say) to open invoices or bills. */
function ApplyPayment({ p, data, onDone }: { p: D; data: D; onDone: () => Promise<void> }) {
  const open = openFor(data, p.direction, p.contact_id), [alloc, setAlloc] = useState<Record<string, string>>(() => {
    const exact = open.filter(o => o.open_cents === p.unallocated_cents)
    return exact.length === 1 ? { [exact[0].id]: (p.unallocated_cents / 100).toFixed(2) } : {}
  })
  const what = p.direction === 'received' ? 'invoices' : 'bills'
  return <Card title={`Apply the ${moneyText(p.amount_cents)} payment ${p.direction === 'received' ? 'from' : 'to'} ${p.contact_name}`}>
    <p>{moneyText(p.unallocated_cents)} of it is not applied to any of their {what} yet{p.allocations.length ? `; ${moneyText(p.amount_cents - p.unallocated_cents)} already is` : ''}.</p>
    {open.length ? <Form label="Apply payment" submit={() => command('payment.allocate', { paymentId: p.id, allocations: Object.entries(alloc).filter(([, v]) => v).map(([targetId, amount]) => ({ targetId, amount })) })} onDone={onDone}>
      <OpenItems open={open} alloc={alloc} setAlloc={setAlloc} legend={`Pays these open ${what}`} />
    </Form> : <p className="hint">{p.contact_name} has no open {what}. Record the {p.direction === 'received' ? 'invoice' : 'bill'} first, then apply this payment to it here.</p>}
  </Card>
}

/** What a new payment of `amount` most likely pays: the one open item it equals, or the only open item it fits. */
function likelyAllocation(open: D[], amount: string): Record<string, string> {
  const cents = Math.round(Number(amount.replace(/[$,\s]/g, '')) * 100)
  if (!Number.isFinite(cents) || cents <= 0) return {}
  const exact = open.filter(o => o.open_cents === cents), only = open.length === 1 && cents <= open[0].open_cents ? open : []
  const target = exact.length === 1 ? exact[0] : only[0]
  return target ? { [target.id]: (cents / 100).toFixed(2) } : {}
}

function Payments({ data, reload }: { data: D; reload: () => Promise<void> }) {
  const { state } = useShared(), [direction, setDirection] = useState('received'), [contact, setContact] = useState(''), [selected, setSelected] = useState<string | null>(null)
  const [bankId, setBankId] = useState('')
  const payingBank = state.bankAccounts.find((b: D) => b.id === bankId)
  const card = direction === 'paid' && state.accounts.some((a: D) => a.id === payingBank?.account_id && a.type === 'liability')
  const open = openFor(data, direction, contact)
  const [alloc, setAllocState] = useState<Record<string, string>>({}), [formKey, setFormKey] = useState<string>(() => crypto.randomUUID()), [amount, setAmount] = useState(''), [typed, setTyped] = useState(false)
  // The open item the amount pays is filled in for you; once you change an allocation yourself, it is yours.
  const setAlloc = (f: (a: Record<string, string>) => Record<string, string>) => { setTyped(true); setAllocState(f) }
  const choose = (nextContact: string, nextAmount: string, nextDirection = direction) => { setTyped(false); setAllocState(likelyAllocation(openFor(data, nextDirection, nextContact), nextAmount)) }
  const current = (data.payments as D[]).find(p => p.id === selected && !p.reversal_id)
  return <div className="split split-wide-left">
    <Card title="Payments recorded">
      <p className="hint">Payments received at your bank, paid online from an invoice link through your Stripe account, or made to vendors. Approve customer balance refunds here, including returns through Stripe. Choose a payment with an unapplied amount to apply it to an invoice or bill.</p>
      <Table heads={['Date', 'Direction', 'Customer or vendor', 'Bank', 'Amount', 'Unapplied']} figures={[4, 5]} empty="No payments recorded yet.">
        {(data.payments as D[]).map(p => <tr key={p.id} className={p.reversal_id ? 'muted' : selected === p.id ? 'selected' : ''} tabIndex={0} onClick={() => setSelected(p.id)} onKeyDown={k => { if (k.key === 'Enter') setSelected(p.id) }}><td>{day(p.payment_date)}</td><td>{p.direction === 'received' ? 'Received' : 'Paid'}{p.reversal_id ? ' (reversed)' : ''}</td><td>{p.contact_name}</td><td>{p.bank_name}<small className="sub block">{p.method}{p.card_last4 ? ` · …${p.card_last4}` : ''}{p.reference ? ` · ${p.reference}` : ''}</small></td><td className="fig">{moneyText(p.amount_cents)}</td><td className="fig">{moneyText(p.unallocated_cents)}{!p.reversal_id && p.unallocated_cents > 0 && state.actor.can.record && <> <button type="button" className="btn btn-link" onClick={() => setSelected(p.id)}>Apply</button></>}</td></tr>)}
      </Table>
    </Card>
    <div className="stack">
    {current && current.direction === 'received' && state.actor.can.record && <Card title="Customer balance refund"><RefundCustomerBalance sourceKind="payment" source={current} data={data} onDone={reload} /></Card>}
    {current && current.unallocated_cents > 0 && state.actor.can.record && <ApplyPayment key={current.id + current.unallocated_cents} p={current} data={data} onDone={async () => { setSelected(null); await reload() }} />}
    {state.actor.can.record && <Card title="Record a payment">
      <Form key={formKey} label="Record payment" submit={b => command('payment.record', { ...b, requestId: formKey, allocations: Object.entries(alloc).filter(([, v]) => v).map(([targetId, amount]) => ({ targetId, amount })) })} onDone={async () => { setAllocState({}); setTyped(false); setAmount(''); setContact(''); setBankId(''); setFormKey(crypto.randomUUID()); await reload() }}>
        <div className="grid-form">
          <Field label="Direction" name="direction" value={direction} onChange={(e: any) => { setDirection(e.target.value); setContact(''); choose('', amount, e.target.value) }} required options={[{ value: 'received', label: 'Received from a customer' }, { value: 'paid', label: 'Paid to a vendor' }]} />
          <Field label={direction === 'received' ? 'Customer' : 'Vendor'} name="contactId" value={contact} onChange={(e: any) => { setContact(e.target.value); choose(e.target.value, amount) }} required options={contactOptions(state.contacts, direction === 'received' ? 'customer' : 'vendor')} />
          <Field label="Date" name="date" type="date" defaultValue={today()} required />
          <Field label="Amount" name="amount" required inputMode="decimal" value={amount} onChange={(e: any) => { setAmount(e.target.value); if (!typed) setAllocState(likelyAllocation(open, e.target.value)) }} />
          {state.bankAccounts.length ? <Field label="Bank or card account" name="bankAccountId" required value={bankId} onChange={(e: any) => setBankId(e.target.value)} options={state.bankAccounts.map((b: D) => ({ value: b.id, label: `${b.name} (…${b.number_last4})` }))} />
            : <div role="status" className="callout callout-warn field-wide"><strong>Add a bank account first</strong><span>A payment is recorded against the bank account it went through, and this Pantry has none yet. Add one under <a href="/app/bank?tab=statements">Bank › Statements › Add a bank or card account</a>, linked to a ledger account such as 1000 Operating checking, then record the payment here.</span></div>}
          <DimensionFormFields label="Payment" />
          <Field label="Reference" name="reference" />
          {card ? <p className="hint">Card payment · …{payingBank.number_last4}. Kept out of 1099-NEC totals.</p> : <Field label="How it was paid" name="method" options={[{ value: 'check', label: 'Check' }, { value: 'ach', label: 'ACH' }, { value: 'wire', label: 'Wire' }, { value: 'cash', label: 'Cash' }, { value: 'card', label: 'Card' }, { value: 'payment-network', label: 'Payment network (e.g. PayPal)' }]} hint="Card and payment-network payments stay out of 1099-NEC totals" />}
        </div>
        {open.length > 0 && <><OpenItems open={open} alloc={alloc} setAlloc={setAlloc} legend={`Pays these open ${direction === 'received' ? 'invoices' : 'bills'}`} />
          <p className="hint">The {direction === 'received' ? 'invoice' : 'bill'} this amount pays is filled in, so recording the payment also marks it paid. Change the amounts, or clear them to record the payment unapplied.</p></>}
      </Form>
    </Card>}
    <VendorCredits data={data} reload={reload} />
    </div>
  </div>
}

function VendorCredits({ data, reload }: { data: D; reload: () => Promise<void> }) {
  const { state } = useShared(), [selected, setSelected] = useState(''), [alloc, setAlloc] = useState<Record<string, string>>({}), [formKey, setFormKey] = useState(0)
  const credits = (data.vendorCredits ?? []) as D[], current = credits.find(c => c.id === selected && c.unallocated_cents > 0)
  const open = current ? openFor(data, 'paid', current.vendor_id) : []
  return <Card title="Vendor credits">
    <Table heads={['Vendor', 'Reference', 'Credit', 'Unapplied']} figures={[2, 3]} empty="No vendor credits recorded.">
      {credits.map(c => <tr key={c.id}><td>{c.vendor_name}</td><td>{c.reference}</td><td className="fig">{moneyText(c.amount_cents)}</td><td className="fig">{moneyText(c.unallocated_cents)}{c.unallocated_cents > 0 && state.actor.can.record && <button type="button" className="btn btn-link" onClick={() => { setSelected(c.id); setAlloc({}) }}>Apply credit</button>}</td></tr>)}
    </Table>
    {current && state.actor.can.record && <Form label="Apply vendor credit" submit={b => command('vendor-credit.allocate', { ...b, creditId: current.id, allocations: Object.entries(alloc).filter(([, amount]) => amount).map(([targetId, amount]) => ({ targetId, amount })) })} onDone={async () => { setSelected(''); setAlloc({}); await reload() }}>
      <p>{current.vendor_name} · {current.reference}: {moneyText(current.unallocated_cents)} available.</p>
      <Field label="Application date" name="date" type="date" defaultValue={today()} required />
      <OpenItems open={open} alloc={alloc} setAlloc={setAlloc} legend="Apply credit to these bills" />
    </Form>}
    {state.actor.can.record && <Form key={formKey} label="Record vendor credit" submit={b => command('vendor-credit.record', b)} onDone={async () => { setFormKey(k => k + 1); await reload() }}>
      <Field label="Vendor" name="vendorId" required options={contactOptions(state.contacts, 'vendor')} />
      <Field label="Vendor's credit reference" name="reference" required />
      <Field label="Credit date" name="date" type="date" defaultValue={today()} required />
      <Field label="Credit amount" name="amount" inputMode="decimal" required />
      <DimensionFormFields label="Vendor credit" />
      <Field label="Original expense or asset account" name="accountId" required options={accountOptions(state.accounts, a => ['expense', 'asset'].includes(a.type) && !['bank', 'receivable', 'payable'].includes(a.subtype))} />
    </Form>}
  </Card>
}


/** The page's destinations in three groups: selling, paying, and the records and templates behind them. */
const TAB_GROUPS = [
  { label: 'Sales', tabs: ['Invoices', 'Estimates', 'Recurring', 'Sales receipts', 'Customer deposits'] },
  { label: 'Bills & payments', tabs: ['Bills', 'Payments'] },
  { label: 'Records', tabs: ['Customers & vendors', 'Products & services', 'Invoice templates', 'Deliveries'] },
]

export function Sales({ billId }: { billId?: string } = {}) {
  // Overview's Customers and vendors step opens this page at ?tab=contacts.
  const location=useLocation(), recordOpen=useChildMatches({select:m=>m.length>0}), params=useParams({strict:false}) as {customerId?:string;vendorId?:string}, narrow=useNarrow()
  useTrackPrevious()
  const [requestedTab, setTab] = useAddressTab('/app/sales', [['Invoices', 'invoices'], ['Sales receipts', 'receipts'], ['Invoice templates', 'templates'], ['Customers & vendors', 'contacts'], ['Bills', 'bills'], ['Payments', 'payments'], ['Estimates', 'estimates'], ['Customer deposits', 'deposits'], ['Recurring', 'recurring'], ['Deliveries', 'deliveries'], ['Products & services', 'items']], billId || /^#?bill-/.test(location.hash) ? 'Bills' : undefined)
  const { data, error, reload } = useView<D>('sales'), shared = useShared()
  const role = shared.state.actor.role
  const showReceipts = role === 'owner' || (['bookkeeper', 'accountant', 'viewer'].includes(role) && shared.state.actor.policy?.bankAccounts == null)
  const tabs = role === 'sales' ? ['Invoices', 'Estimates', 'Recurring', 'Deliveries', 'Customers & vendors'] : role === 'payables-clerk' ? ['Bills', 'Customers & vendors'] : ['Invoices', ...(showReceipts ? ['Sales receipts'] : []), 'Invoice templates', ...(['owner', 'bookkeeper', 'accountant', 'viewer'].includes(role) ? ['Estimates'] : []), 'Recurring', 'Bills', 'Payments', ...(mayRecordDeposits(shared.state) ? ['Customer deposits'] : []), 'Deliveries', 'Customers & vendors', 'Products & services']
  const tab = recordOpen ? 'Customers & vendors' : tabs.includes(requestedTab) ? requestedTab : tabs[0]
  const refresh = async () => { await reload(); await shared.reload() }
  // A customer or vendor path: beside its list rail at 1440, its own page (no list) at 1180 px and below.
  // The tree keeps its shape across that breakpoint, so resizing never remounts the record or drops an open editor.
  return <GuardProvider>
    {!(recordOpen && narrow) && <><PageHead title="Sales & bills" />
    <Tabs tabs={tabs} groups={TAB_GROUPS} current={tab} onChange={setTab} pick="Show" /></>}
    {recordOpen ? <RecordSplit rail={<Contacts rail selected={params.customerId ?? params.vendorId} />}><Outlet /></RecordSplit> : tab === 'Sales receipts' ? <SalesReceipts /> : tab === 'Estimates' ? <Estimates onChange={refresh} /> : tab === 'Invoice templates' ? <InvoiceTemplates /> : tab === 'Customers & vendors' ? <Contacts /> : tab === 'Products & services' ? <Items /> : !data ? <Loading error={error} what="sales and bills" /> : tab === 'Invoices' ? <Invoices data={data} reload={refresh} /> : tab === 'Recurring' ? <Recurring data={data} reload={refresh} />
      : tab === 'Customer deposits' ? <CustomerDeposits sales={data} onChange={refresh} /> : tab === 'Bills' ? <Bills initialBillId={billId} data={data} reload={refresh} /> : tab === 'Deliveries' ? <Card title="Deliveries"><p className="hint">Every invoice and reminder Pantry has sent, with the mail provider's answer. Accepted means the provider took the message, not that the customer read it; "Viewed" on an invoice means the customer opened its link.</p><Deliveries data={data} /></Card> : <Payments data={data} reload={refresh} />}
  </GuardProvider>
}
