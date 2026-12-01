import { useState } from 'react'
import { JURISDICTIONS, type Jurisdiction } from '../pantry/address-tax'
import { Action, Card, Field, Form, Table, accountOptions, command, useShared, type D } from './kit'

const labels = { state: 'State', county: 'County', city: 'City', district: 'District' }
const percent = (rate: number) => (rate / 1000).toFixed(3)

export function AddressTaxCodes() {
  const { state, reload } = useShared()
  const [editing, setEditing] = useState<D | null>(null)
  const codes: D[] = state.taxCodes.filter((code: D) => code.jurisdictions)
  const canPost = state.actor.can.post
  const finish = async () => { await reload(); setEditing(null) }
  const parts: Jurisdiction[] = editing?.jurisdictions ? JSON.parse(editing.jurisdictions) : []

  return <Card title="Sales tax by address" actions={canPost && !editing && <button type="button" className="btn btn-secondary" onClick={() => setEditing({})}>Add address tax code</button>}>
    <p className="hint">Set the state, county, city and district rates you collect. A rule matches a city and ZIP code in its state. Add a street to limit it to that address. When rules overlap, choose the tax treatment on the invoice.</p>
    <Table heads={['Code', 'Address match', 'Jurisdictions', 'Combined rate', ...(canPost ? ['Actions'] : [])]} figures={[3]} empty="No address tax codes yet.">
      {codes.map(code => <tr key={code.id}>
        <td>{code.name}</td>
        <td>{code.address_city}, {code.state} {code.address_postal}{code.address_street && <small className="sub">{code.address_street}</small>}</td>
        <td>{(JSON.parse(code.jurisdictions) as Jurisdiction[]).map(part => <small className="sub" key={part.kind}>{labels[part.kind]} · {part.name} · {percent(part.rateMilliPercent)}%</small>)}</td>
        <td className="fig">{percent(code.rate_milli_percent)}%</td>
        {canPost && <td><button type="button" className="btn btn-link" onClick={() => setEditing(code)}>Edit {code.name}</button></td>}
      </tr>)}
    </Table>
    {canPost && editing && <Form key={editing.id ?? 'new'} label={editing.id ? 'Save address tax code' : 'Create address tax code'} className="grid-form" onDone={finish}
      secondary={<button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>Cancel</button>}
      submit={b => command('tax-code.save', {
        id: editing.id, revision: editing.revision, name: b.name, state: b.state, accountId: b.accountId,
        addressRule: { city: b.city, postalCode: b.postalCode, street: b.street },
        jurisdictions: JURISDICTIONS.filter(kind => kind === 'state' || b[`${kind}Name`].trim() || b[`${kind}Rate`].trim())
          .map(kind => ({ kind, name: b[`${kind}Name`], rate: b[`${kind}Rate`] })),
      })}>
      <Field label="Address tax code name" name="name" required defaultValue={editing.name} />
      <Field label="Match state" name="state" required defaultValue={editing.state ?? state.settings.entity?.state} options={state.settings.choices.states.map((s: string) => ({ value: s, label: s }))} />
      <Field label="Match city" name="city" required defaultValue={editing.address_city} />
      <Field label="Match ZIP code" name="postalCode" required defaultValue={editing.address_postal} maxLength={10} inputMode="numeric" />
      <Field label="Match street" name="street" defaultValue={editing.address_street} hint="Leave blank to match the city and ZIP code." />
      {!editing.id && <Field label="Address tax liability account" name="accountId" required options={accountOptions(state.accounts, a => a.subtype === 'tax')} />}
      {JURISDICTIONS.map(kind => {
        const part = parts.find(p => p.kind === kind)
        return <fieldset key={kind} className="stack"><legend>{labels[kind]} jurisdiction</legend>
          {kind !== 'state' && <Field label={`${labels[kind]} name`} name={`${kind}Name`} defaultValue={part?.name} />}
          <Field label={`${labels[kind]} rate (%)`} name={`${kind}Rate`} inputMode="decimal" required={kind === 'state'} defaultValue={part ? percent(part.rateMilliPercent) : ''} />
        </fieldset>
      })}
    </Form>}
    {canPost && editing?.id && <Action run={async () => {
      await command('tax-code.save', { id: editing.id, revision: editing.revision, retire: true })
      await finish()
    }}>Retire address tax code</Action>}
  </Card>
}
