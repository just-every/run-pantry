// Business setup, people and agents: owner-only work.
import { operatorAuth, runtimeBindings, type Bindings } from '../auth.server'
import { authority, who } from './access'
import { limitsView } from './issuing-limits'
import { memberRoles, memberPolicy, privacyView } from './access-policy/settings'
import { date, now, optionalText, requireThat, sha256, text, uid, Fault, type Data } from './core'
import { all, audit, changed, guard, one, q, run, type Sql } from './db'
import type { Command, Context } from './context'
import { setHomeCurrency, workspaceCurrency, WORKSPACE_CURRENCIES } from '../money'
import { accountingPrefill } from './first-run'
import { companyZone } from './time-zone'

// The US legal profile: these entity types and states are US law. A business outside the US chooses
// 'other' and no state; its currency is the workspace currency below, never implied by the profile.
export const ENTITY_TYPES = ['sole-proprietorship', 'single-member-llc', 'multi-member-llc', 's-corporation', 'c-corporation', 'partnership', 'other']
export const STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ')

export async function entity(db: D1Database) {
  return await one(db, 'SELECT * FROM pt_entity WHERE id = 1')
}

/** What the company was installed with. A demo has its own books and takes none of it. */
const installed = (env: Bindings) => env.RER_DEMO === '1' ? null : accountingPrefill()

/** Load the workspace currency for this request, Cron tick or email before any amount is formatted. */
export async function loadHomeCurrency(env: Bindings) {
  setHomeCurrency((await one(env.DB, 'SELECT book_currency FROM pt_entity WHERE id = 1'))?.book_currency ?? installed(env)?.currency)
}

export async function requireEntity(db: D1Database) {
  const e = await entity(db)
  if (!e) throw new Fault(409, 'Set up the business first')
  return e
}

/** One setting for the whole company: its days for reminders, due dates and scheduled work. */
export const savedZone = async (db: D1Database): Promise<string> => (await one(db, 'SELECT time_zone FROM pt_sending WHERE id = 1'))!.time_zone

