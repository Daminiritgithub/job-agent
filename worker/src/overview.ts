import { Hono } from "hono";
import type { Env } from "./types";

export const overview = new Hono<{ Bindings: Env }>();

const OPEN = "duplicate_of IS NULL AND closed_at IS NULL";

overview.get("/overview", async (c) => {
  const [counts, next, sources, runs, activity, gmail] = await c.env.DB.batch<any>([
    c.env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM discovered_jobs WHERE ${OPEN}) AS openJobs,
              (SELECT COUNT(*) FROM job_matches m JOIN discovered_jobs j ON j.id = m.job_id
               WHERE ${OPEN} AND m.decision IN ('priority', 'shortlist')) AS matches,
              (SELECT COUNT(*) FROM applications WHERE applied_at IS NOT NULL) AS applied,
              (SELECT COUNT(*) FROM applications WHERE status IN ('assessment', 'interview')) AS inProgress,
              (SELECT COUNT(*) FROM applications WHERE status = 'offer') AS offers,
              (SELECT COUNT(*) FROM applications WHERE status IN ('prepared', 'awaiting_approval', 'approved') AND applied_at IS NULL) AS approvals,
              (SELECT COUNT(*) FROM recruiter_messages WHERE handled = 0) AS emails,
              COALESCE((SELECT paused FROM career_preferences WHERE id = 1), 0) AS paused`,
    ),
    c.env.DB.prepare(
      `SELECT j.id, j.company, j.title, j.location, j.apply_url AS url, m.score,
              (SELECT id FROM resume_versions WHERE job_id = j.id ORDER BY version DESC LIMIT 1) AS resumeId
       FROM discovered_jobs j JOIN job_matches m ON m.job_id = j.id LEFT JOIN job_feedback f ON f.job_id = j.id
       WHERE ${OPEN} AND (f.good_fit = 1 OR (f.good_fit IS NULL AND m.decision IN ('priority', 'shortlist')))
         AND NOT EXISTS (SELECT 1 FROM applications WHERE job_id = j.id)
       ORDER BY f.good_fit DESC, m.score DESC LIMIT 5`,
    ),
    c.env.DB.prepare("SELECT name, last_error AS error FROM job_sources WHERE enabled = 1 AND last_error IS NOT NULL ORDER BY name"),
    c.env.DB.prepare(
      `SELECT kind, status, error, MAX(created_at) AS startedAt FROM scheduled_tasks GROUP BY kind ORDER BY startedAt DESC`,
    ),
    c.env.DB.prepare("SELECT action, created_at AS at FROM audit_logs ORDER BY id DESC LIMIT 8"),
    c.env.DB.prepare("SELECT last_error AS error FROM oauth_tokens"),
  ]);
  const { paused, ...rest } = counts!.results[0];
  return c.json({
    counts: rest, paused: paused === 1, next: next!.results, brokenSources: sources!.results, runs: runs!.results, activity: activity!.results,
    gmail: { connected: gmail!.results.length > 0, error: gmail!.results[0]?.error ?? null },
  });
});
