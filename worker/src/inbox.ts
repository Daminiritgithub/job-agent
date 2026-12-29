import { Hono } from "hono";
import { disconnectGmail, GmailError, readGmail, searchGmail } from "./gmail";
import { audit } from "./audit";
import { sendReport } from "./report";
import { isJob, jobId, saveJob, type Job } from "./savejob";
import type { Env } from "./types";

// Only emails that look like job alerts or hiring replies are ever opened.
const SEARCHES = {
  alert: "newer_than:14d -from:alerts.foundit.in from:(jobalerts-noreply@linkedin.com OR jobs-noreply@linkedin.com OR naukrialerts@naukri.com OR " +
    "match.indeed.com OR jobalert.indeed.com OR foundit.in OR instahyre.com OR wellfound.com OR cutshort.io OR hirist.com OR " +
    "hirist.tech OR iimjobs.com)",
  reply: "newer_than:14d -from:me -category:promotions -category:social -category:forums " +
    "{\"your application\" \"your candidature\" \"thank you for applying\" \"thanks for applying\" \"your interest in\" " +
    "subject:interview subject:assessment subject:shortlisted subject:recruiter subject:hiring subject:(coding test)}",
};
const CATEGORIES = ["interview", "recruiter_call", "confirmation", "rejection", "assessment", "other"];
const PER_RUN = 25;
const MAX_ATTEMPTS = 3;

interface Reply {
  applicationId: string | null;
  sender: string;
  subject: string;
  snippet: string;
  category: string;
  suggestedReply: string | null;
  receivedAt: string;
}

/** Used by jobs/gmail.py. The signature is checked in agent.ts. */
export const inboxAgent = new Hono<{ Bindings: Env }>();
inboxAgent.onError((error, c) => {
  if (error instanceof GmailError) return c.json({ error: error.message }, 502);
  throw error;
});

inboxAgent.post("/gmail/start", async (c) => {
  const db = c.env.DB;
  if (!(await db.prepare("SELECT 1 FROM oauth_tokens").first())) return c.json({ connected: false });

  const [alerts, replies] = [await searchGmail(c.env, SEARCHES.alert), await searchGmail(c.env, SEARCHES.reply)];
  const add = (kind: string, ids: string[]) =>
    db.prepare("INSERT OR IGNORE INTO gmail_queue (gmail_id, kind) SELECT value, ? FROM json_each(?)").bind(kind, JSON.stringify(ids));
  const [, , , , , waiting, applications, sources, profile] = await db.batch<any>([
    add("alert", alerts),
    add("reply", replies),
    db.prepare("UPDATE gmail_queue SET status = 'unreadable' WHERE status = 'waiting' AND attempts >= ?").bind(MAX_ATTEMPTS),
    // Alert emails never say when a job closes.
    db.prepare(
      `UPDATE discovered_jobs SET closed_at = datetime('now') WHERE closed_at IS NULL AND discovered_at < datetime('now', '-30 days')
         AND source_id IN (SELECT id FROM job_sources WHERE kind = 'email_alert') AND id NOT IN (SELECT job_id FROM applications)`,
    ),
    db.prepare("UPDATE oauth_tokens SET last_read_at = datetime('now'), last_error = NULL"),
    db.prepare("SELECT gmail_id AS id, kind FROM gmail_queue WHERE status = 'waiting' ORDER BY kind DESC, created_at LIMIT ?").bind(PER_RUN),
    db.prepare("SELECT a.id, j.company, j.title FROM applications a JOIN discovered_jobs j ON j.id = a.job_id WHERE a.applied_at IS NOT NULL"),
    db.prepare("SELECT id, name FROM job_sources WHERE kind = 'email_alert' AND enabled = 1"),
    db.prepare("SELECT full_name FROM candidate_profile WHERE id = 1 AND confirmed_at IS NOT NULL"),
  ]);
  return c.json({
    connected: true, emails: waiting!.results, applications: applications!.results, sources: sources!.results,
    name: profile!.results[0]?.full_name ?? "",
  });
});

