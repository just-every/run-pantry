import { Link } from '@tanstack/react-router'
import { Help } from './help'
import { Card, Chip, command, day, Field, Form, Table, usd, useShared, type D } from './kit'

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
    {value.evidence ? <p>Evidence uploaded {day(value.evidence.uploadedAt)} · {value.evidence.fileName}</p> : <p>{value.check.items.length ? 'Quarterly payroll evidence is needed for the pay runs below.' : value.check.detail}</p>}
    {value.totals.length > 0 && <Table heads={['Provider total', 'Ledger accounts', 'Provider', 'Ledger', 'Difference']} figures={[2, 3, 4]}>
      {value.totals.map((t: D) => <tr key={`${t.kind}:${t.state}:${t.accountIds.join(',')}`}>
        <td>{t.label}</td><td>{t.accounts.join(', ')}</td><td className="fig">{usd(t.providerCents)}</td>
        <td className="fig">{t.ledgerCents === null ? 'Unavailable' : usd(t.ledgerCents)}</td>
        <td className="fig">{t.differenceCents === null ? 'Unavailable' : usd(t.differenceCents)}</td>
      </tr>)}
    </Table>}
    {value.runs.length > 0 && <>
      <h4>Pay runs to review</h4>
      <ul>{value.runs.map((p: D) => <li key={p.id}>{day(p.date)} · {p.entryId
        ? <Link to="/app/reports" search={{ report: 'general-ledger', from: p.date, to: p.date, basis: 'accrual', record: `entry:${p.entryId}` }}>{p.id}</Link>
        : p.id}{p.problem && ` · ${p.problem}`}</li>)}</ul>
    </>}
  </>
}

export function PayrollTieOut({ value, locked, onChange }: { value: D; locked: boolean; onChange: () => Promise<void> }) {
  const canUpload = ['owner', 'accountant'].includes(useShared().state.actor.role) && !locked
  const status = value.active ? value.check.ok ? 'Tied' : 'Review needed' : 'No payroll activity'
  return <div id="payroll-tie-out"><Card title="Quarterly payroll tie-out" actions={<Chip tone={value.check.ok ? 'good' : 'warn'}>{status}</Chip>}>
    <PayrollComparisons value={value} />
    {canUpload && <>
      <Help label="Prepare payroll evidence"><p>Use aggregate amounts from the provider’s Form 941, state unemployment reports and liability payment records. Leave state blank for federal and payment rows. Include both wage and tax totals for each state and one payment total per payroll liability account, using zero where no payment was made.</p>
        <p>Replace the example account codes with accounts that record the same wage and tax basis as the provider reports. Use a pipe to combine accounts. For payments Pantry compares bank-backed debits to the liability account, net of refunds and reversals.</p>
        <a download="payroll-evidence-example.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csvExample)}`}>Download example CSV</a>
      </Help>
      <Form label={value.evidence ? 'Replace payroll evidence' : 'Upload payroll evidence'} onDone={onChange}
        submit={async b => {
          if (!(b.file instanceof File) || !b.file.size) throw new Error('Choose a CSV file')
          if (b.file.size > 64_000) throw new Error('Choose a CSV file smaller than 64 KB')
          return command('payroll.evidence-upload', { period: value.period, revision: value.evidence?.revision, fileName: b.file.name, content: await b.file.text() })
        }}>
        <Field label="Payroll evidence CSV" name="file" type="file" accept=".csv,text/csv" required />
      </Form>
    </>}
  </Card></div>
}
