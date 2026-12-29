import { env as testEnv } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import app from "../src/index";
import { resumeAgent } from "../src/resumes";
import type { Env } from "../src/types";

const env = testEnv as unknown as Env;
const HASH = "b".repeat(64);

const agent = (path: string, data: object) => resumeAgent.request(path, { method: "POST", body: JSON.stringify(data) }, env);
const owner = (path: string, cookie = "__Host-session=t") => app.request(`https://agent.test/api/resumes${path}`, { headers: { cookie } }, env);
const resume = (changes: object = {}) => ({
  jobId: "1", template: "analytics", contentVersion: HASH, factsUsed: ["a"], missingSkills: ["R"],
  files: [["pdf", "%PDF-1.4 é"], ["docx", "PK\x03\x04a"], ["cover_letter", "PK\x03\x04b"]]
    .map(([kind, text]) => ({ kind, content: btoa(text!), sha256: HASH })), ...changes,
});

beforeEach(async () => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("t"));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const job = (id: string, decision: string, fit: number | null) => [
    env.DB.prepare(`INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, company, title, description, apply_url)
                    VALUES (?1, 9, ?1, ?1, 'A "B" Ltd', 'Data/Analyst', 'SQL', 'https://example.com')`).bind(id),
    env.DB.prepare(`INSERT INTO job_matches (job_id, score, decision, breakdown_json, reasons_json, engine_version)
                    VALUES (?, 75, ?, '{}', '{}', 'v')`).bind(id, decision),
    ...(fit === null ? [] : [env.DB.prepare("INSERT INTO job_feedback (job_id, good_fit) VALUES (?, ?)").bind(id, fit)]),
  ];
  await env.DB.batch([
    ...["resume_files", "resume_versions", "job_feedback", "job_matches", "discovered_jobs", "candidate_profile"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(hash),
    env.DB.prepare(`INSERT INTO candidate_profile (id, full_name, contact_json, facts_json, source_file, source_sha256, confirmed_at)
                    VALUES (1, 'Asha Rao', '{}', '[{"id":"a"}]', 'cv.pdf', 'x', datetime('now'))`),
    ...job("1", "shortlist", null), ...job("2", "priority", 0), ...job("3", "reject", 1), ...job("4", "reject", null),
  ]);
});

it("offers good matches and jobs the owner likes, not ones they turned down", async () => {
  const { jobs } = await (await agent("/resumes/jobs", {})).json<any>();
  expect(jobs.map((job: any) => job.id)).toEqual(["1", "3"]);
});

it("saves versions and shows the newest", async () => {
  expect((await agent("/resumes", resume())).status).toBe(201);
  await agent("/resumes", resume({ contentVersion: "c".repeat(64) }));
  const list = await (await owner("")).json<any>();
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ version: 2, missing: ["R"], closed: false, score: 75 });
  const { jobs } = await (await agent("/resumes/jobs", {})).json<any>();
  expect(jobs.find((job: any) => job.id === "1").contentVersion).toBe("c".repeat(64));
});

it("gives files to the owner only, with a safe name", async () => {
  const { id } = await (await agent("/resumes", resume())).json<any>();
  expect((await owner(`/${id}/pdf`, "")).status).toBe(401);
  const pdf = await owner(`/${id}/pdf`);
  expect(pdf.headers.get("content-type")).toBe("application/pdf");
  expect(pdf.headers.get("cache-control")).toBe("no-store");
  expect(pdf.headers.get("content-disposition")).toBe('inline; filename="Asha_Rao_Resume_A_B_Ltd_Data_Analyst.pdf"');
  expect([...new Uint8Array(await pdf.arrayBuffer())].at(-1)).toBe(0xe9);
  expect((await owner(`/${id}/cover_letter`)).headers.get("content-disposition")).toMatch(/^attachment; .*Cover_Letter.*docx"$/);
  expect((await owner(`/${id}/exe`)).status).toBe(404);
  expect((await owner("/none/pdf")).status).toBe(404);
});

it("rejects incomplete resumes", async () => {
  const files = resume().files;
  for (const bad of [{ template: "x" }, { factsUsed: [] }, { files: files.slice(1) }, { files: [files[1], files[1], files[2]] },
    { files: [{ ...files[0], content: btoa("<html>") }, files[1], files[2]] }]) {
    expect((await agent("/resumes", resume(bad))).status).toBe(400);
  }
});

it("saves nothing without a confirmed profile", async () => {
  await env.DB.prepare("UPDATE candidate_profile SET confirmed_at = NULL").run();
  expect((await agent("/resumes/profile", {})).status).toBe(409);
  expect((await agent("/resumes", resume())).status).toBe(500);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM resume_files").first("n")).toBe(0);
});
