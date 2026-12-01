ALTER TABLE pt_books_agent ADD COLUMN follow_up_on INTEGER NOT NULL DEFAULT 0 CHECK (follow_up_on IN (0, 1));
ALTER TABLE pt_books_agent ADD COLUMN follow_up_days INTEGER NOT NULL DEFAULT 3 CHECK (follow_up_days BETWEEN 1 AND 89);
ALTER TABLE pt_books_agent ADD COLUMN escalate_days INTEGER NOT NULL DEFAULT 7 CHECK (escalate_days BETWEEN 2 AND 90);

ALTER TABLE pt_questions ADD COLUMN assigned_at TEXT;
ALTER TABLE pt_questions ADD COLUMN followed_up_at TEXT;
ALTER TABLE pt_questions ADD COLUMN escalated_at TEXT;
