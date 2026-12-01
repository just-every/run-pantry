-- Pending Link completion permission is local to the current installation and session.
CREATE TABLE pt_plaid_link_confirmations (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL,
 session_id TEXT NOT NULL,
 relink_item_id TEXT NOT NULL,
 disclosure_version TEXT NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX pt_plaid_link_confirmations_expiry ON pt_plaid_link_confirmations(expires_at);
