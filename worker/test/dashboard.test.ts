import { env as testEnv } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { cleanUp } from "../src/cleanup";
import app from "../src/index";
import type { Env } from "../src/types";

const env = testEnv as unknown as Env;
const encoder = new TextEncoder();
const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

async function owner(method: string, path: string, body?: object) {
  const response = await app.request(`https://agent.test/api${path}`, {
    method, body: body && JSON.stringify(body), headers: { cookie: "__Host-session=t", origin: env.APP_ORIGIN },
  }, env);
  return { status: response.status, body: response.status === 204 ? null : await response.json<any>() };
}
async function agent(path: string, data: object) {
  const body = JSON.stringify(data), time = String(Math.floor(Date.now() / 1000));
  const once = hex(crypto.getRandomValues(new Uint8Array(16)).buffer as ArrayBuffer);
  const key = await crypto.subtle.importKey("raw", encoder.encode("test-agent-key"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = [`/api/agent${path}`, time, once, await sha(body)].join("\n");
  const signature = hex(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  return app.request(`https://agent.test/api/agent${path}`, {
    method: "POST", body, headers: { "x-agent-time": time, "x-agent-once": once, "x-agent-signature": signature },
  }, env);
}
const count = (table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");

beforeEach(async () => {
  const tables = ["recruiter_messages", "approval_queue", "applications", "resume_files", "resume_versions", "job_feedback", "job_matches",
    "discovered_jobs", "scheduled_tasks", "career_preferences", "candidate_profile", "audit_logs"];
  const job = (id: string, original: string | null, score: number) => [
    env.DB.prepare(`INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, duplicate_of, company, title, description, apply_url)
                    VALUES (?1, 9, ?1, 'same' || COALESCE(?2, ?1), ?2, 'Paytm', 'Analyst ' || ?1, 'SQL', 'https://example.com')`).bind(id, original),
    env.DB.prepare(`INSERT INTO job_matches (job_id, score, decision, breakdown_json, reasons_json, engine_version)
                    VALUES (?, ?, 'priority', '{}', '{}', 'v')`).bind(id, score),
  ];
  await env.DB.batch([
    ...tables.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(await sha("t")),
    env.DB.prepare(`INSERT INTO candidate_profile (id, full_name, contact_json, facts_json, source_file, source_sha256, confirmed_at)
                    VALUES (1, 'Asha Rao', '{}', '[]', 'cv.pdf', 'x', datetime('now'))`),
    ...job("1", null, 85), ...job("2", null, 90), ...job("3", "1", 85),
  ]);
});

describe("applications", () => {
  const apply = (jobId: string, appliedOn = "2026-12-20") => owner("POST", "/applications", { jobId, appliedOn });

  it("records an application once", async () => {
    expect((await apply("1")).status).toBe(201);
    expect((await apply("1")).status).toBe(409);
    expect((await apply("3")).status).toBe(409);
    expect((await apply("404")).status).toBe(404);
    const { body } = await owner("GET", "/applications");
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ status: "submitted", appliedAt: "2026-12-20", company: "Paytm" });
    expect((await owner("GET", "/jobs")).body.jobs.find((job: any) => job.id === "1").applicationStatus).toBe("submitted");
  });

  it("refuses impossible dates", async () => {
    for (const day of ["2099-01-01", "2026-02-31", "yesterday", ""]) expect((await apply("1", day)).status).toBe(400);
  });

  it("keeps the resume that was sent", async () => {
    await env.DB.prepare(`INSERT INTO resume_versions (id, job_id, version, template, writer, facts_used_json, missing_skills_json, fact_check_passed)
                          VALUES ('r', '1', 1, 'analytics', 'template', '[]', '[]', 1)`).run();
    await apply("1");
    expect((await owner("GET", "/applications")).body[0].resumeId).toBe("r");
    const { jobs } = await (await agent("/resumes/jobs", {})).json<any>();
    expect(jobs.map((job: any) => job.id)).toEqual(["2"]);
  });

  it("allows notes, but no status change, before applying", async () => {
    await env.DB.prepare("INSERT INTO applications (id, job_id) VALUES ('a', '1')").run();
    expect((await owner("PATCH", "/applications/a", { notes: "Ask about the team" })).status).toBe(204);
    expect((await owner("PATCH", "/applications/a", { status: "interview" })).status).toBe(404);
    expect((await owner("GET", "/applications")).body[0]).toMatchObject({ status: "prepared", notes: "Ask about the team" });
  });

  it("updates status and notes, and removes mistakes", async () => {
    const { id } = (await apply("1")).body;
    expect((await owner("PATCH", `/applications/${id}`, { status: "interview" })).status).toBe(204);
    expect((await owner("PATCH", `/applications/${id}`, { notes: " Call on Monday " })).status).toBe(204);
    expect((await owner("GET", "/applications")).body[0]).toMatchObject({ status: "interview", notes: "Call on Monday" });
    for (const bad of [{ status: "approved" }, { notes: 5 }, {}]) expect((await owner("PATCH", `/applications/${id}`, bad)).status).toBe(400);
    expect((await owner("DELETE", `/applications/${id}`)).status).toBe(204);
    expect((await owner("DELETE", `/applications/${id}`)).status).toBe(404);
    expect((await apply("1")).status).toBe(201);
  });
});

it("shows what to do next, without jobs already applied to", async () => {
  await owner("POST", "/applications", { jobId: "2", appliedOn: "2026-12-20" });
  const { body } = await owner("GET", "/overview");
  expect(body.counts).toEqual({ openJobs: 2, matches: 2, applied: 1, inProgress: 0, offers: 0, approvals: 0, emails: 0 });
  expect(body.next.map((job: any) => job.id)).toEqual(["1"]);
  expect(body.paused).toBe(false);
});

it("lists approvals and recruiter emails", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO applications (id, job_id) VALUES ('a', '1')"),
    env.DB.prepare("INSERT INTO approval_queue (id, application_id, kind, question) VALUES ('q', 'a', 'salary', 'Expected salary?')"),
    env.DB.prepare(`INSERT INTO recruiter_messages (gmail_id, application_id, sender, subject, category, received_at)
                    VALUES ('m', 'a', 'hr@example.com', 'Interview', 'interview', '2026-12-28')`),
  ]);
  expect((await owner("GET", "/approvals")).body.applications).toMatchObject([{ id: "a", company: "Paytm", questions: [{ kind: "salary" }] }]);
  expect((await owner("GET", "/overview")).body.counts.approvals).toBe(1);
  expect((await owner("GET", "/messages")).body).toMatchObject([{ subject: "Interview", title: "Analyst 1" }]);
});

