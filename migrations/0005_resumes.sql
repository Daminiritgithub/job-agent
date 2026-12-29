-- A hash of the resume's content. The files are made again only when it changes.
ALTER TABLE resume_versions ADD COLUMN content_version TEXT NOT NULL DEFAULT '';
