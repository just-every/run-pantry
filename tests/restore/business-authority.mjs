import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPortability } from '@runeditrun/rer/modules/portability'
import { exportArchive, fileRecords, importArchive } from '@runeditrun/rer/modules/portability/files'
import { migrationReplay } from '@runeditrun/rer/modules/portability/migration-history'
import { appliedMigrations } from '@runeditrun/rer/portability-migrations'
import { unstable_splitSqlQuery } from 'wrangler'
import { autonomousPolicy } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { operatorAuthPeople } from '../../src/modules/agent-door/operator-people.ts'
import policy from '../../scripts/installer/portability.mjs'
import { businessInstallation } from '../api/business-installation.mjs'
import { recordHostedMigrations } from '../api/hosted-restore-journey.mjs'

const callSetup = installation => installation.mcp('tools/call', { name: 'pantry.setup.status', arguments: {} })
const nativeOwner = db => db.prepare("SELECT id FROM oa_operators WHERE role='owner'").first('id')

async function beforeClaim(db, getBucket, archive) {
  assert.equal(await nativeOwner(db), null)
  await recordHostedMigrations(db)
  const plan = await appliedMigrations(process.cwd(), db, 'DB', {}, unstable_splitSqlQuery)
  const service = await createPortability({ db, policy, migrations: async () => migrationReplay(plan, policy),
    buckets: { PANTRY_DOCUMENTS: await getBucket() } })
  await importArchive(service, archive, [])
  assert.equal(await nativeOwner(db), null)
}

export async function businessAuthorityRestore(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pantry-business-restore-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = await businessInstallation(t)
  await source.h.command('entity.save', { legalName: 'Juniper Lane Design', entityType: 'other', state: '', currency: 'CAD',
    fiscalYearStart: 1, taxMethod: 'cash', booksStart: '2026-01-01' })
  await source.pair()
  await source.adopt({ ...autonomousPolicy(), rules: [{ id: 'owner', class: '*', do: 'approval', approver: ['role:owner'], wait: 'P1D' }] })
  const held = (await callSetup(source)).value.result._meta['com.runeditrun/error']
  assert.equal(held.code, 'approval_required')
  const path = '/agents/api/approvals/' + held.approval.id
  const { approval } = (await source.h.send(path, undefined, { cookie: source.h.owner })).value
  assert.equal(approval.state, 'pending')
  const db = source.h.db, sourceOwner = await nativeOwner(db)
  await db.prepare("INSERT INTO bs_team(email,operator_id,invite,state,business_id,business_role) VALUES(?,?,1,'active',?,'admin')")
    .bind('team@example.test', sourceOwner, 'source-member').run()
  const buckets = { PANTRY_DOCUMENTS: await source.h.bucket('PANTRY_DOCUMENTS') }
  const current = join(dir, 'current.rer'), legacy = join(dir, 'previous.rer')
  await exportArchive(await createPortability({ db, policy, buckets }), current, [])
  const rows = new Map()
  for await (const record of fileRecords(current)) {
    if (record.kind === 'part') for (const item of record.items) if (item.kind === 'row') rows.set(item.table, item.row)
  }
  assert.equal(rows.get('bs_settings').owner_id, null)
  assert.ok(rows.get('bs_settings').document === null)
  assert.equal(rows.get('bs_team').operator_id, null)
  assert.ok(rows.get('agent_door_state').envelope === null)
  assert.equal(rows.get('agent_door_agents').revoked, 1)
  assert.equal(rows.get('agent_door_approvals').state, 'expired')
  assert.ok(!Object.hasOwn(JSON.parse(rows.get('agent_door_approvals').saved), 'businessAuthority'))

  // v0.3.4 copied Business and agent-door rows verbatim. Exercise the importer
  // independently of the corrected exporter, using an ordinary checksummed file.
  const previousPolicy = { ...policy, exportRow: (table, row) => {
    if (table === 'agent_door_approvals') {
      // The original shape predates bearer bindings. Preserve its live state
      // so the importer still has to close the claim independently.
      const saved = JSON.parse(row.saved)
      delete saved.businessAuthority
      return { ...row, saved: JSON.stringify(saved) }
    }
    return table.startsWith('bs_') || table.startsWith('agent_door_') ? row : policy.exportRow(table, row)
  } }
  await exportArchive(await createPortability({ db, policy: previousPolicy, buckets }), legacy, [])
  const destination = await businessInstallation(t, {
    ownerEmail: 'destination@example.test', ownerId: 'destination-owner', business: 'destination-business', agentId: 'destination-agent',
    beforeOwnerClaim: (db, getBucket) => beforeClaim(db, getBucket, legacy),
  })
  const target = destination.h, owner = await nativeOwner(target.db)
  assert.ok(owner && owner !== sourceOwner)
  const people = operatorAuthPeople({ db: target.db })
  assert.equal(await people.sponsor({ sub: source.company.person.sub }), null)
  assert.equal(await people.sponsor({ sub: 'source-member' }), null)
  assert.equal(await people.businessMember(await people.person(owner)), null)
  const state = await target.send('/agents/api/state', undefined, { cookie: target.owner })
  assert.equal(state.value.policy.business, null)
  assert.equal(state.value.policy.complete, false)
  assert.equal(await target.db.prepare('SELECT revoked FROM agent_door_agents WHERE id=?').bind(source.company.agentId).first('revoked'), 1)
  assert.equal((await target.db.prepare('SELECT id FROM agent_door_audit WHERE id=?').bind(approval.decision_id).first()).id, approval.decision_id)

  await destination.pair()
  assert.equal((await people.sponsor({ sub: destination.company.person.sub })).id, owner)
  assert.equal((await callSetup(destination)).status, 401, 'settings alone cannot authorize an agent')
  await destination.adopt()
  const allowed = await callSetup(destination)
  assert.equal(allowed.status, 200)
  assert.equal(allowed.value.result.isError, false)
  assert.equal(allowed.value.result.structuredContent.currency, 'CAD')
  const refused = await target.send(path + '/approve', { revision: approval.revision, summary_sha256: approval.summary_sha256 }, { cookie: target.owner })
  assert.equal(refused.status, 409)
  assert.equal(refused.value.code, 'approval_expired')
}

if (import.meta.main) test('Authorize Business agents afresh after restore', businessAuthorityRestore)