it("cleans up old data but keeps everything about an application", async () => {
  const alerts = await env.DB.prepare("SELECT id FROM job_sources WHERE kind = 'email_alert' LIMIT 1").first<number>("id");
  const job = (id: string, source: number, age: number, closed: boolean) => env.DB.prepare(
    `INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, company, title, apply_url, discovered_at, closed_at)
     VALUES (?1, ?2, ?1, ?1, 'A', 'B', 'https://example.com', datetime('now', ?3), ?4)`).bind(id, source, `-${age} days`, closed ? "2026-01-01" : null);
  const resume = (id: string, age: number) => env.DB.prepare(
    `INSERT INTO resume_versions (id, job_id, version, template, writer, facts_used_json, missing_skills_json, fact_check_passed, created_at)
     VALUES ('r' || ?1, ?1, 1, 'analytics', 'template', '[]', '[]', 1, datetime('now', ?2))`).bind(id, `-${age} days`);
  await env.DB.batch([
    job("old-alert", alerts!, 50, false), job("new-alert", alerts!, 5, false), job("board", 9, 200, false),
    job("closed", 9, 200, true), job("sent", 9, 200, true), resume("board", 100), resume("closed", 100), resume("sent", 100), resume("1", 5),
    env.DB.prepare("INSERT INTO applications (id, job_id, resume_id) VALUES ('a', 'sent', 'rsent')"),
  ]);
  await cleanUp(env);
  const list = async (sql: string) => (await env.DB.prepare(sql).all<{ id: string }>()).results.map((row) => row.id);
  expect(await list("SELECT id FROM discovered_jobs WHERE closed_at IS NOT NULL ORDER BY id")).toEqual(["closed", "old-alert", "sent"]);
  expect(await list("SELECT id FROM resume_versions ORDER BY id")).toEqual(["r1", "rboard", "rsent"]);
});

