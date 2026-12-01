CREATE TABLE pt_first_check_settings (
 id INTEGER PRIMARY KEY CHECK (id = 1),
 threshold_cents INTEGER CHECK (threshold_cents >= 0),
 revision TEXT NOT NULL
);

CREATE TABLE pt_first_check_holds (
 id TEXT PRIMARY KEY,
 vendor_id TEXT NOT NULL REFERENCES pt_contacts(id) ON DELETE CASCADE,
 bank_account_id TEXT NOT NULL REFERENCES pt_bank_accounts(id),
 check_date TEXT NOT NULL,
 amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
 threshold_cents INTEGER NOT NULL CHECK (threshold_cents >= 0),
 payload TEXT CHECK (json_valid(payload)),
 phone_hash TEXT,
 requested_by TEXT NOT NULL,
 requested_at TEXT NOT NULL,
 callback_by TEXT,
 callback_at TEXT,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'released', 'cancelled')),
 check_id TEXT UNIQUE REFERENCES pt_checks(id),
 CHECK ((status = 'pending') = (payload IS NOT NULL)),
 CHECK ((status = 'released') = (check_id IS NOT NULL)),
 CHECK ((callback_by IS NULL) = (callback_at IS NULL))
);
CREATE UNIQUE INDEX pt_first_check_pending ON pt_first_check_holds(vendor_id) WHERE status = 'pending';
CREATE INDEX pt_active_vendor_payments ON pt_payments(contact_id) WHERE direction = 'paid' AND reversal_id IS NULL;
