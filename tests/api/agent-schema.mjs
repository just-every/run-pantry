import assert from 'node:assert/strict'

// Pantry's native erasure inventory scans pt_* tables. Account separately
// for every installed door column, including the private approval JSON.
const inventory = {
  state: 'id envelope local_document local_revision local_paused decision_lock decision_until',
  agents: 'id name specialist sponsor sponsor_name revoked window requests tombstone',
  audit: 'sequence id at agent classes row evidence',
  calls: 'agent key digest decision_id created_at state outcome expires_at',
  approvals: 'id state saved approvals result version',
  reviews: 'id state saved marked_by marked_at version',
  events: 'sequence id uri event',
  usage: 'decision_id at seed specialist agent classes',
  replay_aliases: 'agent alias call_id tombstone',
  relay: 'sequence decision_id business',
  retired_refs: 'digest marker',
  installer_grants: 'id token_hash request_jti kid agent agent_name job scopes sponsor issued_at expires_at revoked_at revoked_by revoked_person',
  standing_approvals: 'id business installation owner native_owner surface rule classes granted_at granted_by_approval revoked_at revoked_by',
  access_revocations: 'issuer origin business installation_id token_id token_exp',
}

export async function checkDoorSchema(db) {
  const tables = (await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'agent_door_*' ORDER BY name").all()).results
  assert.deepEqual(tables.map(t => t.name), Object.keys(inventory).map(name => 'agent_door_' + name).sort())
  const columns = await db.batch(Object.keys(inventory).map(name => db.prepare('PRAGMA table_info(agent_door_' + name + ')')))
  for (const [index, name] of Object.keys(inventory).entries()) {
    const { results } = columns[index]
    assert.deepEqual(results.map(c => c.name), inventory[name].split(' '), name)
    if (name === 'reviews') {
      const { type, notnull, dflt_value } = results.at(-1)
      assert.deepEqual([type, notnull, dflt_value], ['INTEGER', 1, '0'])
    }
  }
  const triggers = await db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'agent_door_approval_*' ORDER BY name").all()
  assert.deepEqual(triggers.results.map(t => t.name), ['forget', 'policy', 'retired', 'stop', 'withdrawn'].map(name => 'agent_door_approval_' + name))
}
