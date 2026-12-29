-- No resume can be saved until the owner has confirmed the profile.
CREATE TRIGGER require_confirmed_profile BEFORE INSERT ON resume_versions
WHEN NOT EXISTS (SELECT 1 FROM candidate_profile WHERE confirmed_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'profile not confirmed'); END;
