-- Damini Job Agent: initial schema for Cloudflare D1 (SQLite).
-- Times are ISO 8601 UTC text. Columns ending in _json hold JSON.

PRAGMA foreign_keys = ON;

-- One row. facts_json is the only source resumes may use.
CREATE TABLE candidate_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    full_name TEXT NOT NULL,
    contact_json TEXT NOT NULL CHECK (json_valid(contact_json)),
    facts_json TEXT NOT NULL CHECK (json_valid(facts_json)),
    source_file TEXT NOT NULL,
    source_sha256 TEXT NOT NULL,
    confirmed_at TEXT,               -- nothing is generated until this is set
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row. Also holds the emergency pause switch.
CREATE TABLE career_preferences (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    tracks_json TEXT NOT NULL CHECK (json_valid(tracks_json)),
    locations_json TEXT NOT NULL CHECK (json_valid(locations_json)),
    exclusions_json TEXT NOT NULL CHECK (json_valid(exclusions_json)),
    weights_json TEXT NOT NULL CHECK (json_valid(weights_json)),
    ctc_min_lpa REAL, ctc_max_lpa REAL,
    notice_days INTEGER NOT NULL,
    allow_internships INTEGER NOT NULL DEFAULT 0 CHECK (allow_internships IN (0, 1)),
    shortlist_score INTEGER NOT NULL DEFAULT 70,
    priority_score INTEGER NOT NULL DEFAULT 80,
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE job_sources (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('greenhouse', 'lever', 'ashby', 'adzuna', 'email_alert', 'manual')),
    name TEXT NOT NULL,              -- "Paytm", or "LinkedIn" for its alert emails
    config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    last_success_at TEXT,
    last_error TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    UNIQUE (kind, name)
);

CREATE TABLE discovered_jobs (
    id TEXT PRIMARY KEY,
    source_id INTEGER NOT NULL REFERENCES job_sources (id),
    external_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,       -- hash of company + title + city, to spot the same job elsewhere
    duplicate_of TEXT REFERENCES discovered_jobs (id),
    company TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,                -- NULL until the full JD is known
    location TEXT,
    remote INTEGER CHECK (remote IN (0, 1)),
    experience_min REAL, experience_max REAL,
    salary_min_lpa REAL, salary_max_lpa REAL,
    employment_type TEXT,
    apply_url TEXT NOT NULL,
    risk_flags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(risk_flags_json)),
    posted_at TEXT,
    discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at TEXT,
    UNIQUE (source_id, external_id)
);
-- Only one original per fingerprint; repeats must point to it through duplicate_of.
CREATE UNIQUE INDEX idx_jobs_original ON discovered_jobs (fingerprint) WHERE duplicate_of IS NULL;
CREATE INDEX idx_jobs_discovered ON discovered_jobs (discovered_at DESC);

CREATE TABLE job_matches (
    job_id TEXT PRIMARY KEY REFERENCES discovered_jobs (id) ON DELETE CASCADE,
    track TEXT,
    score INTEGER CHECK (score BETWEEN 0 AND 100),
    decision TEXT NOT NULL CHECK (decision IN ('reject', 'shortlist', 'priority', 'needs_jd')),
    breakdown_json TEXT NOT NULL CHECK (json_valid(breakdown_json)),
    reasons_json TEXT NOT NULL CHECK (json_valid(reasons_json)),
    engine_version TEXT NOT NULL,
    matched_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (score IS NOT NULL OR decision IN ('needs_jd', 'reject'))
);
CREATE INDEX idx_matches_decision ON job_matches (decision, score DESC);