async function writeEntity(c: Context, b: Data, need: 'owner' | 'post') {
  const current = await entity(c.db)
  const legal = text(b.legalName, 'Legal name', 200)
  const entityType = text(b.entityType, 'Entity type')
  requireThat(ENTITY_TYPES.includes(entityType), 'Choose an entity type')
  const state = optionalText(b.state, 'US state of organization')
  requireThat(state === '' || STATES.includes(state), 'Choose the US state the business is organized in, or none for a business outside the US')
  const prefill = current ? null : installed(c.env)
  const chosenCurrency = optionalText(b.currency, 'Currency', 3)
  if (!chosenCurrency && prefill?.unsupportedCurrency) throw new Fault(400, `${prefill.unsupportedCurrency} is unavailable. Choose a supported currency.`)
  const currency = (chosenCurrency || current?.book_currency || prefill?.currency || 'USD').toUpperCase()
  requireThat(workspaceCurrency(currency), `Currency is one of ${WORKSPACE_CURRENCIES.join(', ')}`)
  const fy = Number(b.fiscalYearStart)
  requireThat(Number.isInteger(fy) && fy >= 1 && fy <= 12, 'Fiscal year start must be a month (1–12)')
  const taxMethod = text(b.taxMethod, 'Tax accounting method')
  requireThat(['cash', 'accrual', 'undeclared'].includes(taxMethod), 'Tax method is cash, accrual or undeclared (decided with your accountant)')
  const booksStart = date(b.booksStart, 'Books start date')
  const policies = optionalText(b.policies, 'Book and report policies', 5000)
  const revision = uid(), at = now(), saved = await savedZone(c.db), zone = b.timeZone ? companyZone(b.timeZone) : saved
  if (current) {
    requireThat(b.revision === current.revision, 'Business settings changed; reload', 409)
    const posted = await one(c.db, "SELECT 1 FROM pt_journal_entries WHERE status = 'posted' LIMIT 1")
    requireThat(current.books_start === booksStart || !posted, 'Books start cannot move once entries are posted', 409)
    // Amounts are stored as this currency's cents; changing it later would relabel every posted amount,
    // and dated foreign-amount rates are book-currency units per foreign unit.
    requireThat(current.book_currency === currency || !posted, 'Currency cannot change once entries are posted', 409)
    requireThat(current.book_currency === currency || !(await one(c.db, 'SELECT 1 FROM pt_currency_rates LIMIT 1')), 'Currency cannot change once foreign-amount rates are kept', 409)
  }
  // The same conditions hold inside the write, so a posting or Stripe connection that lands meanwhile refuses it.
  const fences: Sql[] = []
  if (current && current.book_currency !== currency) fences.push(guard("NOT EXISTS (SELECT 1 FROM pt_journal_entries WHERE status = 'posted') AND NOT EXISTS (SELECT 1 FROM pt_currency_rates)"))
  if (currency !== 'USD') {
    requireThat(!(await one(c.db, 'SELECT 1 FROM pt_stripe WHERE id = 1')), 'Online payment through Stripe is US-dollar only today: disconnect Stripe before keeping the books in another currency', 409)
    fences.push(guard('NOT EXISTS (SELECT 1 FROM pt_stripe WHERE id = 1)'))
  }
  await run(c.db, [authority(c.actor, need), ...fences,
    current
      ? q('UPDATE pt_entity SET legal_name = ?, entity_type = ?, state = ?, book_currency = ?, fiscal_year_start = ?, tax_method = ?, policies = ?, books_start = ?, revision = ?, updated_by = ?, updated_at = ? WHERE id = 1 AND revision = ?', legal, entityType, state, currency, fy, taxMethod, policies, booksStart, revision, c.actor.email, at, current.revision)
      : q("INSERT INTO pt_entity (id, legal_name, entity_type, state, book_currency, fiscal_year_start, book_basis, tax_method, policies, books_start, revision, updated_by, updated_at) VALUES (1, ?, ?, ?, ?, ?, 'accrual', ?, ?, ?, ?, ?, ?)", legal, entityType, state, currency, fy, taxMethod, policies, booksStart, revision, c.actor.email, at),
    changed(),
    ...(zone === saved ? [] : [q('UPDATE pt_sending SET time_zone = ?, revision = ?, updated_by = ?, updated_at = ? WHERE id = 1 AND time_zone = ?', zone, uid(), c.actor.email, at, saved), changed(),
      audit(who(c.actor), 'sending.time-zone', 'sending', '1', { before: saved, after: zone })]),
    audit(who(c.actor), current ? 'entity.update' : 'entity.create', 'entity', '1', { legalName: legal, entityType, state, currency, fiscalYearStart: fy, taxMethod, before: current, after: { id: 1, legal_name: legal, entity_type: entityType, state, book_currency: currency, fiscal_year_start: fy, book_basis: 'accrual', tax_method: taxMethod, policies, books_start: booksStart, revision, updated_by: c.actor.email, updated_at: at } })])
  setHomeCurrency(currency)
  return (await entity(c.db))!
}
/** An agent may name the zone again, but a different one is a change, which stays with the owner. */
export const sameEntity = (e: Data, b: Data, zone: string) => (!b.timeZone || companyZone(b.timeZone) === zone) && e.legal_name === b.legalName && e.entity_type === b.entityType && e.state === (b.state ?? '')
  && e.book_currency === b.currency && e.fiscal_year_start === b.fiscalYearStart && e.tax_method === b.taxMethod && e.books_start === b.booksStart
  && (b.policies === undefined || e.policies === b.policies)
const saveEntity: Command = { need: 'owner', run: (c, b) => writeEntity(c, b, 'owner') }

/** A signed company:record grant writes the first record only. The same details are returned unchanged; a change stays with the owner. */
export const createEntity: Command = { need: 'post', async run(c, b) {
  requireThat(c.actor.kind === 'agent' && 'delegated' in c.actor, 'Signed delegation required', 403)
  const current = await entity(c.db)
  if (current) requireThat(sameEntity(current, b, await savedZone(c.db)), 'The business is already set up', 409)
  const row = current ?? await writeEntity(c, b, 'post')
  return { ...row, time_zone: await savedZone(c.db) }
} }

