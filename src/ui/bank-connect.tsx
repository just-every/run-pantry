// Connect a bank or card, start to finish on one page: sign in through Plaid
// Link, choose which Pantry bank account each of the institution's accounts
// feeds (an existing one, a new one, or none), then the first transactions arrive.
import { Link, useSearch } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import type { ConnectionDisclosure } from '../pantry/data-services'
import { Card, Chip, command, Field, Loading, PageHead, accountOptions, today, usd, useShared, useView, type D } from './kit'
import { clearPendingLink, openLink, pendingLink } from './plaid-link'
import { DisclosureFacts } from './connection-disclosure'
import { SetupSteps } from './provider-guides'
import { HistoryFields } from './feed-history'

type Choice = { target: string; name: string; ledger: string; openingDate: string; openingBalance: string; historyMode: string; historyDate: string }
const CREATE = 'create'

/** The next free code in a hundred, for a ledger account made on this page. */
const nextCode = (accounts: D[], base: number, taken: string[]) => {
  for (let n = base; n < base + 100; n++) if (!accounts.some(a => a.code === String(n)) && !taken.includes(String(n))) return String(n)
  return String(base + 99)
}

function Choose({ connection, onDone }: { connection: D; onDone: (r: D) => void }) {
  const { state, reload } = useShared()
  const debt = (a: D) => a.kind.startsWith('credit') || a.kind === 'loan line of credit'
  const compatible = (a: D, b: D) => state.accounts.some((l: D) => l.id === b.account_id && l.active && l.type === (debt(a) ? 'liability' : 'asset'))
  const free = state.bankAccounts
  const [choices, setChoices] = useState<Record<string, Choice>>(() => Object.fromEntries(connection.accounts.map((a: D) => {
    const same = free.find((b: D) => compatible(a, b) && b.number_last4 === a.mask)
    const balance = a.balance_cents === null ? '' : ((debt(a) ? -a.balance_cents : a.balance_cents) / 100).toFixed(2)
    return [a.id, { target: a.bank_account_id ?? same?.id ?? '', name: a.name, ledger: CREATE, openingDate: today(), openingBalance: balance, historyMode: a.history_mode ?? 'booksStart', historyDate: a.history_start ?? '' }]
  })))
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const set = (id: string, patch: Partial<Choice>) => setChoices(c => ({ ...c, [id]: { ...c[id], ...patch } }))
  const used = new Set(state.bankAccounts.map((b: D) => b.account_id))
  const ledgers = (a: D) => accountOptions(state.accounts, l => l.subtype === 'bank' && l.type === (debt(a) ? 'liability' : 'asset') && !used.has(l.id))
  const submit = async () => {
    setBusy(true); setError('')
    try {
      const codes: string[] = [], accounts = []
      for (const a of connection.accounts as D[]) {
        const c = choices[a.id]
        const history = { mode: c.historyMode, ...(c.historyMode === 'explicit' ? { startDate: c.historyDate } : {}) }
        if (c.target !== 'new') { accounts.push({ id: a.id, bankAccountId: c.target, ...(c.target ? { history } : {}) }); continue }
        let ledger = c.ledger
        if (ledger === CREATE) {
          const card = debt(a), code = nextCode(state.accounts, card ? 2110 : 1020, codes)
          codes.push(code)
          ledger = (await command('account.save', { code, name: c.name, type: card ? 'liability' : 'asset', subtype: 'bank' })).id
        }
        accounts.push({ id: a.id, bankAccountId: 'new', history, new: { name: c.name, accountId: ledger, openingDate: c.openingDate, openingBalance: c.openingBalance } })
      }
      const r = await command('feed.map', { itemId: connection.id, accounts })
      await reload(); onDone(r)
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return <Card title={`2 · Choose where each ${connection.institution_name} account goes`}>
    <p className="hint">Each account feeds one Pantry bank or card account. Choose where its history starts; Pantry requests up to 24 months, as far as the bank provides. Leave out accounts you do not keep books for. History before your books start or in a locked period stays as reference.</p>
    <div className="connect-accounts">{connection.accounts.map((a: D) => { const c = choices[a.id]; return <fieldset key={a.id} className="connect-account">
      <legend>{a.name} <small className="sub">••{a.mask} · {a.kind}{a.balance_cents !== null ? ` · ${usd(a.balance_cents)}` : ''}</small></legend>
      <Field label="Brings transactions into" name={`target-${a.id}`} value={c.target} onChange={(e: any) => set(a.id, { target: e.target.value })}
        empty="Leave it out" options={[...free.filter((b: D) => compatible(a, b)).map((b: D) => ({ value: b.id, label: `${b.name} (…${b.number_last4})` })), { value: 'new', label: 'A new bank or card account' }]} />
      {c.target && <HistoryFields prefix={a.id} mode={c.historyMode} startDate={c.historyDate} onChange={patch => set(a.id, patch)} />}
      {c.target === 'new' && <div className="grid-form">
        <Field label="Name in Pantry" name={`name-${a.id}`} value={c.name} onChange={(e: any) => set(a.id, { name: e.target.value })} />
        <Field label="Ledger account" name={`ledger-${a.id}`} value={c.ledger} onChange={(e: any) => set(a.id, { ledger: e.target.value })} options={[{ value: CREATE, label: `Create “${c.name}” in the chart` }, ...ledgers(a)]} />
        <Field label="Opening date" name={`date-${a.id}`} type="date" value={c.openingDate} onChange={(e: any) => set(a.id, { openingDate: e.target.value })} hint="Balance date from your statement; choose feed history above" />
        <Field label="Balance on that day" name={`balance-${a.id}`} inputMode="decimal" value={c.openingBalance} onChange={(e: any) => set(a.id, { openingBalance: e.target.value })} hint={debt(a) ? 'What you owed, as a negative amount' : 'From that day’s statement'} />
      </div>}
    </fieldset> })}</div>
    <div className="form-end"><button type="button" className="btn btn-primary" disabled={busy} onClick={submit}>{busy ? 'Bringing transactions in…' : 'Bring transactions in'}</button>{error && <p role="alert" className="error">{error}</p>}</div>
  </Card>
}

export function Connect() {
  const feeds = useView<D & { disclosure: ConnectionDisclosure; disclosureVersion: string | null }>('bank/feeds'), shared = useShared()
  const search = useSearch({ from: '/app/bank_/connect' })
  const [connection, setConnection] = useState<D | null>(null), [result, setResult] = useState<D | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [acceptedVersion, setAcceptedVersion] = useState<string | null>(null), checkedReturn = useRef(false)
  const version = feeds.data?.disclosureVersion
  const canConfirm = shared.state.actor.can.owner
  const relink = feeds.data?.connections.find((c: D) => c.id === search.relink)
  const start = async (resume?: NonNullable<ReturnType<typeof pendingLink>>) => {
    setBusy(true); setError('')
    try {
      const saved = resume?.confirmation
      if (!canConfirm || !version || (resume ? saved?.version !== version || !(saved.expiresAt > Date.now()) : acceptedVersion !== version)) {
        throw new Error('Review and confirm the current Plaid connection disclosure to start again.')
      }
      setAcceptedVersion(null)
      const purpose = resume?.purpose ?? (relink ? `relink:${relink.id}` : 'connect')
      const link = resume
        ? { linkToken: resume.token, confirmationId: saved!.id, confirmationExpiresAt: saved!.expiresAt }
        : await command('feed.link-token', { itemId: relink?.id, disclosureVersion: version })
      const linked = await openLink(link.linkToken, purpose, !!resume, { id: link.confirmationId, version, expiresAt: link.confirmationExpiresAt })
      if (!linked) return
      if (purpose.startsWith('statements:')) window.location.assign('/app/bank?tab=statements')
      else if (purpose.startsWith('relink:')) {
        await command('feed.relinked', { itemId: purpose.slice(7), confirmationId: link.confirmationId })
        window.location.assign('/app/bank')
      } else setConnection(await command('feed.connect', { publicToken: linked.publicToken, institution: linked.institution, confirmationId: link.confirmationId }))
    } catch (e) {
      clearPendingLink()
      setError((e as Error).message)
      setAcceptedVersion(null)
      await feeds.reload()
    } finally { setBusy(false) }
  }
  useEffect(() => {
    if (!feeds.data || !search.oauth_state_id || checkedReturn.current) return
    checkedReturn.current = true
    const resume = pendingLink()
    if (resume) void start(resume)
    else setError('This bank sign-in has ended. Review and confirm the current Plaid connection disclosure to start again.')
  }, [feeds.data, search.oauth_state_id])
  useEffect(() => {
    const found = search.connection && feeds.data?.connections.find((c: D) => c.id === search.connection)
    if (found && !connection) setConnection(found)
  }, [feeds.data])
  if (!feeds.data) return <Loading error={feeds.error} what="bank feeds" />
  const a = feeds.data.availability
  return <>
    <PageHead title={relink ? `Re-link ${relink.institution_name}` : 'Connect a bank or card'} lead="Sign in to your bank through Plaid. Pantry never sees your bank password, and transactions arrive on their own from then on." actions={<Link to="/app/bank" className="btn btn-secondary">Back to Bank</Link>} />
    {!a.available ? <Card title={a.needsKeys ? 'Live bank feeds' : 'Not available on this installation'}><p>{a.reason}</p>
      <Link className="btn btn-primary" to="/app/bank" search={{ tab: 'statements' }}>Import a statement</Link>
      {a.needsKeys && <><SetupSteps provider="plaid" reason="" summary="Set up live bank feeds" owner={shared.state.actor.can.owner} />
        <details className="details"><summary>Plaid connection disclosure</summary><DisclosureFacts disclosure={feeds.data.disclosure} /></details></>}</Card> : <div className="connect stack">
      <Card title="1 · Sign in to your bank" actions={connection && <Chip tone="good">{connection.institution_name}</Chip>}>
        {connection ? <p className="hint">Connected to {connection.institution_name} with {connection.accounts.length} account{connection.accounts.length === 1 ? '' : 's'}.</p>
          : <><DisclosureFacts disclosure={feeds.data.disclosure} />
            {canConfirm ? <>
              <p className="hint">Plaid opens in a window over this page. Sign in to your bank or card issuer there.{a.environment === 'sandbox' ? ' This installation uses Plaid’s sandbox: sign in with user_good / pass_good.' : ''}</p>
              <label><input type="checkbox" disabled={busy} checked={!!version && acceptedVersion === version} onChange={e => setAcceptedVersion(e.target.checked ? version ?? null : null)} /> I’ve reviewed the Plaid connection disclosure and fees.</label>
              <div className="form-end"><button type="button" className="btn btn-primary" disabled={busy || !version || acceptedVersion !== version || (!!search.relink && !relink)} onClick={() => void start()}>{busy ? 'Opening Plaid…' : relink ? 'Re-link through Plaid' : 'Connect a bank or card'}</button></div>
              {search.relink && !relink && <p>This bank connection is unavailable. Return to Bank to see current connections.</p>}
            </> : <p>Ask the owner to confirm and open Plaid Link.</p>}
            {error && <p role="alert" className="error">{error}</p>}</>}
      </Card>
      {connection && !result && <Choose connection={connection} onDone={setResult} />}
      {result && <Card title="3 · Transactions are coming in">
        {result.sync?.error ? <p className="error">{result.sync.message}</p> : <p><strong>{result.sync?.added ?? 0} transaction{result.sync?.added === 1 ? '' : 's'} came in</strong>{result.sync?.filed ? `, ${result.sync.filed} filed by your rules` : ''}{result.sync?.pending ? `, ${result.sync.pending} pending at the bank` : ''}. New ones arrive on their own; Pantry checks every few hours and as soon as the bank says there is news.</p>}
        {result.history && <p>{result.history.references.filter((r: D) => r.item_id === connection?.id).length} historical observations kept as reference; {result.history.duplicates.filter((r: D) => r.item_id === connection?.id && r.state === 'doubtful').length} possible duplicates waiting for your decision in Bank.</p>}
        <div className="form-end"><Link to="/app/bank" className="btn btn-primary">See transactions</Link></div>
      </Card>}
    </div>}
  </>
}
