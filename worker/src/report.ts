import { audit } from "./audit";
import { emailOwner } from "./gmail";
import type { Env } from "./types";

const STATUSES: Record<string, string> = {
  submitted: "Applied", assessment: "Assessment", interview: "Interview", offer: "Offer", rejected: "Rejected", withdrawn: "Withdrawn",
};
const CATEGORIES: Record<string, string> = {
  interview: "Interview", recruiter_call: "Recruiter call", confirmation: "Received", rejection: "Rejection", assessment: "Assessment", other: "Other",
};

/** Sends today's report once. Called by the schedule. */
export async function dailyReport(env: Env, now = new Date()): Promise<"sent" | "skipped"> {
  const ready = await env.DB.prepare(
    "SELECT 1 FROM oauth_tokens WHERE COALESCE((SELECT paused FROM career_preferences WHERE id = 1), 0) = 0",
  ).first();
  if (!ready) return "skipped";
  const key = `report:${new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10)}`;      // the date in India
  const { meta } = await env.DB.prepare(
    `INSERT INTO scheduled_tasks (run_key, kind, status, attempts, lease_until) VALUES (?, 'report', 'running', 1, datetime('now', '+5 minutes'))
     ON CONFLICT (run_key) DO UPDATE SET status = 'running', attempts = attempts + 1, lease_until = excluded.lease_until, error = NULL
     WHERE attempts < 3 AND status = 'failed'`,
  ).bind(key).run();
  if (meta.changes === 0) return "skipped";

  const finish = (status: string, error: string | null) => env.DB.batch([
    env.DB.prepare("UPDATE scheduled_tasks SET status = ?, error = ?, lease_until = NULL, finished_at = datetime('now') WHERE run_key = ?").bind(status, error, key),
    audit(env.DB, "worker", error ? "task_failed" : "report_sent", { runKey: key }),
  ]);
  try {
    await sendReport(env);
  } catch (error) {
    await finish("failed", (error as Error).message);
    throw error;
  }
  await finish("done", null);
  return "sent";
}

export async function sendReport(env: Env): Promise<void> {
  const { subject, text } = await writeReport(env);
  await emailOwner(env, subject, text);
}

export async function writeReport(env: Env): Promise<{ subject: string; text: string }> {
  const day = "datetime('now', '-1 day')";
  const [matches, fresh, replies, applications, attention] = await env.DB.batch<any>([
    env.DB.prepare(
      `SELECT j.title, j.company, j.location, j.apply_url AS url, m.score
       FROM discovered_jobs j JOIN job_matches m ON m.job_id = j.id LEFT JOIN job_feedback f ON f.job_id = j.id
       WHERE j.duplicate_of IS NULL AND j.closed_at IS NULL AND m.decision IN ('priority', 'shortlist') AND COALESCE(f.good_fit, 1) = 1
         AND NOT EXISTS (SELECT 1 FROM applications WHERE job_id = j.id) ORDER BY m.score DESC LIMIT 5`,
    ),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM discovered_jobs WHERE duplicate_of IS NULL AND closed_at IS NULL AND discovered_at > ${day}`),
    env.DB.prepare(`SELECT sender, subject, category FROM recruiter_messages WHERE handled = 0 ORDER BY received_at DESC LIMIT 10`),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM applications WHERE applied_at IS NOT NULL GROUP BY status"),
    env.DB.prepare(
      `SELECT 'Could not check ' || name || ': ' || last_error AS text FROM job_sources WHERE enabled = 1 AND last_error IS NOT NULL
       UNION ALL SELECT 'A ' || kind || ' run failed: ' || error FROM scheduled_tasks WHERE status = 'failed' AND created_at > ${day}
       UNION ALL SELECT 'Applications waiting for you: ' || COUNT(*) FROM applications
         WHERE status IN ('prepared', 'awaiting_approval', 'approved') AND applied_at IS NULL HAVING COUNT(*) > 0
       UNION ALL SELECT COUNT(*) || ' job alert emails could not be read' FROM gmail_queue
         WHERE status = 'unreadable' AND created_at > ${day} HAVING COUNT(*) > 0`,
    ),
  ]);
  // Emails and job posts are written by other people. A line break could let them imitate a section of the report.
  const line = (text: unknown) => String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const section = (title: string, lines: string[], empty?: string) =>
    lines.length > 0 ? [title.toUpperCase(), ...lines, ""] : empty ? [title.toUpperCase(), empty, ""] : [];
  const counts = applications!.results as { status: string; n: number }[];

  const text = [
    `New jobs since yesterday: ${fresh!.results[0].n}`,
    "",
    ...section("Apply next", matches!.results.flatMap((job: any) => [
      `${job.score}/100  ${line(job.title)}, ${line(job.company)} (${line(job.location)})`, `  ${line(job.url)}`,
    ]), "No matches are waiting."),
    ...section("Emails to look at", replies!.results.map((m: any) => `${CATEGORIES[m.category]}: ${line(m.subject)} (${line(m.sender)})`), "None."),
    ...section("Your applications", counts.map((row) => `${STATUSES[row.status] ?? row.status}: ${row.n}`), "None recorded yet."),
    ...section("Needs attention", attention!.results.map((row: any) => line(row.text))),
    `Open the dashboard: ${env.APP_ORIGIN}`,
    "",
    "Sent only to you by your Job Agent. To stop these emails, disconnect Gmail or pause the agent in Settings.",
  ].join("\n");
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return {
    subject: `Job report: ${count(matches!.results.length, "job", "jobs")} to apply to, ${count(replies!.results.length, "email", "emails")} to look at`,
    text,
  };
}
