import type { ReactNode } from 'react'
import type { ConnectionDisclosure } from '../pantry/data-services'
import { dateText } from './display-time'

export function DisclosureFacts({ disclosure: d, extraPricing }: { disclosure: ConnectionDisclosure; extraPricing?: ReactNode }) {
  return <div className="stack" role="group" aria-label="Connection disclosure">
    <p><strong>Path</strong><br />{d.path}</p>
    <p><strong>Broker</strong><br />{d.broker}</p>
    <p><strong>Fees · billed by {d.biller}</strong><br />{d.fees} {d.pricing && <a href={d.pricing} target="_blank" rel="noreferrer">Provider prices</a>}{extraPricing}
      {d.pricingDate && <><br /><small>Prices checked {dateText(d.pricingDate)}</small></>}
    </p>
    <p><strong>Sent</strong><br />{d.sends}</p>
    <p><strong>Returned</strong><br />{d.receives}</p>
    {d.prerequisites && <p><strong>Before you start</strong><br />{d.prerequisites}</p>}
    {d.estimate && <p><strong>Steps and time</strong><br />{d.estimate}</p>}
  </div>
}
