-- Questions come from the company's public listing, or are typed in by the owner.
ALTER TABLE approval_queue ADD COLUMN required INTEGER NOT NULL DEFAULT 1 CHECK (required IN (0, 1));
ALTER TABLE approval_queue ADD COLUMN choices_json TEXT CHECK (choices_json IS NULL OR json_valid(choices_json));
ALTER TABLE approval_queue ADD COLUMN multiple INTEGER NOT NULL DEFAULT 0 CHECK (multiple IN (0, 1));
ALTER TABLE approval_queue ADD COLUMN from_listing INTEGER NOT NULL DEFAULT 0 CHECK (from_listing IN (0, 1));

CREATE UNIQUE INDEX one_submit_approval ON approval_queue (application_id) WHERE kind = 'submit';

-- The first version checked only 'submitted', so 'interview' or 'offer' could have skipped the approval.
DROP TRIGGER require_approval;
CREATE TRIGGER require_approval BEFORE UPDATE OF status ON applications
WHEN NEW.status IN ('approved', 'submitted', 'assessment', 'interview', 'offer') AND (
    NOT EXISTS (SELECT 1 FROM approval_queue WHERE application_id = NEW.id AND kind = 'submit' AND status = 'approved')
    OR EXISTS (SELECT 1 FROM approval_queue WHERE application_id = NEW.id AND status <> 'approved'))
BEGIN SELECT RAISE(ABORT, 'approval required'); END;

-- The final yes comes after every answer.
CREATE TRIGGER answers_before_submit BEFORE UPDATE OF status ON approval_queue
WHEN NEW.kind = 'submit' AND NEW.status = 'approved'
    AND EXISTS (SELECT 1 FROM approval_queue WHERE application_id = NEW.application_id AND kind <> 'submit' AND status <> 'approved')
BEGIN SELECT RAISE(ABORT, 'approval required'); END;

-- A new question or a changed answer cancels an earlier yes.
CREATE TRIGGER new_question_cancels_approval AFTER INSERT ON approval_queue WHEN NEW.kind <> 'submit'
BEGIN
    UPDATE applications SET status = 'awaiting_approval' WHERE id = NEW.application_id AND status = 'approved';
    UPDATE approval_queue SET status = 'pending', decided_at = NULL
    WHERE application_id = NEW.application_id AND kind = 'submit' AND status = 'approved';
END;

CREATE TRIGGER new_answer_cancels_approval AFTER UPDATE OF answer, status ON approval_queue
WHEN NEW.kind <> 'submit' AND (NEW.answer IS NOT OLD.answer OR NEW.status <> OLD.status)
BEGIN
    UPDATE applications SET status = 'awaiting_approval' WHERE id = NEW.application_id AND status = 'approved';
    UPDATE approval_queue SET status = 'pending', decided_at = NULL
    WHERE application_id = NEW.application_id AND kind = 'submit' AND status = 'approved';
END;
