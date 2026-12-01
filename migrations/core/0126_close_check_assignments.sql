CREATE TABLE pt_close_check_assignments (
  period TEXT NOT NULL,
  check_key TEXT NOT NULL,
  title TEXT NOT NULL,
  assignee TEXT,
  due_date TEXT,
  revision TEXT NOT NULL,
  PRIMARY KEY (period, check_key)
);
