// The request's saved deadline, the policy rule's wait, bounds even an approved
// read. Keep executions for reconciliation and leave the separate replay window
// and denials untouched.
export async function expireBusinessApprovals(db: D1Database) {
  const overdue = `json_extract(saved,'$.businessAuthority') IS NOT NULL
    AND json_extract(saved,'$.tombstone') IS NULL
    AND unixepoch(json_extract(saved,'$.expires_at'),'subsec') <= unixepoch('subsec')`
  await db.batch([
    db.prepare(`UPDATE agent_door_approvals SET state='expired',version=version+1
      WHERE state='pending' AND ${overdue}`),
    db.prepare(`UPDATE agent_door_approvals SET saved=json_remove(saved,'$.businessAuthority')
      WHERE state='executed' AND json_extract(saved,'$.key') IS NULL AND ${overdue}`),
  ])
}
