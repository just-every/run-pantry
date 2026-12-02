import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { Action, Card, Chip, Form, Loading, PageHead, Table, command, day, moneyText, useView } from './kit'

type Alert = {
  id: string
  kind: 'bill-approval' | 'payment-received'
  reference: string
  contact: string
  amount: number | null
  createdAt: string
  readAt: string | null
  pending: boolean
  superseded: boolean
  href: string
}

export function Notifications() {
  const { data, error, reload } = useView<{ alerts: Alert[] }>('notifications')
  return <>
    <PageHead title="Notifications" actions={<Link to="/app/settings/notifications" className="btn btn-secondary">Notification preferences</Link>} />
    <Card title="Inbox">
      {error || !data ? <Loading error={error} what="your notifications" /> :
        <Table caption="Notification inbox" heads={['Alert', 'Record', 'Amount', 'Received', 'Status']} figures={[2]} empty="No notifications yet.">
          {data.alerts.map(alert => <tr key={alert.id}>
            <td>{alert.kind === 'payment-received' ? 'Customer payment received' : alert.superseded ? 'Bill approval request superseded' : alert.pending ? 'Bill awaiting approval' : 'Bill submitted for approval'}</td>
            <td><a href={alert.href}>{alert.contact}{alert.reference && ` · ${alert.reference}`}</a></td>
            <td className="fig">{moneyText(alert.amount)}</td>
            <td>{day(alert.createdAt)}</td>
            <td>{alert.readAt ? <Chip>Read</Chip> : <Action run={async () => { await command('notification.read', { id: alert.id }); await reload() }}>Mark as read</Action>}</td>
          </tr>)}
        </Table>}
    </Card>
  </>
}

export function NotificationPreferences() {
  const { data, error, reload } = useView<{ billApproval: boolean; paymentReceived: boolean }>('notification-preferences')
  const [saved, setSaved] = useState(false)
  return <Card title="In-app alerts">
    <p>Choose which new alerts appear in your inbox. You’ll receive alerts for records your role gives you access to.</p>
    {error || !data ? <Loading error={error} what="notification preferences" /> :
      <Form label="Save notification preferences"
        submit={b => command('notification.preferences', { billApproval: b.billApproval === 'on', paymentReceived: b.paymentReceived === 'on' })}
        onDone={async () => { await reload(); setSaved(true) }}
        secondary={saved && <span role="status">Preferences saved.</span>}>
        <label className="check"><input type="checkbox" name="billApproval" defaultChecked={data.billApproval} onChange={() => setSaved(false)} /> Bills awaiting your approval</label>
        <label className="check"><input type="checkbox" name="paymentReceived" defaultChecked={data.paymentReceived} onChange={() => setSaved(false)} /> Customer payments received</label>
      </Form>}
    <p><Link to="/app/notifications">Open your notification inbox</Link></p>
  </Card>
}
