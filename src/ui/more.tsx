// Agent work, documents and the activity record.
import { TaxReadiness } from './tax-readiness'
import { useRef } from 'react'
import { FileInput, Action, Card, Chip, command, Details, Empty, Field, FileLink, Form, Loading, PageHead, Table, day, readFileBase64, moneyText, useShared, useView, useWho, type D } from './kit'
import { Icon } from './icons'
import { ProposalApproval } from './proposals'
import { LineTax } from './vat'

const KIND: Record<string, string> = { match: 'Bank match', journal: 'Journal entry', 'close-packet': 'Close packet', 'variance-note': 'Variance explanation' }

function ProposalBody({ p, accounts }: { p: D; accounts: D[] }) {
  const name = (id: string) => { const a = accounts.find(x => x.id === id); return a ? `${a.code} · ${a.name}` : id }
  const records = <Table heads={['Record', 'Party', 'Memo', 'Date', 'Amount']} figures={[4]} caption="What this changes, as the books hold it">
    {(p.records ?? []).map((r: D, i: number) => <tr key={i}><td>{r.what}</td><td>{r.party ?? 'None named'}</td><td>{r.memo || '—'}</td><td>{r.date ? day(r.date) : '—'}</td><td className="fig">{moneyText(r.amount_cents)}</td></tr>)}</Table>
  if (p.kind === 'match' || p.kind === 'journal' && p.payload.action) return records
  if (p.kind === 'journal') return <>
    {records}
    <Table heads={['Account', 'Debit', 'Credit']} figures={[1, 2]}>{p.payload.lines.map((l: D, i: number) => <tr key={i}><td>{name(l.accountId)}<LineTax code={l.taxCode} side={l.taxSide} net={Math.round(Number(l.taxNet) * 100)} /></td><td className="fig">{l.debit ? moneyText(Math.round(Number(l.debit) * 100)) : ''}</td><td className="fig">{l.credit ? moneyText(Math.round(Number(l.credit) * 100)) : ''}</td></tr>)}</Table>
    <blockquote className="evidence">{p.payload.passages.map((x: string, i: number) => <p key={i}>“{x}”</p>)}<footer>The agent gives these words as the document’s. Compare them before you approve. <a href={`/api/pantry/documents/${p.payload.documentId}`}>Open document</a></footer></blockquote>
  </>
  if (p.kind === 'close-packet' && p.payload.statementId) return <p>Statement balances and matched postings agree. <a href={`/app/bank?statement=${p.payload.statementId}`}>Review statement proof</a>. Approval records the reconciliation; it does not lock the period.</p>
  if (p.kind === 'close-packet') {
    const packet = p.payload.monthClose
    return <>
      <p>{p.payload.notes}</p>
      <ul>{p.payload.exceptions.map((e: string, i: number) => <li key={i}>{e}</li>)}</ul>
      {Array.isArray(packet?.routine?.findings) && Array.isArray(packet.routine.entries) && Array.isArray(packet.routine.priorEntries) && <details>
        <summary>Routine checks and sources</summary>
        <p>Approval leaves all tasks open. Existing journal and checklist grants work across months even before approval. To limit access, grant only close:packet and share selected packets at approval.</p>
        {p.status === 'approved' && <p>Packet ID for {p.payload.period} · <code>{p.id}</code></p>}
        <ul>{packet.routine.findings.map((f: D) => <li key={f.kind}><strong>{f.kind}</strong> · {f.fact}</li>)}</ul>
        {[packet.routine.entries, packet.routine.priorEntries].map((entries: string[], i) => entries.length > 0 && <div key={i}>
          <strong>{i ? 'Previous month' : 'Close month'}</strong>
          <ul>{entries.map((id, index) => <li key={id}><a href={`/api/pantry/reports/record/entry/${encodeURIComponent(id)}`}>Open cited entry {index + 1}</a></li>)}</ul>
        </div>)}
      </details>}
      {packet && <Details facts={{ 'Mechanical work': JSON.stringify(packet.mechanical), 'Statement work': JSON.stringify(packet.reconciliations), 'Corrections': JSON.stringify(packet.corrections), 'Schedule exceptions': JSON.stringify(packet.scheduleExceptions), 'Judgment evidence': JSON.stringify(packet.judgments) }} />}
    </>
  }
  return <><p>{p.payload.body}</p><p className="hint">Explanation only: it cites {p.payload.citations.length} posted entries and changes no figure.</p><ul>{p.payload.citations.map((id: string) => <li key={id}><a href={`/api/pantry/reports/record/entry/${id}`}>Open cited entry</a></li>)}</ul></>
}

