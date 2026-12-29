import { Hono } from "hono";
import { audit } from "./audit";
import type { Env } from "./types";

export const applications = new Hono<{ Bindings: Env }>();

/** Everything that can happen after applying. Earlier stages belong to the approval flow. */
const AFTER_APPLYING = ["submitted", "assessment", "interview", "offer", "rejected", "withdrawn"];
const AHEAD_OF_UTC = 14 * 3_600_000;

applications.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT a.id, a.status, a.applied_at AS appliedAt, a.notes, a.resume_id AS resumeId, a.updated_at AS updatedAt,
            j.company, j.title, j.location, j.apply_url AS url
     FROM applications a JOIN discovered_jobs j ON j.id = a.job_id
     ORDER BY a.applied_at DESC, a.created_at DESC`,
  ).all();
  return c.json(results);
});

/** Records that the owner applied on the company's site. The owner's own action is the approval the database asks for. */
applications.post("/", async (c) => {
  const { jobId, appliedOn } = await readBody(c.req);
  if (typeof jobId !== "string" || !isPastDay(appliedOn)) return c.json({ error: "Enter the date you applied. It can't be in the future." }, 400);
  const job = await c.env.DB.prepare(
    `SELECT duplicate_of, EXISTS (SELECT 1 FROM applications WHERE job_id = discovered_jobs.id) AS applied
     FROM discovered_jobs WHERE id = ?`,
  ).bind(jobId).first<{ duplicate_of: string | null; applied: number }>();
  if (!job) return c.json({ error: "Not found." }, 404);
  if (job.applied || job.duplicate_of) return c.json({ error: "You already have an application for this job." }, 409);

  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO applications (id, job_id, resume_id)
       VALUES (?1, ?2, (SELECT id FROM resume_versions WHERE job_id = ?2 ORDER BY version DESC LIMIT 1))`,
    ).bind(id, jobId),
    c.env.DB.prepare(
      `INSERT INTO approval_queue (id, application_id, kind, question, answer, status, decided_at)
       VALUES (?, ?, 'submit', 'Recorded by you after applying', 'yes', 'approved', datetime('now'))`,
    ).bind(crypto.randomUUID(), id),
    c.env.DB.prepare("UPDATE applications SET status = 'submitted', method = 'manual', applied_at = ? WHERE id = ?").bind(appliedOn, id),
    audit(c.env.DB, "damini", "application_recorded", { id, jobId }),
  ]);
  return c.json({ id }, 201);
});

applications.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const { status, notes } = await readBody(c.req);
  const newStatus = typeof status === "string" && AFTER_APPLYING.includes(status) ? status : null;
  const newNotes = typeof notes === "string" && notes.length <= 5000 ? notes.trim() : null;
  if ((status !== undefined && !newStatus) || (notes !== undefined && newNotes === null) || (!newStatus && newNotes === null)) {
    return c.json({ error: "Choose a status, or keep the note under 5,000 characters." }, 400);
  }
  const { meta } = await c.env.DB.prepare(
    `UPDATE applications SET status = COALESCE(?1, status), notes = COALESCE(?2, notes), updated_at = datetime('now')
     WHERE id = ?3 AND (?1 IS NULL OR applied_at IS NOT NULL)`,
  ).bind(newStatus, newNotes, id).run();
  if (meta.changes === 0) return c.json({ error: "Not found." }, 404);
  if (newStatus) await audit(c.env.DB, "damini", "application_status", { id, status: newStatus }).run();
  return c.body(null, 204);
});

/** For entries made by mistake. */
applications.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const { meta } = await c.env.DB.prepare("DELETE FROM applications WHERE id = ?").bind(id).run();
  if (meta.changes === 0) return c.json({ error: "Not found." }, 404);
  await audit(c.env.DB, "damini", "application_removed", { id }).run();
  return c.body(null, 204);
});

export const readBody = (req: { json: () => Promise<any> }): Promise<Record<string, unknown>> =>
  req.json().then((body) => (body && typeof body === "object" ? body : {}), () => ({}));

export function isPastDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  // The round trip refuses dates such as 2026-02-31.
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value) && time <= Date.now() + AHEAD_OF_UTC;
}
