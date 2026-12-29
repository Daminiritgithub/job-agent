import { env as testEnv } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/types";

const env = testEnv as unknown as Env;
const encoder = new TextEncoder();
const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
const PAYTM = "/sources/9";

async function sign(path: string, body: string, { key = "test-agent-key", age = 0 } = {}) {
  const time = String(Math.floor(Date.now() / 1000) - age);
  const once = hex(crypto.getRandomValues(new Uint8Array(16)).buffer as ArrayBuffer);
  const secret = await crypto.subtle.importKey("raw", encoder.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = [`/api/agent${path}`, time, once, await sha(body)].join("\n");
  const signature = hex(await crypto.subtle.sign("HMAC", secret, encoder.encode(message)));
  return { "x-agent-time": time, "x-agent-once": once, "x-agent-signature": signature };
}
const send = (path: string, body: string, headers: Record<string, string>) =>
  app.request(`https://agent.test/api/agent${path}`, { method: "POST", body, headers }, env);
async function post(path: string, data: unknown) {
  const body = JSON.stringify(data);
  const response = await send(path, body, await sign(path, body));
  return { status: response.status, ...(await response.json<any>()) };
}

const job = async (id: string, changes: object = {}) => ({
  externalId: id, fingerprint: await sha(id), title: "Data Engineer", location: "Noida", description: "SQL",
  url: "https://example.com/job", postedAt: "2026-12-20T00:00:00+00:00", employmentType: "Full-time", remote: false,
  experienceMin: 1, experienceMax: 3, salaryMinLpa: null, salaryMaxLpa: null, riskFlags: [], ...changes,
});
const row = (id: string) => env.DB.prepare("SELECT * FROM discovered_jobs WHERE id = ?").bind(`9:${id}`).first<any>();

beforeEach(async () => {
  await env.DB.batch(["applications", "job_feedback", "job_matches", "discovered_jobs", "scheduled_tasks", "career_preferences"]
    .map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe("signed requests", () => {
  const body = JSON.stringify({ seen: [] });

  it("accepts a correct signature once", async () => {
    const headers = await sign(`${PAYTM}/finish`, body);
    expect((await send(`${PAYTM}/finish`, body, headers)).status).toBe(200);
    expect((await send(`${PAYTM}/finish`, body, headers)).status).toBe(401);
  });

  it("refuses anything else", async () => {
    const path = `${PAYTM}/finish`;
    const good = await sign(path, body);
    expect((await send(path, body, {})).status).toBe(401);
    expect((await send(path, body, await sign(path, body, { key: "wrong" }))).status).toBe(401);
    expect((await send(path, body, await sign(path, body, { age: 600 }))).status).toBe(401);
    expect((await send(path, '{"seen":["x"]}', good)).status).toBe(401);
    expect((await send("/sources/8/finish", body, good)).status).toBe(401);
    const noKey = { ...env, AGENT_KEY: "" };
    expect((await app.request(`https://agent.test/api/agent${path}`, { method: "POST", body, headers: good }, noKey)).status).toBe(401);
  });
});

describe("runs", () => {
  const start = (runKey = "discover:1") => post("/tasks/start", { runKey, kind: "discover" });

  it("starts each run only once and lists the boards", async () => {
    const first = await start();
    expect(first.claimed).toBe(true);
    expect(first.sources).toHaveLength(13);
    expect(first.sources).toContainEqual({ id: 9, kind: "lever", name: "Paytm", board: "paytm" });
    expect((await start()).claimed).toBe(false);
    await post("/tasks/finish", { runKey: "discover:1", ok: true, result: {}, error: null });
    expect((await start()).claimed).toBe(false);
  });

  it("retries a failed run, up to three attempts", async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await start()).claimed).toBe(true);
      await post("/tasks/finish", { runKey: "discover:1", ok: false, result: {}, error: "down" });
    }
    expect((await start()).claimed).toBe(false);
  });

  it("picks up a run that crashed", async () => {
    await start();
    await env.DB.prepare("UPDATE scheduled_tasks SET lease_until = datetime('now', '-1 minute')").run();
    expect((await start()).claimed).toBe(true);
  });

  it("does nothing while paused", async () => {
    await env.DB.prepare(`INSERT INTO career_preferences (id, tracks_json, locations_json, exclusions_json, weights_json, notice_days, paused)
                          VALUES (1, '[]', '[]', '[]', '{}', 0, 1)`).run();
    expect(await start()).toMatchObject({ claimed: false, reason: "the agent is paused" });
  });
});

