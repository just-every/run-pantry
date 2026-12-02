import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'
import { Card, Chip, FileInput, Table, command, moneyText, type D } from './kit'
import { uploadSpreadsheet } from './move-in-sources'

export function MoveInQboRules() {
  const id = useId()
  const [file, setFile] = useState<File>()
  const [checked, setChecked] = useState<{ file: Awaited<ReturnType<typeof uploadSpreadsheet>>; preview: D }>()
  const [result, setResult] = useState<{ imported: number; alreadyImported: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const preview = checked?.preview

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await work() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return <Card title="QuickBooks Online bank rules">
    <p>In QuickBooks, open Rules and choose Export rules from the New rule menu. Set up the matching categories, bank accounts and payees in Pantry first.</p>
    <p className="hint">Rules are imported disabled. You can enable each one from <Link to="/app/bank" search={{ tab: 'rules' }}>Bank → Rules</Link>.</p>
    <div className="field">
      <label htmlFor={id}>QuickBooks bank-rule export</label>
      <FileInput id={id} accept=".xls,.xlsx,.csv" disabled={busy} onChange={e => {
        setFile(e.currentTarget.files?.[0])
        setChecked(undefined)
        setResult(undefined)
        setError('')
      }} />
    </div>
    <div className="row-actions">
      <button type="button" className="btn btn-secondary" disabled={busy || !file} onClick={() => void run(async () => {
        if (!file) return
        setChecked(undefined)
        setResult(undefined)
        if (file.size > 2_000_000) throw new Error('Choose a rules export up to 2 MB')
        const uploaded = await uploadSpreadsheet(file)
        setChecked({ file: uploaded, preview: await command('move-in.qbo-rules.preview', { file: uploaded }) })
      })}>Preview bank rules</button>
      {checked && preview && !result && <button type="button" className="btn btn-primary" disabled={busy || !preview.ready || !!preview.refused} onClick={() => void run(async () => {
        setResult(await command('move-in.qbo-rules.commit', { file: checked.file, fingerprint: preview.fingerprint }))
      })}>Import rules disabled</button>}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    {busy && <p role="status">Working…</p>}
    {result && <p role="status">{result.imported} imported disabled. {result.alreadyImported} already imported.</p>}
    {preview && !result && <Table heads={['Row', 'Rule', 'Priority', 'When', 'Mode', 'Files as', 'Status']} figures={[0, 2]} caption="Bank rule import preview">
      {preview.rows.map((rule: D) => <tr key={rule.row}>
        <td>{rule.row}</td><td>{rule.name || '—'}</td><td>{rule.priority ?? '—'}</td><td>{rule.condition ?? '—'}</td>
        <td>{rule.mode === 'automatic' ? 'Add automatically' : rule.mode === 'suggest' ? 'Suggest only' : '—'}</td>
        <td>{rule.splits?.map((split: D) => `${split.category} (${split.amount == null ? split.percent + '%' : moneyText(Math.round(Number(split.amount) * 100))})`).join(', ') ?? '—'}
          {rule.payee && <small className="sub">Payee {rule.payee}</small>}
          {rule.memo && <small className="sub">Memo “{rule.memo}”</small>}</td>
        <td>{rule.status === 'ready' ? <Chip tone="good">Ready · disabled on import</Chip> : rule.note}</td>
      </tr>)}
    </Table>}
  </Card>
}
