import { useEffect, useState } from 'react'
import { Action, Card, Chip, command, Field, Form, Loading, PageHead, Table, today, useShared, useView, type D } from './kit'

type Timer = {
  timerId: string
  startedAt: number
  elapsedMinutes?: number
  entry: { personEmail: string; customerId: string; projectId: string; itemId: string; date: string; note: string }
}

const maxTimerSeconds = 24 * 60 * 60
const choose = (rows: D[]) => rows.map(r => ({ value: r.id ?? r.email, label: r.name }))

function readTimer(key: string): Timer | null {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') }
  catch { return null }
}

function ActiveTimer({ timer, data, setTimer, reload }: { timer: Timer; data: D; setTimer: (value: Timer | null) => void; reload: () => Promise<void> }) {
  const [clock, setClock] = useState(Date.now)
  const [saving, setSaving] = useState(false)
  const { startedAt, entry, timerId, elapsedMinutes } = timer
  useEffect(() => {
    if (elapsedMinutes !== undefined) return
    const tick = window.setInterval(() => setClock(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [elapsedMinutes])

  const seconds = elapsedMinutes === undefined ? Math.min(maxTimerSeconds, Math.max(0, Math.floor((clock - startedAt) / 1000))) : elapsedMinutes * 60
  const duration = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
  async function stop() {
    const minutes = elapsedMinutes ?? Math.min(maxTimerSeconds / 60, Math.floor((Date.now() - startedAt) / 60000))
    if (minutes < 1) throw new Error('Let the timer run for at least one minute or discard it.')
    // Freeze the stopped duration before sending it so a retry saves the same minutes.
    setTimer({ ...timer, elapsedMinutes: minutes })
    setSaving(true)
    try {
      await command('time.save', { ...entry, timerId, elapsedMinutes: minutes })
      setTimer(null)
      await reload()
    } finally { setSaving(false) }
  }

  return <Card title={elapsedMinutes === undefined ? 'Timer running' : 'Stopped timer'}>
    <p>{data.customers.find((r: D) => r.id === entry.customerId)?.name ?? 'Unavailable customer'} · {data.projects.find((r: D) => r.id === entry.projectId)?.name ?? 'Unavailable project'} · {data.services.find((r: D) => r.id === entry.itemId)?.name ?? 'Unavailable service'}</p>
    <p className="lead"><span role="timer" aria-label="Elapsed time">{duration}</span></p>
    {seconds === maxTimerSeconds && <p className="hint">This timer reached the 24-hour entry limit.</p>}
    <div className="form-end">
      <Action run={stop} tone="primary">{elapsedMinutes === undefined ? 'Stop and save timer' : 'Save stopped timer'}</Action>
      <Action run={async () => setTimer(null)} disabled={saving}>Discard timer</Action>
    </div>
  </Card>
}

function TimeRecorder({ data, actor, storageKey, reload }: { data: D; actor: D; storageKey: string; reload: () => Promise<void> }) {
  const [timer, setTimerState] = useState(() => readTimer(storageKey))
  const [timerMode, setTimerMode] = useState(!!timer)
  const [customer, setCustomer] = useState(''), [saved, setSaved] = useState(0)
  const setTimer = (value: Timer | null) => {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value))
    else sessionStorage.removeItem(storageKey)
    setTimerState(value)
  }

  if (timer) return <ActiveTimer timer={timer} data={data} setTimer={setTimer} reload={reload} />
  return <Card title={timerMode ? 'Track time' : 'Record time'} actions={actor.can.record && <button type="button" className="btn btn-secondary" onClick={() => setTimerMode(!timerMode)}>{timerMode ? 'Enter hours' : 'Use timer'}</button>}>
    <Form key={saved} label={timerMode ? 'Start timer' : 'Record hours'} submit={async b => {
      if (!timerMode) return command('time.save', b)
      const { personEmail, customerId, projectId, itemId, note } = b
      const startedAt = Date.now()
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: data.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(startedAt)
      setTimer({ timerId: crypto.randomUUID(), startedAt, entry: { personEmail, customerId, projectId, itemId, date, note } })
    }} onDone={async () => {
      setCustomer('')
      if (!timerMode) { setSaved(n => n + 1); await reload() }
    }} className="grid-form">
      <Field label="Person" name="personEmail" defaultValue={actor.email} options={choose(data.people)} required />
      {!timerMode && <Field label="Work date" name="date" type="date" defaultValue={today()} required />}
      <Field label="Customer" name="customerId" empty="Choose customer" options={choose(data.customers)} required onChange={(e: any) => setCustomer(e.target.value)} />
      <Field key={customer} label="Project" name="projectId" empty="Choose project" options={choose(data.projects.filter((p: D) => p.customer_id === customer))} required />
      <Field label="Service item" name="itemId" empty="Choose service" options={choose(data.services)} required />
      {!timerMode && <Field label="Hours" name="hours" inputMode="decimal" required hint="Up to 24 hours per entry" />}
      <Field label="Work notes" name="note" type="textarea" maxLength={timerMode ? 500 : undefined} />
    </Form>
  </Card>
}

export function Time() {
  const { state } = useShared(), { data, error, reload } = useView<D>('time')
  if (!data) return <Loading what="Time" error={error} />
  const storageKey = `pantry:time:${data.recorderId}`
  return <>
    <PageHead title="Time" lead="Track or enter hours against a customer, project and service. Waiting hours join that customer's next invoice." />
    <TimeRecorder key={storageKey} data={data} actor={state.actor} storageKey={storageKey} reload={reload} />
    {state.actor.role !== 'time-only' && state.actor.can.record && <Card title="Add project"><Form label="Add project" submit={b => command('time-project.save', b)} onDone={reload} className="grid-form"><Field label="Customer" name="customerId" empty="Choose customer" options={choose(data.customers)} required /><Field label="Project name" name="name" required /></Form></Card>}
    <Card title="Recorded hours"><Table heads={['Date', 'Person', 'Customer / project', 'Service', 'Hours', 'Status']} empty="No time recorded yet.">{data.entries.map((t: D) => <tr key={t.id}><td>{t.work_date}</td><td>{data.people.find((p: D) => p.email === t.person_email)?.name ?? t.person_email}</td><td>{t.customer}<small className="sub">{t.project}</small></td><td>{t.service}{t.note && <small className="sub">{t.note}</small>}</td><td>{(t.minutes / 60).toFixed(2)}</td><td><Chip>{t.invoiced ? 'On invoice' : 'Waiting for invoice'}</Chip></td></tr>)}</Table></Card>
  </>
}