const saveMember: Command = { need: 'owner', async run(c, b) {
  const email = text(b.email, 'Email', 254).toLowerCase()
  requireThat(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 'Enter a valid email')
  const role = text(b.role, 'Role')
  requireThat(memberRoles.includes(role as any), 'Choose a current role')
  const flag = (v: unknown) => (v === true || v === 'on' || v === 'true' || v === 1) && !['viewer', 'time-only'].includes(role) ? 1 : 0
  const row = { name: text(b.name, 'Name', 200), post: flag(b.canPost), lock: ['bookkeeper', 'accountant'].includes(role) ? flag(b.canLock) : 0, reopen: ['bookkeeper', 'accountant'].includes(role) ? flag(b.canReopen) : 0, active: b.active === false || b.active === 'false' ? 0 : 1 }
  // Editing someone's email moves that person to the new address: the old one no longer signs in to these books.
  const previous = b.previousEmail ? text(b.previousEmail, 'Previous email', 254).toLowerCase() : email
  const before = await one(c.db, 'SELECT * FROM pt_members WHERE email = ?', previous)
  const policy = await memberPolicy(c.db, b, before, role)
  const revision = uid(), after = { bank_accounts: policy.banks, time_people: policy.people, bill_limit_cents: policy.bill, payment_limit_cents: policy.payment, journal_limit_cents: policy.journal, email, name: row.name, role, can_post: row.post, can_lock: row.lock, can_reopen: row.reopen, active: row.active, revision }
  if (previous !== email) {
    requireThat(await one(c.db, 'SELECT 1 FROM pt_members WHERE email = ?', previous), 'That person is no longer in People; reload', 404)
    requireThat(!(await one(c.db, 'SELECT 1 FROM pt_members WHERE email = ?', email)), `${email} is already in People`, 409)
    await run(c.db, [authority(c.actor, 'owner'),
      q('UPDATE pt_members SET email = ?, name = ?, role = ?, can_post = ?, can_lock = ?, can_reopen = ?, active = ?, revision = ? WHERE email = ?', email, row.name, role, row.post, row.lock, row.reopen, row.active, revision, previous), changed(),
      q('UPDATE pt_members SET bank_accounts = ?, time_people = ?, bill_limit_cents = ?, payment_limit_cents = ?, journal_limit_cents = ? WHERE email = ?', policy.banks, policy.people, policy.bill, policy.payment, policy.journal, email),
      audit(who(c.actor), 'member.save', 'member', email, { previousEmail: previous, role, canPost: !!row.post, canLock: !!row.lock, canReopen: !!row.reopen, active: !!row.active, before, after })])
    return (await one(c.db, 'SELECT * FROM pt_members WHERE email = ?', email))!
  }
  const added = !(await one(c.db, 'SELECT 1 FROM pt_members WHERE email = ?', email))
  await run(c.db, [authority(c.actor, 'owner'),
    q('INSERT INTO pt_members (email, name, role, can_post, can_lock, can_reopen, active, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, can_post = excluded.can_post, can_lock = excluded.can_lock, can_reopen = excluded.can_reopen, active = excluded.active, revision = excluded.revision',
      email, row.name, role, row.post, row.lock, row.reopen, row.active, revision),
    q('UPDATE pt_members SET bank_accounts = ?, time_people = ?, bill_limit_cents = ?, payment_limit_cents = ?, journal_limit_cents = ? WHERE email = ?', policy.banks, policy.people, policy.bill, policy.payment, policy.journal, email),
      audit(who(c.actor), 'member.save', 'member', email, { role, canPost: !!row.post, canLock: !!row.lock, canReopen: !!row.reopen, active: !!row.active, before, after })])
  const member = (await one(c.db, 'SELECT * FROM pt_members WHERE email = ?', email))!
  // Someone new gets their sign-in invitation in the same step, so they can sign in (and, on this computer,
  // Sign in as or rer dev --as works for them) without a second action. Someone who already signs in needs none.
  if (!added || !row.active) return member
  return { ...member, ...await invite(c, email, row.name, false) }
} }

/** Records a sign-in invitation; hosted with a mail provider it is emailed. On this computer (or the demo) none is sent. */
async function invite(c: Context, email: string, name: string, conflictIsError: boolean) {
  try { await operatorAuth(runtimeBindings(c.env)).invite(c.request, { email, displayName: name, role: 'member', returnTo: '/app' }) }
  catch (error) {
    if ((error as { code?: string }).code !== 'invitation_conflict') throw error
    if (conflictIsError) throw new Fault(409, `${name} already signs in to this Pantry with ${email}; no new invitation is needed`)
    return {}
  }
  await run(c.db, [authority(c.actor, 'owner'), audit(who(c.actor), 'member.invite', 'member', email)])
  const e = runtimeBindings(c.env)
  return { invited: email, name, emailed: !(e.MAIL_PROVIDER === 'development' || e.MAIL_PROVIDER === 'none' || e.RER_DEMO === '1') }
}

const inviteMember: Command = { need: 'owner', async run(c, b) {
  const email = text(b.email, 'Email').toLowerCase()
  const member = await one(c.db, 'SELECT * FROM pt_members WHERE email = ? AND active = 1', email)
  requireThat(member, 'Add the person with a role before inviting them')
  return await invite(c, email, member.name, true)
} }

