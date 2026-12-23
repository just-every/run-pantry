-- A statement is a bank file and the last day it covers. The same file given for
-- a later day shows that nothing more moved until then, so it is a statement of
-- its own. Before this a quiet end of a month could have none.
PRAGMA defer_foreign_keys = on;

-- Bank lines and reconciliations point at the statements. D1 always enforces
-- that at the commit, so the rows go back into a table of the same name.
CREATE TABLE pt_statements_keep AS SELECT * FROM pt_statements;
DROP TABLE pt_statements;
CREATE TABLE pt_statements (
 id TEXT PRIMARY KEY,
 bank_account_id TEXT NOT NULL REFERENCES pt_bank_accounts(id),
 format TEXT NOT NULL CHECK (format IN ('csv', 'ofx')),
 source_name TEXT NOT NULL,
 source_sha256 TEXT NOT NULL,
 start_date TEXT NOT NULL,
 end_date TEXT NOT NULL,
 opening_cents INTEGER NOT NULL,
 closing_cents INTEGER NOT NULL,
 line_count INTEGER NOT NULL,
 duplicate_count INTEGER NOT NULL,
 document_id TEXT NOT NULL REFERENCES pt_documents(id),
 imported_by TEXT NOT NULL,
 imported_at TEXT NOT NULL,
 source_kind TEXT NOT NULL DEFAULT 'file',
 provider_statement_id TEXT,
 UNIQUE (bank_account_id, source_sha256, end_date)
);
INSERT INTO pt_statements (id, bank_account_id, format, source_name, source_sha256, start_date, end_date, opening_cents, closing_cents, line_count, duplicate_count, document_id, imported_by, imported_at, source_kind, provider_statement_id)
 SELECT id, bank_account_id, format, source_name, source_sha256, start_date, end_date, opening_cents, closing_cents, line_count, duplicate_count, document_id, imported_by, imported_at, source_kind, provider_statement_id FROM pt_statements_keep;
DROP TABLE pt_statements_keep;

-- The announcement of a new statement goes with the old table. It returns after
-- the rows, so no statement already announced is announced again.
CREATE TRIGGER pt_webhook_statements_created AFTER INSERT ON pt_statements
WHEN (1) AND EXISTS (SELECT 1 FROM pt_webhook_subscriptions s,json_each(s.events) j WHERE s.enabled=1 AND s.deleted_at IS NULL AND j.value='created') BEGIN
 INSERT INTO pt_webhook_events VALUES (lower(hex(randomblob(16))),'created',strftime('%Y-%m-%dT%H:%M:%fZ','now'),'statement',NEW.id,CAST(NEW.id AS TEXT),'recorded');
 INSERT INTO pt_webhook_deliveries (id,event_id,subscription_id,host,state,next_at)
 SELECT e.id||':'||s.id,e.id,s.id,s.host,'pending',e.at FROM pt_webhook_events e JOIN pt_webhook_subscriptions s
 WHERE e.rowid=last_insert_rowid() AND s.enabled=1 AND s.deleted_at IS NULL AND EXISTS (SELECT 1 FROM json_each(s.events) WHERE value='created');
END;
