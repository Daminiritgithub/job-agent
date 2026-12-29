import { Hono } from "hono";
import { audit } from "./audit";
import type { Env } from "./types";

export const jobs = new Hono<{ Bindings: Env }>();

const MAX_DESCRIPTION = 20_000;

/** Open jobs, newest first. Repeats of the same job are left out. */
jobs.get("/", async (c) => {
  const [list, sources, preferences] = await c.env.DB.batch<any>([
    c.env.DB.prepare(
      `SELECT j.id, j.company, j.title, j.location, j.remote, j.experience_min AS experienceMin,
              j.experience_max AS experienceMax, j.salary_min_lpa AS salaryMinLpa, j.salary_max_lpa AS salaryMaxLpa,
              j.apply_url AS url, j.risk_flags_json AS riskFlags, COALESCE(j.posted_at, j.discovered_at) AS postedAt,
              m.track, m.score, m.decision, m.reasons_json AS reasons, f.good_fit AS goodFit,
              (SELECT status FROM applications WHERE job_id = j.id) AS applicationStatus,
              EXISTS (SELECT 1 FROM job_sources WHERE id = j.source_id AND kind IN ('manual', 'email_alert')) AS canPaste,
              (SELECT id FROM resume_versions WHERE job_id = j.id ORDER BY version DESC LIMIT 1) AS resumeId
       FROM discovered_jobs j LEFT JOIN job_matches m ON m.job_id = j.id LEFT JOIN job_feedback f ON f.job_id = j.id
       WHERE j.duplicate_of IS NULL AND j.closed_at IS NULL
       ORDER BY datetime(COALESCE(j.posted_at, j.discovered_at)) DESC LIMIT 1000`,
    ),
    c.env.DB.prepare(
      `SELECT name, last_success_at AS lastSuccessAt, last_error AS lastError FROM job_sources
       WHERE enabled = 1 AND kind NOT IN ('manual', 'email_alert') ORDER BY name`,
    ),
    c.env.DB.prepare("SELECT tracks_json AS tracks FROM career_preferences WHERE id = 1"),
  ]);
  return c.json({
    jobs: list!.results.map(({ reasons, ...job }) => ({
      ...job,
      riskFlags: JSON.parse(job.riskFlags),
      ...(reasons ? JSON.parse(reasons) : { reasons: [], missing: [] }),
      goodFit: job.goodFit === null ? null : job.goodFit === 1,
    })),
    sources: sources!.results,
    tracks: JSON.parse(preferences!.results[0]?.tracks ?? "[]"),
  });
});

jobs.get("/:id", async (c) => {
  const job = await c.env.DB.prepare("SELECT description FROM discovered_jobs WHERE id = ?")
    .bind(c.req.param("id")).first<{ description: string | null }>();
  return job ? c.json(job) : c.json({ error: "Not found." }, 404);
});

/** Adds a job the owner found elsewhere. It is scored in the next run. */
jobs.post("/", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const field = (name: string) => (typeof body[name] === "string" ? (body[name] as string).trim() : "");
  const [company, title, location, url, description] =
    ["company", "title", "location", "url", "description"].map(field) as [string, string, string, string, string];
  if (![company, title, location].every((value) => value && value.length <= 200) || !description) {
    return c.json({ error: "Fill in the company, title, city and job description." }, 400);
  }
  if (description.length > MAX_DESCRIPTION) return c.json({ error: "The description is over 20,000 characters. Shorten it and try again." }, 400);
  if (!isWebLink(url)) return c.json({ error: "Enter the full job link, starting with https://" }, 400);

  const known = await c.env.DB.prepare("SELECT company, title FROM discovered_jobs WHERE apply_url = ? AND closed_at IS NULL")
    .bind(url).first<{ company: string; title: string }>();
  if (known) return c.json({ error: `You already have this job: ${known.title} at ${known.company}.` }, 409);

  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, company, title, location, apply_url, description)
       SELECT 'manual:' || ?1, id, ?1, 'pending:' || ?1, ?2, ?3, ?4, ?5, ?6 FROM job_sources WHERE kind = 'manual'`,
    ).bind(id, company, title, location, url, description),
    audit(c.env.DB, "damini", "job_added", { id: `manual:${id}` }),
  ]);
  return c.json({ id: `manual:${id}` }, 201);
});

/** Alert emails have no description, so the owner can paste it. The job is scored in the next run. */
jobs.put("/:id/description", async (c) => {
  const { description } = await c.req.json<{ description?: unknown }>().catch(() => ({ description: undefined }));
  const text = typeof description === "string" ? description.trim() : "";
  if (!text || text.length > MAX_DESCRIPTION) return c.json({ error: "Paste the full job description, up to 20,000 characters." }, 400);
  const { meta } = await c.env.DB.prepare(
    `UPDATE discovered_jobs SET description = ? WHERE id = ? AND source_id IN (SELECT id FROM job_sources WHERE kind IN ('manual', 'email_alert'))`,
  ).bind(text, c.req.param("id")).run();
  return meta.changes ? c.body(null, 204) : c.json({ error: "Not found." }, 404);
});

jobs.put("/:id/feedback", async (c) => {
  const { goodFit } = await c.req.json<{ goodFit?: unknown }>().catch(() => ({ goodFit: undefined }));
  if (goodFit !== null && typeof goodFit !== "boolean") return c.json({ error: "Choose an answer." }, 400);
  const id = c.req.param("id");
  if (goodFit === null) {
    await c.env.DB.prepare("DELETE FROM job_feedback WHERE job_id = ?").bind(id).run();
    return c.body(null, 204);
  }
  const { meta } = await c.env.DB.prepare(
    "INSERT OR REPLACE INTO job_feedback (job_id, good_fit) SELECT id, ? FROM discovered_jobs WHERE id = ?",
  ).bind(Number(goodFit), id).run();
  return meta.changes ? c.body(null, 204) : c.json({ error: "Not found." }, 404);
});

function isWebLink(value: string): boolean {
  try {
    return value.length <= 2000 && new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
