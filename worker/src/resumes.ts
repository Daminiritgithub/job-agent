import { Hono } from "hono";
import type { Env } from "./types";

/** Used by jobs/resume. The signature is checked in agent.ts. */
export const resumeAgent = new Hono<{ Bindings: Env }>();
/** Used by the dashboard, after sign-in. */
export const resumes = new Hono<{ Bindings: Env }>();

const TEMPLATES = ["ai_ml", "genai", "data_engineering", "analytics", "software"];
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const FILES: Record<string, { type: string; start: string; name: string; ending: string }> = {
  pdf: { type: "application/pdf", start: "JVBERi", name: "Resume", ending: "pdf" },
  docx: { type: WORD, start: "UEsDB", name: "Resume", ending: "docx" },
  cover_letter: { type: WORD, start: "UEsDB", name: "Cover_Letter", ending: "docx" },
};

interface NewResume {
  jobId: string;
  template: string;
  contentVersion: string;
  factsUsed: string[];
  missingSkills: string[];
  files: { kind: string; content: string; sha256: string }[];
}

resumeAgent.post("/resumes/profile", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT full_name, contact_json, facts_json FROM candidate_profile WHERE id = 1 AND confirmed_at IS NOT NULL",
  ).first<{ full_name: string; contact_json: string; facts_json: string }>();
  if (!row) return c.json({ error: "The profile is not confirmed." }, 409);
  return c.json({ fullName: row.full_name, contact: JSON.parse(row.contact_json), facts: JSON.parse(row.facts_json) });
});

/** Open jobs that deserve a resume: good scores the owner hasn't turned down, and jobs the owner called a good fit. A job already applied to keeps the resume that was sent. */
resumeAgent.post("/resumes/jobs", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT j.id, j.company, j.title, j.location, j.description, m.track,
            (SELECT content_version FROM resume_versions WHERE job_id = j.id ORDER BY version DESC LIMIT 1) AS contentVersion
     FROM discovered_jobs j JOIN job_matches m ON m.job_id = j.id LEFT JOIN job_feedback f ON f.job_id = j.id
     WHERE j.duplicate_of IS NULL AND j.closed_at IS NULL AND j.description IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM applications WHERE job_id = j.id)
       AND (f.good_fit = 1 OR (f.good_fit IS NULL AND m.decision IN ('priority', 'shortlist')))
     ORDER BY (contentVersion IS NOT NULL), m.score DESC, j.id LIMIT 50`,
  ).all();
  return c.json({ jobs: results });
});

resumeAgent.post("/resumes", async (c) => {
  const resume = await c.req.json<NewResume>();
  if (!isResume(resume)) return c.json({ error: "Invalid resume." }, 400);
  const id = crypto.randomUUID();
  // Saved together, so a resume never exists without its files. The database refuses it if the profile isn't confirmed.
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO resume_versions (id, job_id, version, template, writer, facts_used_json, missing_skills_json, fact_check_passed, content_version)
       SELECT ?1, ?2, COALESCE(MAX(version), 0) + 1, ?3, 'template', ?4, ?5, 1, ?6 FROM resume_versions WHERE job_id = ?2`,
    ).bind(id, resume.jobId, resume.template, JSON.stringify(resume.factsUsed), JSON.stringify(resume.missingSkills), resume.contentVersion),
    ...resume.files.map((file) => c.env.DB.prepare(
      "INSERT INTO resume_files (resume_id, kind, content_base64, sha256) VALUES (?, ?, ?, ?)",
    ).bind(id, file.kind, file.content, file.sha256)),
  ]);
  return c.json({ id }, 201);
});

/** The newest version for each job, with the number of versions. */
resumes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.version, r.template, r.missing_skills_json AS missing, r.created_at AS createdAt,
            j.id AS jobId, (SELECT status FROM applications WHERE job_id = j.id) AS applicationStatus,
            j.company, j.title, j.apply_url AS url, j.closed_at IS NOT NULL AS closed, m.score
     FROM resume_versions r JOIN discovered_jobs j ON j.id = r.job_id LEFT JOIN job_matches m ON m.job_id = j.id
     WHERE r.version = (SELECT MAX(version) FROM resume_versions WHERE job_id = r.job_id)
     ORDER BY closed, m.score DESC, r.created_at DESC`,
  ).all<any>();
  return c.json(results.map((resume) => ({ ...resume, closed: resume.closed === 1, missing: JSON.parse(resume.missing) })));
});

resumes.get("/:id/:kind", async (c) => {
  const kind = FILES[c.req.param("kind")];
  if (!kind) return c.json({ error: "Not found." }, 404);
  const file = await c.env.DB.prepare(
    `SELECT f.content_base64 AS content, j.company, j.title, (SELECT full_name FROM candidate_profile) AS name
     FROM resume_files f JOIN resume_versions r ON r.id = f.resume_id JOIN discovered_jobs j ON j.id = r.job_id
     WHERE f.resume_id = ? AND f.kind = ?`,
  ).bind(c.req.param("id"), c.req.param("kind")).first<{ content: string; company: string; title: string; name: string | null }>();
  if (!file) return c.json({ error: "Not found." }, 404);

  const name = [file.name ?? "", kind.name, file.company, file.title.slice(0, 40)].map(forFileName).filter(Boolean).join("_");
  return c.body(Uint8Array.from(atob(file.content), (char) => char.charCodeAt(0)), 200, {
    "Content-Type": kind.type,
    "Content-Disposition": `${kind.ending === "pdf" ? "inline" : "attachment"}; filename="${name}.${kind.ending}"`,
  });
});

const forFileName = (text: string) => text.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

function isResume(resume: NewResume): boolean {
  const texts = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");
  return typeof resume.jobId === "string" && TEMPLATES.includes(resume.template) &&
    /^[0-9a-f]{64}$/.test(resume.contentVersion) && texts(resume.factsUsed) && resume.factsUsed.length > 0 && texts(resume.missingSkills) &&
    Array.isArray(resume.files) && resume.files.length === 3 && new Set(resume.files.map((file) => file.kind)).size === 3 &&
    resume.files.every((file) => typeof file.content === "string" && FILES[file.kind] !== undefined &&
      file.content.startsWith(FILES[file.kind]!.start) && /^[0-9a-f]{64}$/.test(file.sha256));
}
