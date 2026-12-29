import { env as testEnv } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import { matching } from "../src/matching";
import type { Env } from "../src/types";

const env = testEnv as unknown as Env;
const PRINT = "a".repeat(64);

// agent.test.ts covers signatures, so these calls go straight to the handlers.
async function agent(path: string, data: object) {
  const response = await matching.request(path, { method: "POST", body: JSON.stringify(data) }, env);
  return { status: response.status, ...(await response.json<any>()) };
}
async function owner(method: string, path = "", data?: object) {
  const response = await app.request(`https://agent.test/api/jobs${path}`, {
    method, body: data && JSON.stringify(data), headers: { cookie: "__Host-session=t", origin: env.APP_ORIGIN },
  }, env);
  return { status: response.status, body: response.status === 204 ? null : await response.json<any>() };
}
const addBoardJob = (id: string, fingerprint = id) => env.DB.prepare(
  `INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, company, title, description, location, apply_url)
   VALUES (?1, 9, ?1, ?2, 'Paytm', 'Data Analyst', 'SQL', 'Noida', 'https://example.com/' || ?1)`).bind(id, fingerprint).run();
const match = (jobId: string, changes: object = {}) => ({
  jobId, track: "Data Analyst", score: 85, decision: "priority", breakdown: {},
  reasons: [{ fit: "good", text: "You know SQL.", part: "Skills" }], missing: ["R"], ...changes,
});
const pasted = { company: "Acme", title: "AI Engineer", location: "Pune", url: "https://acme.test/1", description: "Python" };
const pending = async (version = "v1") => (await agent("/matching/jobs", { version })).jobs.map((job: any) => job.id);

beforeEach(async () => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("t"));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.batch([
    ...["job_feedback", "job_matches", "discovered_jobs", "candidate_profile", "career_preferences"].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
    env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(hash),
  ]);
});

describe("scoring", () => {
  it("shares facts only from a confirmed profile", async () => {
    await env.DB.prepare(`INSERT INTO candidate_profile (id, full_name, contact_json, facts_json, source_file, source_sha256)
                          VALUES (1, 'Asha Rao', '{"phone":"123"}', '[{"id":"a"}]', 'cv.pdf', 'x')`).run();
    expect(await agent("/matching/context", {})).toMatchObject({ facts: null, preferences: null });
    await env.DB.prepare("UPDATE candidate_profile SET confirmed_at = datetime('now')").run();
    const context = await agent("/matching/context", {});
    expect(context.facts).toEqual([{ id: "a" }]);
    expect(JSON.stringify(context)).not.toMatch(/Asha|123/);
  });

  it("scores each job once per version, and again after a change", async () => {
    await addBoardJob("1");
    expect(await pending()).toEqual(["1"]);
    expect(await agent("/matches", { version: "v1", matches: [match("1")] })).toMatchObject({ saved: 1 });
    expect(await pending()).toEqual([]);
    expect(await pending("v2")).toEqual(["1"]);
    await env.DB.prepare("UPDATE discovered_jobs SET description = 'SQL and R'").run();
    expect(await pending()).toEqual(["1"]);
  });

  it("rejects bad scores", async () => {
    await addBoardJob("1");
    for (const bad of [{ score: 101 }, { score: null }, { decision: "apply" }, { reasons: [] }]) {
      expect((await agent("/matches", { version: "v1", matches: [match("1", bad)] })).status).toBe(400);
    }
  });

  it("needs a signature", async () => {
    expect((await app.request("https://agent.test/api/agent/matching/context", { method: "POST", body: "{}" }, env)).status).toBe(401);
  });
});

describe("the owner's jobs", () => {
  it("shows the score, reasons and missing skills", async () => {
    await addBoardJob("1");
    await agent("/matches", { version: "v1", matches: [match("1")] });
    expect((await owner("GET")).body.jobs[0]).toMatchObject({
      score: 85, decision: "priority", missing: ["R"], goodFit: null, reasons: [{ fit: "good", text: "You know SQL." }],
    });
  });

  it("adds a pasted job once and checks its fields", async () => {
    expect((await owner("POST", "", pasted)).status).toBe(201);
    expect((await owner("POST", "", pasted)).body.error).toBe("You already have this job: AI Engineer at Acme.");
    for (const bad of [{ url: "javascript:alert(1)" }, { url: "acme" }, { description: " " }, { title: "" }, { description: "x".repeat(20_001) }]) {
      expect((await owner("POST", "", { ...pasted, url: "https://acme.test/2", ...bad })).status).toBe(400);
    }
    const [job] = (await agent("/matching/jobs", { version: "v1" })).jobs;
    expect(job).toMatchObject({ company: "Acme", manual: true, description: "Python" });
  });

  it("links a pasted job to the same job from a board", async () => {
    await addBoardJob("1", PRINT);
    const { id } = (await owner("POST", "", pasted)).body;
    const details = { fingerprint: PRINT, experienceMin: 1, experienceMax: null, riskFlags: [] };
    await agent("/matches", { version: "v1", matches: [match(id, { details })] });
    expect(await env.DB.prepare("SELECT duplicate_of, experience_min FROM discovered_jobs WHERE id = ?").bind(id).first())
      .toEqual({ duplicate_of: "1", experience_min: 1 });
    expect((await owner("GET")).body.jobs.map((job: any) => job.id)).toEqual(["1"]);
  });

  it("saves, changes and clears an opinion", async () => {
    await addBoardJob("1");
    const opinion = async () => (await owner("GET")).body.jobs[0].goodFit;
    expect((await owner("PUT", "/1/feedback", { goodFit: true })).status).toBe(204);
    expect(await opinion()).toBe(true);
    await owner("PUT", "/1/feedback", { goodFit: false });
    expect(await opinion()).toBe(false);
    await owner("PUT", "/1/feedback", { goodFit: null });
    expect(await opinion()).toBeNull();
    expect((await owner("PUT", "/404/feedback", { goodFit: true })).status).toBe(404);
    expect((await owner("PUT", "/1/feedback", { goodFit: "yes" })).status).toBe(400);
  });
});
