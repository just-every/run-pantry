-- Installation-local authority for outbound reminders. Restore clears it.
ALTER TABLE pt_books_agent ADD COLUMN follow_up_mail_owner_id TEXT;
