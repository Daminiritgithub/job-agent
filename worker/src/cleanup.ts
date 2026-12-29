import { audit } from "./audit";
import type { Env } from "./types";

/** Runs at 2 am in India. Applications, and everything that belongs to them, are always kept. */
export async function cleanUp(env: Env): Promise<void> {
  const unused = "NOT EXISTS (SELECT 1 FROM applications WHERE job_id = discovered_jobs.id)";
  const [closed, resumes] = await env.DB.batch([
    // Alert emails never say when a job closes, so those jobs leave the list after 45 days.
    env.DB.prepare(
      `UPDATE discovered_jobs SET closed_at = datetime('now')
       WHERE closed_at IS NULL AND discovered_at < datetime('now', '-45 days') AND ${unused}
         AND source_id IN (SELECT id FROM job_sources WHERE kind = 'email_alert')`,
    ),
    env.DB.prepare(
      `DELETE FROM resume_versions WHERE created_at < datetime('now', '-90 days')
         AND job_id IN (SELECT id FROM discovered_jobs WHERE closed_at IS NOT NULL AND ${unused})`,
    ),
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')"),
    env.DB.prepare("DELETE FROM agent_requests WHERE created_at < datetime('now', '-1 hour')"),
    env.DB.prepare("DELETE FROM scheduled_tasks WHERE created_at < datetime('now', '-90 days')"),
  ]);
  await audit(env.DB, "worker", "cleaned_up", { closed: closed!.meta.changes, resumes: resumes!.meta.changes }).run();
}
