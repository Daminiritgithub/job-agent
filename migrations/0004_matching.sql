-- Jobs the owner pastes in.
INSERT INTO job_sources (kind, name) VALUES ('manual', 'Added by you');

-- The owner's own opinion of a job, used to check the scores.
CREATE TABLE job_feedback (
    job_id TEXT PRIMARY KEY REFERENCES discovered_jobs (id) ON DELETE CASCADE,
    good_fit INTEGER NOT NULL CHECK (good_fit IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A changed listing needs a new score.
CREATE TRIGGER rescore_changed_job
AFTER UPDATE OF title, description, location, remote, employment_type, salary_max_lpa ON discovered_jobs
BEGIN DELETE FROM job_matches WHERE job_id = NEW.id; END;