// The owner's own name and sign-in email. The email changes through sign-in, which asks for a fresh
// proof (on this computer the dev sign-in is enough; hosted, an email-link sign-in in the last ten minutes).
const STEP_UP = 'To change your sign-in email, sign out, sign in again with the emailed link, and change it within ten minutes.'
const saveOwner: Command = { need: 'owner', async run(c, b) {
  const before = await one(c.db, 'SELECT display_name, email FROM oa_operators WHERE id = ?', c.actor.id)
  const name = text(b.name, 'Name', 200), email = text(b.email, 'Email', 254).toLowerCase()
  requireThat(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 'Enter a valid email')
  requireThat(!(await one(c.db, 'SELECT 1 FROM pt_members WHERE email = ?', email)), `${email} is already someone in People`, 409)
  if (email !== c.actor.email) {
    const auth = operatorAuth(runtimeBindings(c.env)) as unknown as { changeEmail?: (r: Request, i: Data) => Promise<unknown> }
    requireThat(auth.changeEmail, 'This installation cannot change sign-in emails', 409)
    try { await auth.changeEmail!(c.request, { email }) }
    catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'step_up_required') throw new Fault(403, STEP_UP)
      if (code === 'email_in_use') throw new Fault(409, `${email} already signs in to this Pantry`)
      if (code === 'email_not_allowed') throw new Fault(400, `${email} is not allowed to sign in here`)
      throw error
    }
  }
  await run(c.db, [authority(c.actor, 'owner'), q('UPDATE oa_operators SET display_name = ? WHERE id = ?', name, c.actor.id), changed(),
    audit(who(c.actor), 'owner.save', 'owner', c.actor.id, { name, before, after: { display_name: name, email }, ...(email !== c.actor.email ? { previousEmail: c.actor.email, email } : {}) })])
  return { name, email }
} }

const createAgent: Command = { need: 'owner', async run(c, b) {
  const name = text(b.name, 'Agent name', 80)
  requireThat(/^[A-Za-z0-9 ._-]+$/.test(name), 'Agent name uses letters, numbers, spaces, dots, dashes')
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const token = 'pantry_agent_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const id = uid(), revision = uid()
  await run(c.db, [authority(c.actor, 'owner'),
    q('INSERT INTO pt_agents (id, name, token_hash, created_by, created_at, active, revision) VALUES (?, ?, ?, ?, ?, 1, ?)', id, name, await sha256(token), c.actor.email, now(), revision),
    audit(who(c.actor), 'agent.create', 'agent', id, { name, before: null, after: { id, name, active: 1, revision } })])
  // The token is shown once; only its hash is stored.
  return { id, name, token }
} }

const deactivateAgent: Command = { need: 'owner', async run(c, b) {
  const id = text(b.id, 'Agent'), revision = uid()
  const before = await one(c.db, 'SELECT id, name, active, revision FROM pt_agents WHERE id = ?', id)
  await run(c.db, [authority(c.actor, 'owner'), q('UPDATE pt_agents SET active = 0, revision = ? WHERE id = ? AND active = 1', revision, id), changed(), audit(who(c.actor), 'agent.deactivate', 'agent', id, { before, after: { ...before, active: 0, revision } })])
  return { id }
} }

export const settingsCommands: Record<string, Command> = {
  'entity.save': saveEntity,
  'member.save': saveMember,
  'member.invite': inviteMember,
  'owner.save': saveOwner,
  'agent.create': createAgent,
  'agent.deactivate': deactivateAgent,
}

export async function settingsView(c: Context): Promise<Data> {
  const owner = c.actor.kind === 'person' && c.actor.role === 'owner'
  let business: { name: string; legalName: string | null; origin: string; url: string } | null = null
  try {
    const carried = JSON.parse(c.env.RER_BUSINESS ?? 'null')
    const origin = carried && new URL(carried.origin)
    if (carried?.version === 1 && origin && origin.origin === carried.origin &&
      (origin.protocol === 'https:' || (origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname))) &&
      typeof carried.name === 'string' && carried.name.length >= 1 && carried.name.length <= 200 && !/[\u0000-\u001f\u007f-\u009f]/u.test(carried.name) &&
      typeof carried.business_url === 'string' && carried.business_url.startsWith(carried.origin + '/business/') &&
      (carried.legal_name === null || typeof carried.legal_name === 'string')) {
      business = { name: carried.name, legalName: carried.legal_name, origin: carried.origin, url: carried.business_url }
    }
  } catch { /* A malformed display prefill leaves local setup available. */ }
  return {
    business,
    issuingLimits: await limitsView(c.db, c.actor),
    rolePrivacy: owner ? await privacyView(c.db) : [],
    entity: await entity(c.db),
    timeZone: await savedZone(c.db),
    accountingPrefill: installed(c.env),
    members: owner ? await all(c.db, 'SELECT * FROM pt_members ORDER BY email') : [],
    agents: owner ? await all(c.db, 'SELECT id, name, created_by, created_at, active FROM pt_agents ORDER BY created_at') : [],
    monthCloseSchedules: owner ? await all(c.db, 'SELECT agent_id, period, enabled FROM pt_month_close_schedules ORDER BY period, agent_id') : [],
    choices: { entityTypes: ENTITY_TYPES, states: STATES, currencies: WORKSPACE_CURRENCIES },
    // The owner address this install was set up with, which rer deploy gives a hosted Pantry unless .env.pantry names one.
    setupOwner: owner ? String(runtimeBindings(c.env).OWNER_EMAIL ?? '').toLowerCase() : null,
  }
}
