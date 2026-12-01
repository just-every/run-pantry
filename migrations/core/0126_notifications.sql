CREATE TABLE pt_notification_preferences (
  operator_id TEXT PRIMARY KEY REFERENCES oa_operators(id),
  bill_approval INTEGER NOT NULL CHECK (bill_approval IN (0,1)),
  payment_received INTEGER NOT NULL CHECK (payment_received IN (0,1))
);

CREATE TABLE pt_notifications (
  id TEXT PRIMARY KEY,
  operator_id TEXT NOT NULL REFERENCES oa_operators(id),
  kind TEXT NOT NULL CHECK (kind IN ('bill-approval','payment-received')),
  record_id TEXT NOT NULL,
  record_revision TEXT NOT NULL DEFAULT '',
  capture_id TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT,
  UNIQUE (operator_id, kind, record_id, record_revision)
);

CREATE INDEX pt_notifications_inbox ON pt_notifications (operator_id, created_at DESC, id DESC);
