import { timeText } from './display-time'
import { Link, useNavigate } from '@tanstack/react-router'
import { Action, Chip, Table, command, day, usd, type D } from './kit'
import { Help } from './help'

/** Stripe clearing as a status line on the Stripe payouts card (DD-3): whether the ledger's clearing
 * matches Stripe, when Stripe's balance was observed, and the evidence download. The provider snapshot
 * is current evidence, separately labeled from the books: the comparison and the provider items still
 * waiting fold under "Clearing evidence". */
export function ClearingStatus({ value, canPrepare = false }: { value: D | null | undefined; canPrepare?: boolean }) {
  const navigate = useNavigate()
  if (!value) return null
  const waiting = value.items.filter((item: D) => !['posted', 'adopted', 'legacy-covered', 'covered'].includes(item.status))
  const fee = value.disputeFee
  return <div className="clearing-status">
    <p className="clearing-line"><Chip tone={value.ok ? 'good' : 'warn'}>{value.ok ? 'Matches provider' : 'Needs attention'}</Chip>
      <span>{value.observedAt ? <>Stripe balance observed <time dateTime={value.observedAt}>{timeText(value.observedAt)}</time>.</> : 'No Stripe balance has been observed.'}</span>
      <a href="/api/pantry/stripe/clearing" download="stripe-clearing.json">Download comparison and item evidence</a></p>
    {value.reason && <p role="status">{value.reason}</p>}
    {!value.complete && <p role="status">The provider read is incomplete; this comparison cannot establish a tie.</p>}
    {fee && <div className="callout callout-warn">
      <div><strong>Unbooked Stripe dispute fee</strong>
        <p>Stripe item {fee.id} dated {day(fee.date)} reduced the Stripe balance by {usd(fee.amountCents)}. That fee accounts for the full clearing difference.</p>
        {canPrepare && <Action run={async () => {
          await command('proposal.stripe-dispute-fee', { id: fee.id, revision: fee.revision })
          await navigate({ to: '/app/agents' })
        }}>Prepare correction</Action>}
      </div>
    </div>}
    <Help label="Clearing evidence">
      <p>This is the latest provider comparison, independent of the report date and cash/accrual display.</p>
      <Table heads={['Ledger clearing', 'Stripe available + pending', 'Difference']} figures={[0, 1, 2]}>
        <tr><td className="fig">{usd(value.ledgerCents)}</td><td className="fig">{value.providerCents === null ? 'Not observed' : usd(value.providerCents)}</td><td className="fig">{value.differenceCents === null ? 'Not compared' : usd(value.differenceCents)}</td></tr>
      </Table>
      <Table heads={['Provider item', 'Date', 'Activity', 'Net', 'Status', 'Reason']} figures={[3]} caption="Stripe clearing evidence" empty="No unmatched provider items.">
        {waiting.map((item: D) => <tr key={item.id}><td>{item.id}{item.sourceId && <small className="sub block">{item.sourceId}</small>}</td><td>{day(item.date)}</td><td>{item.type}</td><td className="fig">{usd(item.netCents)}</td><td>{item.status}</td><td>{item.reason}{item.entryId && <> · <Link to="/app/reports" search={{ record: `entry:${item.entryId}` }}>Open posting</Link></>}</td></tr>)}
      </Table>
    </Help>
  </div>
}
