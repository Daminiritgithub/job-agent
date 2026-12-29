import { Hono } from "hono";
import { audit } from "./audit";
import { disconnectGmail } from "./gmail";
import type { Env } from "./types";

/** Lets the owner take everything out, or erase it. */
export const data = new Hono<{ Bindings: Env }>();

// Children come before parents, so they can be deleted in this order.
const TABLES = [
  "recruiter_messages", "gmail_queue", "approval_queue", "applications", "resume_files", "resume_versions", "job_feedback", "job_matches",
  "discovered_jobs", "scheduled_tasks", "career_preferences", "candidate_profile", "audit_logs",
];
const SECRET_TABLES = ["oauth_tokens", "sessions", "agent_requests"];
// Files can be downloaded one by one, and are too large to send together.
const EXPORTED = TABLES.filter((table) => table !== "resume_files");
const PAGE = 200;

data.get("/", (c) => c.json(EXPORTED));

data.get("/:table", async (c) => {
  const table = c.req.param("table");
  if (!EXPORTED.includes(table)) return c.json({ error: "Not found." }, 404);
  const after = Number(c.req.query("after") ?? 0);
  const { results } = await c.env.DB.prepare(`SELECT rowid AS _row, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`)
    .bind(Number.isFinite(after) ? after : 0).all<Record<string, unknown>>();
  const next = results.length === PAGE ? results.at(-1)!._row : null;
  return c.json({ rows: results.map(({ _row, ...row }) => row), next });
});

data.post("/delete", async (c) => {
  const { confirm } = await c.req.json<{ confirm?: unknown }>().catch(() => ({ confirm: undefined }));
  if (confirm !== "DELETE") return c.json({ error: "Type DELETE to confirm." }, 400);
  await disconnectGmail(c.env);
  await c.env.DB.batch([
    // Repeated jobs point at their originals, so that link goes first.
    c.env.DB.prepare("DELETE FROM discovered_jobs WHERE duplicate_of IS NOT NULL AND id NOT IN (SELECT job_id FROM applications)"),
    ...[...TABLES, ...SECRET_TABLES].map((table) => c.env.DB.prepare(`DELETE FROM ${table}`)),
    c.env.DB.prepare("UPDATE job_sources SET last_success_at = NULL, last_error = NULL, consecutive_failures = 0"),
    audit(c.env.DB, "damini", "data_deleted"),
  ]);
  return c.body(null, 204);
});
