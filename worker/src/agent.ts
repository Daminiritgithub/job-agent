import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { audit } from "./audit";
import { inboxAgent } from "./inbox";
import { matching } from "./matching";
import { resumeAgent } from "./resumes";
import { isJob, jobId, saveJob, type Job } from "./savejob";
import type { Env } from "./types";

/** Requests from the Python jobs. They are signed with AGENT_KEY and never use a login cookie. */

const MAX_BYTES = 1_000_000;
const VALID_SECONDS = 300;
const TASK_KINDS = ["discover", "match", "resume", "gmail", "report", "cleanup"];

const signed = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  const time = c.req.header("x-agent-time") ?? "";
  const once = c.req.header("x-agent-once") ?? "";
  const signature = c.req.header("x-agent-signature") ?? "";
  const body = await c.req.text();
  if (body.length > MAX_BYTES) return c.json({ error: "Too large." }, 413);

  const refuse = () => c.json({ error: "Invalid signature." }, 401);
  const age = Math.abs(Date.now() / 1000 - Number(time));
  if (!c.env.AGENT_KEY || !/^\d+$/.test(time) || age > VALID_SECONDS || !/^[0-9a-f]{32}$/.test(once)) return refuse();
  if (!/^[0-9a-f]{64}$/.test(signature)) return refuse();

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(c.env.AGENT_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const message = [new URL(c.req.url).pathname, time, once, await sha256(body)].join("\n");
  if (!(await crypto.subtle.verify("HMAC", key, fromHex(signature), encoder.encode(message)))) return refuse();

  const { meta } = await c.env.DB.prepare("INSERT OR IGNORE INTO agent_requests (once) VALUES (?)").bind(once).run();
  if (meta.changes === 0) return refuse();

  // The pause also stops a run that has already started. Only its result can still be recorded.
  if (!/\/tasks\/(check|start|finish)$/.test(c.req.path) && (await isPaused(c.env))) return c.json({ error: "The agent is paused." }, 423);
  await next();
});

export const agent = new Hono<{ Bindings: Env }>();
agent.use(signed);
agent.route("/", matching);
agent.route("/", resumeAgent);
agent.route("/", inboxAgent);

/** Lets a run stay quiet when there is nothing it could do. */
agent.post("/tasks/check", async (c) => {
  if (!(await c.env.DB.prepare("SELECT 1 FROM oauth_tokens").first())) return c.json({ ready: false, reason: "Gmail isn't connected" });
  return c.json({ ready: true });
});

agent.post("/tasks/start", async (c) => {
  const { runKey, kind } = await c.req.json<{ runKey: string; kind: string }>();
  if (!runKey || !TASK_KINDS.includes(kind)) return c.json({ error: "Unknown task." }, 400);
  const preferences = await c.env.DB.prepare("SELECT paused, allow_internships FROM career_preferences WHERE id = 1")
    .first<{ paused: number; allow_internships: number }>();
  if (preferences?.paused) return c.json({ claimed: false, reason: "the agent is paused" });

  // A run is taken only if it is new, failed, or was abandoned by a crash.
  const [, claim, sources] = await c.env.DB.batch<{ id: number; kind: string; name: string; board: string }>([
    c.env.DB.prepare("DELETE FROM agent_requests WHERE created_at < datetime('now', '-1 hour')"),
    c.env.DB.prepare(
      `INSERT INTO scheduled_tasks (run_key, kind, status, attempts, lease_until)
       VALUES (?, ?, 'running', 1, datetime('now', '+15 minutes'))
       ON CONFLICT (run_key) DO UPDATE
       SET status = 'running', attempts = attempts + 1, lease_until = excluded.lease_until, error = NULL
       WHERE attempts < 3 AND (status IN ('queued', 'failed') OR (status = 'running' AND lease_until < datetime('now')))`,
    ).bind(runKey, kind),
    c.env.DB.prepare(
      `SELECT id, kind, name, json_extract(config_json, '$.board') AS board FROM job_sources
       WHERE enabled = 1 AND kind IN ('greenhouse', 'lever', 'ashby') ORDER BY name`,
    ),
  ]);
  if (claim!.meta.changes === 0) return c.json({ claimed: false, reason: "this run is already done or in progress" });
  return c.json({ claimed: true, sources: sources!.results, allowInternships: preferences?.allow_internships === 1 });
});

agent.post("/tasks/finish", async (c) => {
  const { runKey, ok, result, error } =
    await c.req.json<{ runKey: string; ok: boolean; result: object; error: string | null }>();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE scheduled_tasks SET status = ?, result_json = ?, error = ?, lease_until = NULL, finished_at = datetime('now')
       WHERE run_key = ?`,
    ).bind(ok ? "done" : "failed", JSON.stringify(result ?? {}), error ?? null, runKey),
    audit(c.env.DB, "github_actions", ok ? "task_done" : "task_failed", { runKey }),
  ]);
  return c.json({});
});

agent.post("/sources/:id/jobs", async (c) => {
  const source = await findSource(c.env, c.req.param("id"));
  if (!source) return c.json({ error: "Unknown source." }, 404);
  const { jobs } = await c.req.json<{ jobs: Job[] }>();
  if (!Array.isArray(jobs) || jobs.length > 50 || !jobs.every(isJob)) return c.json({ error: "Invalid jobs." }, 400);
  if (jobs.length === 0) return c.json({ added: 0, duplicates: 0 });

  const ids = jobs.map((job) => jobId(source.id, job));
  const known = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM discovered_jobs WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(ids)).first<number>("n");
  await c.env.DB.batch(jobs.flatMap((job) => saveJob(c.env.DB, source, job)));
  const duplicates = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM discovered_jobs WHERE duplicate_of IS NOT NULL AND id IN (SELECT value FROM json_each(?))",
  ).bind(JSON.stringify(ids)).first<number>("n");
  return c.json({ added: ids.length - (known ?? 0), duplicates });
});

/** Ends the check of one board. Jobs that are no longer listed are marked closed. */
agent.post("/sources/:id/finish", async (c) => {
  const source = await findSource(c.env, c.req.param("id"));
  if (!source) return c.json({ error: "Unknown source." }, 404);
  const { seen, error } = await c.req.json<{ seen?: string[]; error?: string }>();
  if (error || !Array.isArray(seen)) {
    await c.env.DB.prepare(
      "UPDATE job_sources SET last_error = ?, consecutive_failures = consecutive_failures + 1 WHERE id = ?",
    ).bind(error ?? "The check did not finish.", source.id).run();
    return c.json({ closed: 0 });
  }
  const [closed] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE discovered_jobs SET closed_at = datetime('now')
       WHERE source_id = ? AND closed_at IS NULL AND external_id NOT IN (SELECT value FROM json_each(?))`,
    ).bind(source.id, JSON.stringify(seen)),
    c.env.DB.prepare(
      "UPDATE job_sources SET last_success_at = datetime('now'), last_error = NULL, consecutive_failures = 0 WHERE id = ?",
    ).bind(source.id),
  ]);
  return c.json({ closed: closed!.meta.changes });
});

const isPaused = async (env: Env) =>
  (await env.DB.prepare("SELECT paused FROM career_preferences WHERE id = 1").first<number>("paused")) === 1;

const findSource = (env: Env, id: string) =>
  env.DB.prepare("SELECT id, name FROM job_sources WHERE id = ?").bind(id).first<{ id: number; name: string }>();

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g)!, (pair) => parseInt(pair, 16));