/** Passes one waiting email on. Any other email in the mailbox is refused. */
inboxAgent.post("/gmail/email", async (c) => {
  const { id } = await c.req.json<{ id: string }>();
  const { meta } = await c.env.DB.prepare("UPDATE gmail_queue SET attempts = attempts + 1 WHERE gmail_id = ? AND status = 'waiting'")
    .bind(String(id)).run();
  if (meta.changes === 0) return c.json({ error: "This email isn't in the list." }, 404);
  return new Response((await readGmail(c.env, id)).body, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
});

inboxAgent.post("/gmail/done", async (c) => {
  const { id, sourceId, jobs = [], reply, unreadableFrom } =
    await c.req.json<{ id: string; sourceId?: number; jobs?: Job[]; reply?: Reply; unreadableFrom?: string }>();
  const db = c.env.DB;
  const waiting = await db.prepare("SELECT kind FROM gmail_queue WHERE gmail_id = ? AND status = 'waiting'").bind(String(id)).first<{ kind: string }>();
  if (!waiting) return c.json({ error: "This email isn't in the list." }, 404);
  if (!Array.isArray(jobs) || jobs.length > 60 || !jobs.every((job) => isJob(job) && !!job.company)) return c.json({ error: "Invalid jobs." }, 400);
  if (reply && !isReply(reply)) return c.json({ error: "Invalid reply." }, 400);

  const changes: D1PreparedStatement[] = [];
  let added = 0;
  if (jobs.length > 0) {
    const source = await db.prepare("SELECT id, name FROM job_sources WHERE id = ? AND kind = 'email_alert'").bind(sourceId ?? 0)
      .first<{ id: number; name: string }>();
    if (!source) return c.json({ error: "Unknown source." }, 400);
    const ids = JSON.stringify(jobs.map((job) => jobId(source.id, job)));
    const { results } = await db.prepare("SELECT id FROM discovered_jobs WHERE id IN (SELECT value FROM json_each(?))").bind(ids).all<{ id: string }>();
    const known = new Set(results.map((row) => row.id));
    // A known job is only reopened, so a description the owner pasted is never lost.
    const fresh = jobs.filter((job) => !known.has(jobId(source.id, job)));
    added = fresh.length;
    changes.push(
      db.prepare("UPDATE discovered_jobs SET closed_at = NULL, discovered_at = datetime('now') WHERE closed_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))").bind(ids),
      ...fresh.flatMap((job) => saveJob(db, source, job)),
      db.prepare("UPDATE job_sources SET last_success_at = datetime('now'), last_error = NULL, consecutive_failures = 0 WHERE id = ?").bind(source.id),
    );
  }
  if (reply) {
    changes.push(db.prepare(
      `INSERT OR IGNORE INTO recruiter_messages (gmail_id, application_id, sender, subject, snippet, category, suggested_reply, received_at)
       VALUES (?1, (SELECT id FROM applications WHERE id = ?2), ?3, ?4, ?5, ?6, ?7, datetime(?8))`,
    ).bind(id, reply.applicationId, reply.sender, reply.subject, reply.snippet, reply.category, reply.suggestedReply, reply.receivedAt));
  }
  changes.push(db.prepare("UPDATE gmail_queue SET status = ?, sender = ? WHERE gmail_id = ?")
    .bind(unreadableFrom ? "unreadable" : "done", unreadableFrom?.slice(0, 200) ?? null, id));
  await db.batch(changes);
  return c.json({ added });
});

function isReply(reply: Reply): boolean {
  const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
  return CATEGORIES.includes(reply.category) && text(reply.sender, 300) && text(reply.subject, 500) && text(reply.snippet, 500) &&
    (reply.suggestedReply === null || text(reply.suggestedReply, 2000)) && (reply.applicationId === null || text(reply.applicationId, 100)) &&
    typeof reply.receivedAt === "string" && !Number.isNaN(Date.parse(reply.receivedAt));
}

/** The owner's side: connection status, recruiter emails and a report on request. */
export const inbox = new Hono<{ Bindings: Env }>();

inbox.get("/gmail", async (c) => {
  const [token, unreadable] = await c.env.DB.batch<any>([
    c.env.DB.prepare("SELECT connected_at AS connectedAt, last_read_at AS lastReadAt, last_error AS error FROM oauth_tokens"),
    c.env.DB.prepare("SELECT COUNT(*) AS n, group_concat(DISTINCT sender) AS senders FROM gmail_queue WHERE status = 'unreadable' AND created_at > datetime('now', '-14 days')"),
  ]);
  const { n, senders } = unreadable!.results[0];
  return c.json({ address: c.env.ALLOWED_EMAIL, connected: token!.results.length > 0, ...token!.results[0], unreadable: n, unreadableFrom: senders });
});

inbox.post("/gmail/disconnect", async (c) => {
  const revoked = await disconnectGmail(c.env);
  await audit(c.env.DB, "damini", "gmail_disconnected", { revoked }).run();
  return c.json({ revoked });
});

inbox.post("/gmail/report", async (c) => {
  if (!(await c.env.LOGIN_LIMIT.limit({ key: "report" })).success) return c.json({ error: "Wait a minute before sending another report." }, 429);
  try {
    await sendReport(c.env);
  } catch (error) {
    if (error instanceof GmailError) return c.json({ error: error.message }, 502);
    throw error;
  }
  await audit(c.env.DB, "damini", "report_sent").run();
  return c.body(null, 204);
});

inbox.get("/messages", async (c) =>
  c.json((await c.env.DB.prepare(
    `SELECT m.gmail_id AS id, m.sender, m.subject, m.snippet, m.category, m.suggested_reply AS suggestedReply, m.received_at AS receivedAt,
            m.handled, m.application_id AS applicationId, a.status AS applicationStatus, j.company, j.title
     FROM recruiter_messages m LEFT JOIN applications a ON a.id = m.application_id LEFT JOIN discovered_jobs j ON j.id = a.job_id
     ORDER BY m.handled, m.received_at DESC LIMIT 200`,
  ).all()).results));

inbox.put("/messages/:id", async (c) => {
  const { handled } = await c.req.json<{ handled?: unknown }>().catch(() => ({ handled: undefined }));
  if (typeof handled !== "boolean") return c.json({ error: "Choose an answer." }, 400);
  const { meta } = await c.env.DB.prepare("UPDATE recruiter_messages SET handled = ? WHERE gmail_id = ?").bind(Number(handled), c.req.param("id")).run();
  return meta.changes ? c.body(null, 204) : c.json({ error: "Not found." }, 404);
});
