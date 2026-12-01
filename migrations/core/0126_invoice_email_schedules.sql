CREATE TABLE pt_invoice_email_schedules (
 id TEXT PRIMARY KEY,
 invoice_id TEXT NOT NULL REFERENCES pt_invoices(id),
 recipients TEXT NOT NULL CHECK (json_valid(recipients) AND json_type(recipients) = 'array'),
 local_time TEXT NOT NULL,
 time_zone TEXT NOT NULL,
 send_at TEXT NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('scheduled', 'sending', 'cancelled', 'accepted', 'partial', 'rejected', 'rate_limited', 'uncertain', 'suppressed', 'failed')),
 scheduled_by TEXT NOT NULL,
 created_at TEXT NOT NULL,
 claimed_at TEXT,
 finished_at TEXT,
 detail TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX pt_invoice_email_schedule_active ON pt_invoice_email_schedules(invoice_id) WHERE status IN ('scheduled', 'sending');
CREATE INDEX pt_invoice_email_schedule_due ON pt_invoice_email_schedules(send_at, id) WHERE status = 'scheduled';
CREATE INDEX pt_invoice_email_schedule_history ON pt_invoice_email_schedules(invoice_id, created_at DESC, id);

ALTER TABLE pt_deliveries ADD COLUMN schedule_id TEXT REFERENCES pt_invoice_email_schedules(id);
CREATE INDEX pt_deliveries_scheduled_sending ON pt_deliveries(schedule_id) WHERE status = 'sending' AND schedule_id IS NOT NULL;
