ALTER TABLE oauth_tokens ADD COLUMN last_read_at TEXT;
ALTER TABLE oauth_tokens ADD COLUMN last_error TEXT;

-- Emails found by the app's own fixed searches. The Python job can open only the emails waiting here.
CREATE TABLE gmail_queue (
    gmail_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('alert', 'reply')),
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'done', 'unreadable')),
    attempts INTEGER NOT NULL DEFAULT 0,
    sender TEXT,                     -- kept only for alerts that could not be read
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT INTO job_sources (kind, name) VALUES
    ('email_alert', 'LinkedIn'), ('email_alert', 'Naukri'), ('email_alert', 'Indeed'), ('email_alert', 'Foundit'),
    ('email_alert', 'Instahyre'), ('email_alert', 'Wellfound'), ('email_alert', 'Cutshort'), ('email_alert', 'Hirist'),
    ('email_alert', 'iimjobs');
