import { Hono } from "hono";
import type { Env } from "./types";

/** Used by jobs/match.py. The signature is checked in agent.ts. */
export const matching = new Hono<{ Bindings: Env }>();

const DECISIONS = ["reject", "shortlist", "priority", "needs_jd"];
const BATCH = 20;

interface Match {
  jobId: string;
  track: string | null;
  score: number | null;
  decision: string;
  breakdown: object;
  reasons: { fit: string; text: string; part: string | null }[];
  missing: string[];
  /** Only when the owner pasted the description. */
  details?: { fingerprint: string; experienceMin: number | null; experienceMax: number | null; riskFlags: string[] };
}

matching.post("/matching/context", async (c) => {
  const [profile, preferences] = await c.env.DB.batch<any>([
    c.env.DB.prepare("SELECT facts_json FROM candidate_profile WHERE id = 1 AND confirmed_at IS NOT NULL"),
    c.env.DB.prepare("SELECT * FROM career_preferences WHERE id = 1"),
  ]);
  const saved = preferences!.results[0];
  return c.json({
    facts: profile!.results[0] ? JSON.parse(profile!.results[0].facts_json) : null,
    preferences: saved ? {
      tracks: JSON.parse(saved.tracks_json),
      allowInternships: saved.allow_internships === 1,
      locations: JSON.parse(saved.locations_json),
      exclusions: JSON.parse(saved.exclusions_json),
      weights: JSON.parse(saved.weights_json),
      ctcMinLpa: saved.ctc_min_lpa,
      noticeDays: saved.notice_days,
      shortlistScore: saved.shortlist_score,
      priorityScore: saved.priority_score,
    } : null,
  });
});

/** The next open jobs without a score from this version of the rules and profile. */
matching.post("/matching/jobs", async (c) => {
  const { version } = await c.req.json<{ version: string }>();
  if (typeof version !== "string" || !version) return c.json({ error: "Version missing." }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT j.id, j.company, j.title, j.description, j.location, j.remote, j.employment_type AS employmentType,
            j.salary_max_lpa AS salaryMaxLpa, s.kind = 'manual' OR (s.kind = 'email_alert' AND j.description IS NOT NULL) AS manual
     FROM discovered_jobs j JOIN job_sources s ON s.id = j.source_id LEFT JOIN job_matches m ON m.job_id = j.id
     WHERE j.duplicate_of IS NULL AND j.closed_at IS NULL AND m.engine_version IS NOT ?
     ORDER BY j.discovered_at DESC, j.id LIMIT ${BATCH}`,
  ).bind(version).all<Record<string, unknown>>();
  return c.json({
    jobs: results.map((job) => ({ ...job, remote: job.remote === null ? null : job.remote === 1, manual: job.manual === 1 })),
  });
});

matching.post("/matches", async (c) => {
  const { version, matches } = await c.req.json<{ version: string; matches: Match[] }>();
  if (!version || !Array.isArray(matches) || matches.length > 50 || !matches.every(isMatch)) {
    return c.json({ error: "Invalid matches." }, 400);
  }
  if (matches.length === 0) return c.json({ saved: 0 });
  await c.env.DB.batch(matches.flatMap((match) => [
    ...(match.details ? [saveDetails(c.env.DB, match.jobId, match.details)] : []),
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO job_matches (job_id, track, score, decision, breakdown_json, reasons_json, engine_version)
       SELECT id, ?2, ?3, ?4, ?5, ?6, ?7 FROM discovered_jobs WHERE id = ?1`,
    ).bind(match.jobId, match.track, match.score, match.decision, JSON.stringify(match.breakdown),
      JSON.stringify({ reasons: match.reasons, missing: match.missing }), version),
  ]));
  return c.json({ saved: matches.length });
});

/** Fills in what a pasted job lacks, and links it to the original if a job board already has it. */
function saveDetails(db: D1Database, id: string, details: NonNullable<Match["details"]>) {
  return db.prepare(
    `UPDATE discovered_jobs SET fingerprint = ?2, experience_min = ?3, experience_max = ?4, risk_flags_json = ?5,
       duplicate_of = (SELECT id FROM discovered_jobs WHERE fingerprint = ?2 AND duplicate_of IS NULL AND id <> ?1)
     WHERE id = ?1 AND source_id IN (SELECT id FROM job_sources WHERE kind IN ('manual', 'email_alert'))`,
  ).bind(id, details.fingerprint, details.experienceMin, details.experienceMax, JSON.stringify(details.riskFlags));
}

function isMatch(match: Match): boolean {
  const number = (value: unknown) => value === null || typeof value === "number";
  const details = match.details;
  return typeof match.jobId === "string" && DECISIONS.includes(match.decision) &&
    (match.track === null || typeof match.track === "string") &&
    (match.score === null
      ? ["reject", "needs_jd"].includes(match.decision)
      : Number.isInteger(match.score) && match.score >= 0 && match.score <= 100) &&
    typeof match.breakdown === "object" && match.breakdown !== null &&
    Array.isArray(match.reasons) && match.reasons.length > 0 && match.reasons.every((r) => typeof r.text === "string") &&
    Array.isArray(match.missing) && match.missing.every((skill) => typeof skill === "string") &&
    (details === undefined ||
      (/^[0-9a-f]{64}$/.test(details.fingerprint) && number(details.experienceMin) && number(details.experienceMax) &&
        Array.isArray(details.riskFlags)));
}
