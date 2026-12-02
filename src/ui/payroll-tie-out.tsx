import { Link } from '@tanstack/react-router'
import { Help } from './help'
import { Card, Chip, command, day, Field, Form, Table, moneyText, useShared, type D } from './kit'

const csvExample = [
  'kind,state,account_codes,amount',
  '941-wages,,6600,28350.00',
  '941-taxes,,6610|2310,3100.00',
  'suta-wages,NY,6640,21000.00',
  'suta-taxes,NY,6650,128.00',
  'liability-payments,,2300,900.00',
].join('\n')

export function PayrollComparisons({ value }: { value: D }) {
  return <>
    {value.evidence && <p>Evidence uploaded {day(value.evidence.uploadedAt)} · {value.evidence.documentId
      ? <a href={`/api/pantry/documents/${value.evidence.documentId}`} download>{value.evidence.fileName}</a> : value.evidence.fileName}</p>}
    {value.problems.length > 0 ? <ul>{value.problems.map((problem: string) => <li key={problem}>{problem}</li>)}</ul>
      : !value.active && <p>{value.check.detail}</p>}
    {value.totals.length > 0 && <Table heads={['Provider total', 'Ledger accounts', 'Provider', 'Ledger', 'Difference']} figures={[2, 3, 4]}>
      {value.totals.map((t: D) => <tr key={`${t.kind}:${t.state}:${t.accountIds.join(',')}`}>
        <td>{t.label}</td><td>{t.accounts.join(', ')}</td><td className="fig">{moneyText(t.providerCents)}</td>
        <td className="fig">{t.ledgerCents === null ? 'Unavailable' : moneyText(t.ledgerCents)}</td>
        <td className="fig">{t.differenceCents === null ? 'Unavailable' : moneyText(t.differenceCents)}</td>
      </tr>)}
    </Table>}
    {value.runs.length > 0 && <>
      <h4>Imported pay runs in this quarter</h4>
      <ul>{value.runs.map((p: D) => <li key={p.id}>{day(p.date)} · {p.entryId
        ? <Link to="/app/reports" search={{ report: 'general-ledger', from: p.date, to: p.date, basis: 'accrual', record: `entry:${p.entryId}` }}>{p.id}</Link>
        : p.id}{p.problem && ` · ${p.problem}`}</li>)}</ul>
    </>}
  </>
}

export function PayrollTieOut({ value, locked, onChange }: { value: D; locked: boolean; onChange: () => Promise<void> }) {
  const canUpload = ['owner', 'accountant'].includes(useShared().state.actor.role) && !locked
  const status = value.active ? value.check.ok ? 'Tied' : 'Review needed' : 'No payroll identified'
  return <div id="payroll-tie-out"><Card title="Quarterly payroll tie-out" actions={<Chip tone={value.check.ok ? 'good' : 'warn'}>{status}</Chip>}>
    <PayrollComparisons value={value} />
    {canUpload && <>
      <Help label="Prepare payroll evidence"><p>Use aggregate amounts from the provider’s Form 941, state unemployment reports and liability payment records. Leave state blank for federal and payment rows. Include both wage and tax totals for each state and one payment total per payroll liability account, using zero where no payment was made.</p>
        <p>Replace the example account codes with accounts that record the same wage and tax basis as the provider reports. Use a pipe to combine accounts. Use dedicated payroll liability accounts and record their payments and refunds separately from accruals and transfers. Pantry compares the net cash movement posted to each mapped liability.</p>
        <p>Use the four columns in the example and enter only aggregate totals for the selected quarter. The original CSV is saved with the books.</p>
        <a download="payroll-evidence-example.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csvExample)}`}>Download example CSV</a>
      </Help>
      <Form label={value.evidence ? 'Replace payroll evidence' : 'Upload payroll evidence'} onDone={onChange}
        submit={async b => {
          if (!(b.file instanceof File) || !b.file.size) throw new Error('Choose a CSV file')
          if (b.file.size > 64_000) throw new Error('Choose a CSV file of at most 64,000 bytes')
          const bytes = await b.file.arrayBuffer()
          let content: string
          try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
          catch { throw new Error('Save the CSV as UTF-8 and upload it again') }
          return command('payroll.evidence-upload', { period: value.period, revision: value.evidence?.revision, fileName: b.file.name, content })
        }}>
        <Field label="Payroll evidence CSV" name="file" type="file" accept=".csv,text/csv" required />
      </Form>
    </>}
  </Card></div>
}
