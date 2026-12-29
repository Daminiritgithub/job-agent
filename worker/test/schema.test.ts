import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";

const db = (env as unknown as { DB: D1Database }).DB;
const run = (sql: string) => db.prepare(sql).run();
const job = (id: string, source: number, external: string, print: string, original = "NULL") =>
  run(`INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, duplicate_of, company, title, apply_url)
       VALUES ('${id}', ${source}, '${external}', '${print}', ${original}, 'Acme', 'Data Engineer', 'https://example.com')`);
const submit = () => run("UPDATE applications SET status = 'submitted', applied_at = '2027-01-05', method = 'manual' WHERE id = 'app'");

beforeAll(async () => {
  await run("INSERT INTO job_sources (id, kind, name) VALUES (101, 'lever', 'Acme'), (102, 'email_alert', 'Test alerts')");
  await job("a", 101, "9", "same");
  await job("b", 102, "77", "same", "'a'");
  await job("c", 101, "10", "other");
  await run("INSERT INTO applications (id, job_id) VALUES ('app', 'a')");
});

it("rejects repeated listings", async () => {
  await expect(job("x", 101, "9", "new")).rejects.toThrow("UNIQUE");
  await expect(job("x", 102, "78", "same")).rejects.toThrow("UNIQUE");
});

it("never allows two applications for one job", async () => {
  await expect(run("INSERT INTO applications (id, job_id) VALUES ('app2', 'a')")).rejects.toThrow("UNIQUE");
  await expect(run("INSERT INTO applications (id, job_id) VALUES ('app3', 'b')")).rejects.toThrow("duplicate listing");
});

it("needs every approval before an application is submitted", async () => {
  await expect(run("INSERT INTO applications (id, job_id, status, applied_at, method) VALUES ('z', 'c', 'submitted', 't', 'manual')"))
    .rejects.toThrow("approval required");
  await expect(submit()).rejects.toThrow("approval required");
  await run("INSERT INTO approval_queue (id, application_id, kind, question) VALUES ('q1', 'app', 'submit', 'Submit?'), ('q2', 'app', 'salary', 'CTC?')");
  const approve = (id: string) => run(`UPDATE approval_queue SET status = 'approved', decided_at = 't' WHERE id = '${id}'`);
  await expect(approve("q1")).rejects.toThrow("approval required");       // the answers come first
  await expect(submit()).rejects.toThrow("approval required");
  await approve("q2");
  await approve("q1");
  for (const change of ["UPDATE approval_queue SET answer = 'changed' WHERE id = 'q2'",
    "INSERT INTO approval_queue (id, application_id, kind, question) VALUES ('q3', 'app', 'legal', 'NDA?')"]) {
    await run(change);
    for (const status of ["approved", "submitted", "interview", "offer"]) {
      await expect(run(`UPDATE applications SET status = '${status}', method = 'manual', applied_at = 't' WHERE id = 'app'`)).rejects.toThrow("approval required");
    }
    await run("UPDATE approval_queue SET status = 'approved', decided_at = 't' WHERE kind <> 'submit'");
    await approve("q1");
  }
  await submit();
  expect(await db.prepare("SELECT status FROM applications WHERE id = 'app'").first("status")).toBe("submitted");
});

it("keeps the audit log unedited", async () => {
  await run("INSERT INTO audit_logs (actor, action) VALUES ('worker', 'test')");
  await expect(run("UPDATE audit_logs SET action = 'changed'")).rejects.toThrow("cannot be edited");
});