describe("settings", () => {
  const current = async () => {
    const { paused, choices, ...settings } = (await owner("GET", "/settings")).body;
    return settings;
  };

  it("saves valid settings and refuses bad ones", async () => {
    const good = { ...(await current()), tracks: ["Data Analyst"], ctcMinLpa: 5, ctcMaxLpa: 7, noticeDays: 30, allowInternships: true };
    expect((await owner("PUT", "/settings", good)).status).toBe(204);
    expect(await current()).toEqual(good);
    const { preferences } = await (await agent("/matching/context", {})).json<any>();
    expect(preferences).toMatchObject({ tracks: ["Data Analyst"], allowInternships: true, noticeDays: 30 });
    for (const bad of [{ tracks: [] }, { locations: ["Paris"] }, { ctcMinLpa: 9 }, { noticeDays: -1 }, { shortlistScore: 80 },
      { weights: { ...good.weights, skills: 0 } }, { weights: { skills: 5 } }, { exclusions: [""] }]) {
      expect((await owner("PUT", "/settings", { ...good, ...bad })).status).toBe(400);
    }
    expect((await owner("PUT", "/settings")).status).toBe(400);
  });

  it("pauses everything at once, and keeps settings", async () => {
    await owner("PUT", "/settings", { ...(await current()), noticeDays: 45 });
    expect((await owner("PUT", "/settings/pause", { paused: true })).status).toBe(204);
    expect((await owner("GET", "/settings")).body).toMatchObject({ paused: true, noticeDays: 45 });
    expect(await (await agent("/tasks/start", { runKey: "x", kind: "match" })).json()).toMatchObject({ claimed: false });
    expect((await agent("/matching/jobs", { version: "v" })).status).toBe(423);
    expect((await agent("/sources/9/jobs", { jobs: [] })).status).toBe(423);
    expect((await agent("/tasks/finish", { runKey: "x", ok: false, result: {}, error: "paused" })).status).toBe(200);
    await owner("PUT", "/settings", { ...(await current()), noticeDays: 60 });
    expect((await owner("GET", "/settings")).body.paused).toBe(true);
    await owner("PUT", "/settings/pause", { paused: false });
    expect((await agent("/matching/jobs", { version: "v" })).status).toBe(200);
  });

  it("can pause before any settings exist", async () => {
    await owner("PUT", "/settings/pause", { paused: true });
    expect((await owner("GET", "/overview")).body.paused).toBe(true);
  });
});

describe("the owner's data", () => {
  it("exports every table except secrets", async () => {
    const { body: tables } = await owner("GET", "/data");
    expect(tables).not.toContain("sessions");
    for (const table of tables) expect((await owner("GET", `/data/${table}`)).status).toBe(200);
    expect((await owner("GET", "/data/discovered_jobs")).body).toMatchObject({ next: null, rows: [{ id: "1" }, { id: "2" }, { id: "3" }] });
    for (const table of ["sessions", "oauth_tokens", "sqlite_master"]) expect((await owner("GET", `/data/${table}`)).status).toBe(404);
  });

  it("deletes everything, only when confirmed", async () => {
    await owner("POST", "/applications", { jobId: "1", appliedOn: "2026-12-20" });
    expect((await owner("POST", "/data/delete", { confirm: "yes" })).status).toBe(400);
    expect(await count("discovered_jobs")).toBe(3);
    expect((await owner("POST", "/data/delete", { confirm: "DELETE" })).status).toBe(204);
    for (const table of ["candidate_profile", "discovered_jobs", "applications", "sessions"]) expect(await count(table)).toBe(0);
    expect(await env.DB.prepare("SELECT action FROM audit_logs").all().then((r) => r.results)).toEqual([{ action: "data_deleted" }]);
    expect((await owner("GET", "/overview")).status).toBe(401);
  });
});