CREATE TABLE resume_versions (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES discovered_jobs (id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    template TEXT NOT NULL CHECK (template IN ('ai_ml', 'genai', 'data_engineering', 'analytics', 'software')),
    writer TEXT NOT NULL CHECK (writer IN ('template', 'claude')),
    facts_used_json TEXT NOT NULL CHECK (json_valid(facts_used_json)),
    missing_skills_json TEXT NOT NULL CHECK (json_valid(missing_skills_json)),
    fact_check_passed INTEGER NOT NULL CHECK (fact_check_passed = 1),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (job_id, version)
);

-- Kept apart so listing resumes never reads the files. Base64, because D1 rows are limited to 2 MB.
CREATE TABLE resume_files (
    resume_id TEXT NOT NULL REFERENCES resume_versions (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('pdf', 'docx', 'cover_letter')),
    content_base64 TEXT NOT NULL CHECK (length(content_base64) < 1500000),
    sha256 TEXT NOT NULL,
    PRIMARY KEY (resume_id, kind)
);

CREATE TABLE applications (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL UNIQUE REFERENCES discovered_jobs (id),   -- never apply twice
    resume_id TEXT REFERENCES resume_versions (id),
    status TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN (
        'prepared', 'awaiting_approval', 'approved', 'submitted', 'assessment',
        'interview', 'offer', 'rejected', 'withdrawn')),
    method TEXT CHECK (method IN ('manual', 'email', 'api')),
    answers_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(answers_json)),
    submission_ref TEXT,
    applied_at TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (status NOT IN ('submitted', 'assessment', 'interview', 'offer') OR (applied_at IS NOT NULL AND method IS NOT NULL))
);
CREATE INDEX idx_applications_status ON applications (status, updated_at DESC);

CREATE TABLE approval_queue (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('submit', 'salary', 'legal', 'demographic', 'relocation', 'unknown_question')),
    question TEXT NOT NULL,
    suggested_answer TEXT,
    answer TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT,
    CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX idx_approvals_pending ON approval_queue (created_at) WHERE status = 'pending';

-- Database-level guard: an application cannot be submitted while anything is unapproved.
CREATE TRIGGER require_approval BEFORE UPDATE OF status ON applications
WHEN NEW.status = 'submitted' AND OLD.status <> 'submitted' AND (
    NOT EXISTS (SELECT 1 FROM approval_queue WHERE application_id = NEW.id AND kind = 'submit' AND status = 'approved')
    OR EXISTS (SELECT 1 FROM approval_queue WHERE application_id = NEW.id AND status <> 'approved'))
BEGIN SELECT RAISE(ABORT, 'approval required'); END;

CREATE TRIGGER no_direct_submit BEFORE INSERT ON applications
WHEN NEW.status NOT IN ('prepared', 'awaiting_approval')
BEGIN SELECT RAISE(ABORT, 'approval required'); END;

CREATE TRIGGER no_duplicate_application BEFORE INSERT ON applications
WHEN (SELECT duplicate_of FROM discovered_jobs WHERE id = NEW.job_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'duplicate listing: apply to the original job'); END;

CREATE TABLE recruiter_messages (
    gmail_id TEXT PRIMARY KEY,
    application_id TEXT REFERENCES applications (id) ON DELETE SET NULL,
    sender TEXT NOT NULL,
    subject TEXT NOT NULL,
    snippet TEXT,                    -- the full email stays in Gmail
    category TEXT NOT NULL CHECK (category IN (
        'interview', 'recruiter_call', 'confirmation', 'rejection', 'assessment', 'other')),
    suggested_reply TEXT,            -- never sent automatically
    received_at TEXT NOT NULL,
    handled INTEGER NOT NULL DEFAULT 0 CHECK (handled IN (0, 1))
);
CREATE INDEX idx_messages_received ON recruiter_messages (received_at DESC);

-- run_key, such as "discover:2027-01-05T08", makes a repeated trigger harmless.
CREATE TABLE scheduled_tasks (
    run_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('discover', 'match', 'resume', 'gmail', 'report', 'cleanup')),
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts <= 3),
    lease_until TEXT,                -- a crashed run can be picked up after this time
    result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
);
CREATE INDEX idx_tasks_open ON scheduled_tasks (kind, created_at) WHERE status IN ('queued', 'running', 'failed');

CREATE TABLE audit_logs (
    id INTEGER PRIMARY KEY,
    actor TEXT NOT NULL CHECK (actor IN ('damini', 'worker', 'github_actions')),
    action TEXT NOT NULL,
    entity_id TEXT,
    detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_created ON audit_logs (created_at DESC);
CREATE TRIGGER audit_no_edit BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'audit log cannot be edited'); END;

CREATE TABLE sessions (
    token_sha256 TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Encrypted with AES-GCM. The key is a Worker secret and is never stored here.
CREATE TABLE oauth_tokens (
    provider TEXT PRIMARY KEY CHECK (provider = 'gmail'),
    refresh_token_encrypted TEXT NOT NULL,
    scopes TEXT NOT NULL,
    connected_at TEXT NOT NULL DEFAULT (datetime('now'))
);
