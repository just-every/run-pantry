-- One company per Pantry installation. Keep the aggregate provider evidence
-- with its books, independently of the payroll provider connection.
CREATE TABLE pt_payroll_evidence (
  period TEXT PRIMARY KEY,
  totals TEXT NOT NULL CHECK (json_valid(totals)),
  file_name TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  uploaded_by TEXT NOT NULL,
  uploaded_at TEXT NOT NULL,
  revision TEXT NOT NULL
);