export function Agents() {
  const { data, error, reload } = useView<D>('proposals'), shared = useShared(), who = useWho()
  if (!data) return <Loading error={error} what="agent work" />
  const waiting = data.proposals.filter((p: D) => p.status === 'proposed'), decided = data.proposals.filter((p: D) => p.status !== 'proposed')
  return <>
    <PageHead title="Agent work" lead="Review local proposals here. Approval rechecks the cited records, the period lock and your role. Signed Business work follows company policy." />
    <TaxReadiness />
    {!waiting.length && <Card title="Nothing waiting" className="empty-card"><Empty><p>No proposals are waiting. {shared.state.actor.can.owner ? 'Create an agent token in Settings › Agent access, then follow Agent work in the Pantry docs.' : ''}</p></Empty></Card>}
    {waiting.map((p: D) => <Card key={p.id} title={<><Icon name="agent" /> {KIND[p.kind]} from {p.agent_name}</>} actions={<Chip tone="agent">Proposed</Chip>}>
      <p><strong>{p.summary}</strong></p>
      <ProposalBody p={p} accounts={shared.state.accounts} />
      <ProposalApproval p={p} approveLabel={p.payload.action === 'approve-invoice' ? 'Approve invoice' : p.payload.action === 'allocate-payment' ? 'Approve allocation' : undefined} canApprove={shared.state.actor.can.record && (!p.payload.monthClose || ['owner', 'accountant'].includes(shared.state.actor.role))} onDone={async()=>{await reload();await shared.reload()}} />
      <Details facts={{ id: p.id, filed: p.created_at, cited: p.refs.map((r: D) => `${r.kind}:${r.id}`).join(', ') }} />
    </Card>)}
    {decided.length > 0 && <Card title="Decided"><Table heads={['Filed', 'Kind', 'Summary', 'Decision', 'By']}>
      {decided.map((p: D) => <tr key={p.id}><td>{day(p.created_at)}</td><td>{KIND[p.kind]}</td><td>{p.summary}{p.payload.monthClose && <details><summary>Close evidence</summary><ProposalBody p={p} accounts={shared.state.accounts} /></details>}</td><td>{p.status === 'approved' ? <Chip tone="good">Approved</Chip> : p.status === 'stale' ? <Chip tone="warn">Stale</Chip> : <Chip>Rejected</Chip>}</td><td>{who(p.decided_by)}</td></tr>)}
    </Table></Card>}
  </>
}

export function Documents() {
  const { data, error, reload } = useView<D>('documents'), shared = useShared(), who = useWho(), file = useRef<HTMLInputElement>(null)
  return <>
    <PageHead title="Documents" lead="Receipts, vendor invoices and statements, kept exactly as uploaded." />
    {shared.state.actor.can.record && <Card title="Upload a document"><Form label="Upload" submit={async b => command('document.upload', { ...(await readFileBase64(file.current)), note: b.note })} onDone={reload} className="grid-form">
      <div className="field"><label htmlFor="doc-file">File</label><FileInput id="doc-file" ref={file} type="file" required /></div><Field label="Note" name="note" />
    </Form></Card>}
    {!data ? <Loading error={error} what="documents" /> : <Card title="All documents"><Table heads={['Name', 'Attached to', 'Size', 'Uploaded', '']} figures={[2]} empty="No documents yet.">
      {data.documents.map((d: D) => <tr key={d.id} className="quiet-row" tabIndex={0}><td><FileLink id={d.id} name={d.name} mediaType={d.media_type} /></td><td>{d.linked_label ?? 'Nothing yet'}{d.duplicate_of && <small className="sub block"><Chip tone="warn">{d.duplicate_decision === 'skip' ? 'Duplicate skipped' : d.duplicate_decision === 'keep' ? 'Kept both' : 'Duplicate'}</Chip> <a href={`/api/pantry/documents/${d.duplicate_of}`}>Original</a>{!d.duplicate_decision && <> · <a href={`/app/receipts#document-${d.id}`}>Review duplicate</a></>}{d.duplicate_reason && <> · {d.duplicate_reason}</>}</small>}</td><td className="fig">{Math.ceil(d.size / 1024)} KB</td><td>{who(d.uploaded_by)}, {day(d.uploaded_at)}</td><td><div className="row-reveal"><a href={`/api/pantry/documents/${d.id}`}>Download</a><Details facts={{ 'Fingerprint (SHA-256)': d.sha256 }} code={['Fingerprint (SHA-256)']} /></div></td></tr>)}
    </Table></Card>}
  </>
}
