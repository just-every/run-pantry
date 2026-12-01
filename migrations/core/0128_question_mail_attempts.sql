CREATE TABLE pt_question_mail_attempts (
 id TEXT PRIMARY KEY,
 question_id TEXT NOT NULL REFERENCES pt_questions(id),
 attempted_at TEXT NOT NULL
);
CREATE INDEX pt_question_mail_attempts_day ON pt_question_mail_attempts(attempted_at);
CREATE INDEX pt_question_mail_attempts_recipient ON pt_question_mail_attempts(question_id, attempted_at);

INSERT INTO pt_question_mail_attempts (id, question_id, attempted_at)
SELECT id, id, COALESCE(receipt_card_attempted_at, emailed_at) FROM pt_questions
WHERE COALESCE(receipt_card_attempted_at, emailed_at) IS NOT NULL;
