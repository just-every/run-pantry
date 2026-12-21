// Keep the v0.3.4 table layout so its archives can be normalized in staging.
// Historical decisions, audit rows and erasure tombstones remain in the books.
const resets = {
  bs_settings: { owner_id: null, document: null, rev: 0, token: '', applied_at: null, stopped: 0 },
  bs_team: { operator_id: null, business_id: null, business_role: null, state: 'inactive', invite: 0 },
  agent_door_state: { envelope: null, local_document: null, local_revision: 0, decision_lock: null, decision_until: null },
  agent_door_agents: { revoked: 1 },
}

export const businessImportSafety = {
  ...Object.fromEntries(Object.entries(resets).map(([table, fields]) => [
    table, Object.fromEntries(Object.entries(fields).map(([column, value]) => [column, [value]])),
  ])),
  agent_door_approvals: { state: ['expired'] },
}

export function resetBusinessAuthority(table, row, exporting) {
  if (Object.hasOwn(resets, table)) return { ...row, ...resets[table] }
  if (table === 'agent_door_approvals') {
    // Only the originating installation can honour a saved bearer. Keep
    // decisions, withdrawals, terminal receipts and tombstones intact.
    const saved = JSON.parse(row.saved)
    const state = ['pending', 'executing'].includes(row.state) ? 'expired' : row.state
    if (!Object.hasOwn(saved, 'businessAuthority')) return { ...row, state }
    // Import safety permits fixed state resets only. A portable archive
    // cannot legitimately contain a binding, even for a completed read.
    if (!exporting) throw new Error('private_agent_authority')
    delete saved.businessAuthority
    return { ...row, state, saved: JSON.stringify(saved) }
  }
  return row
}