describe("saving jobs", () => {
  const save = async (...jobs: object[]) => post(`${PAYTM}/jobs`, { jobs });

  it("adds a job once, then updates it", async () => {
    expect(await save(await job("1"))).toMatchObject({ added: 1, duplicates: 0 });
    expect(await save(await job("1", { title: "Senior Data Engineer" }))).toMatchObject({ added: 0 });
    expect(await row("1")).toMatchObject({ company: "Paytm", title: "Senior Data Engineer", experience_min: 1 });
  });

  it("links a repeat to the original", async () => {
    const fingerprint = await sha("same");
    expect(await save(await job("1", { fingerprint }), await job("2", { fingerprint }))).toMatchObject({ added: 2, duplicates: 1 });
    expect((await row("2")).duplicate_of).toBe("9:1");
    await save(await job("1", { fingerprint }), await job("2", { fingerprint }));
    expect((await row("1")).duplicate_of).toBeNull();
  });

  it("closes missing jobs and reopens them if they return", async () => {
    await save(await job("1"), await job("2"));
    expect(await post(`${PAYTM}/finish`, { seen: ["1"] })).toMatchObject({ closed: 1 });
    expect((await row("2")).closed_at).not.toBeNull();
    await save(await job("2"));
    expect((await row("2")).closed_at).toBeNull();
  });

  it("keeps jobs open when a board fails", async () => {
    await save(await job("1"));
    await post(`${PAYTM}/finish`, { error: "down" });
    expect((await row("1")).closed_at).toBeNull();
    expect(await env.DB.prepare("SELECT last_error, consecutive_failures FROM job_sources WHERE id = 9").first())
      .toEqual({ last_error: "down", consecutive_failures: 1 });
  });

  it("shows a reopened role, unless you already applied", async () => {
    const fingerprint = await sha("role");
    await save(await job("1", { fingerprint }));
    await post(`${PAYTM}/finish`, { seen: [] });
    await save(await job("2", { fingerprint }));
    expect((await row("2")).duplicate_of).toBeNull();

    await env.DB.prepare("INSERT INTO applications (id, job_id) VALUES ('app', '9:2')").run();
    await post(`${PAYTM}/finish`, { seen: [] });
    await save(await job("3", { fingerprint }));
    expect((await row("3")).duplicate_of).toBe("9:2");
  });

  it("rejects bad data", async () => {
    expect((await save(await job("1", { url: "javascript:alert(1)" }))).status).toBe(400);
    expect((await save(await job("1", { fingerprint: "x" }))).status).toBe(400);
    expect((await post("/sources/999/jobs", { jobs: [] })).status).toBe(404);
  });
});

it("shows open originals to the owner only", async () => {
  const fingerprint = await sha("same");
  await post(`${PAYTM}/jobs`, { jobs: [await job("1", { fingerprint, riskFlags: ["Asks for money"] }), await job("2", { fingerprint }), await job("3")] });
  await post(`${PAYTM}/finish`, { seen: ["1", "2"] });
  const get = (path: string, cookie = "") => app.request(`https://agent.test/api/jobs${path}`, { headers: { cookie } }, env);
  expect((await get("")).status).toBe(401);

  await env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(await sha("t")).run();
  const list = await (await get("", "__Host-session=t")).json<any>();
  expect(list.jobs.map((j: any) => j.id)).toEqual(["9:1"]);
  expect(list.jobs[0]).toMatchObject({ company: "Paytm", riskFlags: ["Asks for money"] });
  expect(list.sources).toHaveLength(13);
  expect(await (await get("/9:1", "__Host-session=t")).json()).toEqual({ description: "SQL" });
  expect((await get("/9:404", "__Host-session=t")).status).toBe(404);
});
