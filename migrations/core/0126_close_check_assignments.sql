CREATE TABLE pt_close_check_assignments (
  period TEXT NOT NULL,
  check_key TEXT NOT NULL,
  title TEXT NOT NULL,
  assignee TEXT NOT NULL,
  due_date TEXT NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (period, check_key)
);
