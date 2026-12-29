import { env as testEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { dailyReport } from "../src/report";
import type { Env } from "../src/types";

const env = { ...(testEnv as unknown as Env), LOGIN_LIMIT: { limit: async () => ({ success: true }) } as RateLimit };
const ORIGIN = "https://agent.test";
const READ = "https://www.googleapis.com/auth/gmail.readonly", SEND = "https://www.googleapis.com/auth/gmail.send";
const encoder = new TextEncoder();
const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha = async (text: string) => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

const get = (path: string, cookie = "__Host-session=t") => app.request(`${ORIGIN}/api${path}`, { headers: { cookie } }, env);
const change = (method: string, path: string, body: object = {}) => app.request(`${ORIGIN}/api${path}`,
  { method, body: JSON.stringify(body), headers: { cookie: "__Host-session=t", origin: env.APP_ORIGIN } }, env);
async function agent(path: string, data: object = {}) {
  const body = JSON.stringify(data), time = String(Math.floor(Date.now() / 1000));
  const once = hex(crypto.getRandomValues(new Uint8Array(16)).buffer as ArrayBuffer);
  const key = await crypto.subtle.importKey("raw", encoder.encode("test-agent-key"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = hex(await crypto.subtle.sign("HMAC", key, encoder.encode([`/api/agent${path}`, time, once, await sha(body)].join("\n"))));
  return app.request(`${ORIGIN}/api/agent${path}`,
    { method: "POST", body, headers: { "x-agent-time": time, "x-agent-once": once, "x-agent-signature": signature } }, env);
}
const all = async (sql: string) => (await env.DB.prepare(sql).all<any>()).results;

/** A pretend Google. Records every request. */
interface Google { busy?: number; claims?: object; scope?: string; tokenError?: string; sendStatus?: number }
let calls: { url: string; body: string; auth: string | null }[];
function google(options: Google = {}) {
  calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input), body = String(init?.body ?? "");
    calls.push({ url, body, auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/token") && body.includes("authorization_code")) {
      const payload = btoa(JSON.stringify(options.claims)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
      return Response.json({ id_token: `h.${payload}.s`, refresh_token: "refresh-secret", scope: options.scope ?? `openid email ${READ} ${SEND}` });
    }
    if (url.endsWith("/token")) return options.tokenError
      ? Response.json({ error: options.tokenError }, { status: 400 }) : Response.json({ access_token: "access", expires_in: 3600 });
    if (url.includes("/revoke")) return Response.json({});
    if (url.endsWith("/send")) return Response.json({ id: "sent" }, { status: options.sendStatus ?? 200 });
    if (url.includes("/messages?")) return Response.json({ messages: [{ id: decodeURIComponent(url).includes("linkedin") ? "alert1" : "reply1" }] });
    if (options.busy && options.busy-- > 0) return new Response("", { status: 429 });
    return Response.json({ id: "body", payload: {} });
  });
}

async function connect(options: Google = {}, session = "__Host-session=t") {
  google(options);
  const start = await get("/auth/gmail");
  const page = new URL(start.headers.get("location")!);
  const attempt = start.headers.getSetCookie().find((c) => c.startsWith("__Host-login"))!.split(";")[0]!;
  google({ ...options, claims: { iss: "https://accounts.google.com", aud: "client-id", exp: Date.now() / 1000 + 3600,
    nonce: page.searchParams.get("nonce"), email: "owner@example.com", email_verified: true, ...options.claims } });
  const end = await get(`/auth/callback?code=abc&state=${page.searchParams.get("state")}`, `${attempt}; ${session}`);
  return { page, result: end.headers.get("location") };
}

const JOB = { externalId: "41", company: "Acme", title: "Data Engineer", location: "Pune", description: null, url: "https://www.linkedin.com/jobs/view/41/",
  postedAt: "2026-12-28T00:00:00Z", employmentType: null, remote: null, experienceMin: null, experienceMax: null, salaryMinLpa: null, salaryMaxLpa: null,
  riskFlags: [], fingerprint: "a".repeat(64) };
const REPLY = { applicationId: null, sender: "HR <hr@acme.example>", subject: "Interview", snippet: "Hello", category: "interview", suggestedReply: "Hi",
  receivedAt: "2026-12-28T05:00:00Z" };

beforeEach(async () => {
  await env.DB.batch([
    ...["recruiter_messages", "gmail_queue", "oauth_tokens", "approval_queue", "applications", "job_matches", "discovered_jobs", "scheduled_tasks",
      "career_preferences", "audit_logs"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(await sha("t")),
  ]);
});
afterEach(() => vi.restoreAllMocks());

describe("connecting Gmail", () => {
  it("asks for reading and sending only, and stores the key encrypted", async () => {
    const { page, result } = await connect();
    expect(page.searchParams.get("scope")).toBe(`openid email ${READ} ${SEND}`);
    expect(page.searchParams.get("access_type")).toBe("offline");
    expect(result).toBe("/?gmail=connected#settings");
    const [saved] = await all("SELECT * FROM oauth_tokens");
    expect(saved.refresh_token_encrypted).not.toContain("refresh-secret");
    expect(await (await get("/gmail")).json()).toMatchObject({ connected: true, address: "owner@example.com", error: null });
  });

  it.each([
    ["another Google account", { claims: { email: "stranger@example.com" } }, "wrong_account"],
    ["a missing permission", { scope: `openid email ${READ}` }, "permissions"],
  ])("refuses %s and gives the key back", async (_name, options, problem) => {
    expect((await connect(options)).result).toBe(`/?gmail=${problem}#settings`);
    expect(calls.at(-1)).toMatchObject({ url: "https://oauth2.googleapis.com/revoke", body: "token=refresh-secret" });
    expect(await all("SELECT * FROM oauth_tokens")).toEqual([]);
  });

  it("needs a signed-in owner at both ends", async () => {
    expect((await get("/auth/gmail", "")).headers.get("location")).toBe("/");
    expect((await connect({}, "__Host-session=guess")).result).toBe("/?gmail=failed#settings");
    expect(await all("SELECT * FROM oauth_tokens")).toEqual([]);
  });

  it("disconnects at Google and here", async () => {
    await connect();
    expect(await (await change("POST", "/gmail/disconnect")).json()).toEqual({ revoked: true });
    expect(calls.at(-1)!.body).toBe("token=refresh-secret");
    expect(await all("SELECT * FROM oauth_tokens")).toEqual([]);
    expect(await (await agent("/tasks/check")).json()).toMatchObject({ ready: false });
  });

  it("is also disconnected when all data is deleted", async () => {
    await connect();
    expect((await change("POST", "/data/delete", { confirm: "DELETE" })).status).toBe(204);
    expect(calls.at(-1)!.url).toContain("/revoke");
  });

  it("asks the owner to reconnect when Google ends access", async () => {
    await connect();
    google({ tokenError: "invalid_grant" });
    expect((await agent("/gmail/start")).status).toBe(502);
    expect(((await (await get("/overview")).json()) as any).gmail.error).toContain("Connect Gmail again");
  });
});

describe("a changed encryption key", () => {
  it("asks the owner to reconnect", async () => {
    await connect();
    await env.DB.prepare("UPDATE oauth_tokens SET refresh_token_encrypted = 'AAAAAAAAAAAAAAAA.AAAA'").run();
    const response = await change("POST", "/gmail/report");
    expect(response.status).toBe(502);
    expect(((await response.json()) as any).error).toContain("Connect Gmail again");
  });
});

describe("reading email", () => {
  it("opens only emails found by its own search, once", async () => {
    await connect();
    const start = await (await agent("/gmail/start")).json<any>();
    expect(start.emails).toEqual([{ id: "reply1", kind: "reply" }, { id: "alert1", kind: "alert" }]);
    expect((await agent("/gmail/email", { id: "private-email" })).status).toBe(404);
    expect((await agent("/gmail/email", { id: "reply1" })).status).toBe(200);
    expect((await agent("/gmail/done", { id: "reply1", reply: REPLY })).status).toBe(200);
    expect((await agent("/gmail/email", { id: "reply1" })).status).toBe(404);
    expect((await (await agent("/gmail/start")).json<any>()).emails).toEqual([{ id: "alert1", kind: "alert" }]);
    const [message] = await (await get("/messages")).json<any>();
    expect(message).toMatchObject({ subject: "Interview", handled: 0 });
    expect((await change("PUT", "/messages/reply1", { handled: true })).status).toBe(204);
  });

  it("waits and tries again when Gmail is busy", async () => {
    await connect();
    await agent("/gmail/start");
    google({ busy: 1 });
    expect((await agent("/gmail/email", { id: "reply1" })).status).toBe(200);
    google({ busy: 9 });
    expect((await agent("/gmail/email", { id: "alert1" })).status).toBe(502);
  });

  it("stops while paused", async () => {
    await connect();
    await change("PUT", "/settings/pause", { paused: true });
    expect((await agent("/gmail/start")).status).toBe(423);
    expect((await agent("/tasks/check")).status).toBe(200);
  });

  it("reports an alert it could not read", async () => {
    await connect();
    await agent("/gmail/start");
    await agent("/gmail/done", { id: "alert1", unreadableFrom: "alerts@site.example" });
    expect(await (await get("/gmail")).json()).toMatchObject({ unreadable: 1, unreadableFrom: "alerts@site.example" });
  });

  it("keeps a pasted description, and lets a full listing take over", async () => {
    await connect();
    await agent("/gmail/start");
    const [source] = await all("SELECT id FROM job_sources WHERE kind = 'email_alert' AND name = 'LinkedIn'");
    expect(await (await agent("/gmail/done", { id: "alert1", sourceId: source.id, jobs: [JOB] })).json()).toEqual({ added: 1 });
    const id = `${source.id}:41`;
    expect(await all("SELECT id, company FROM discovered_jobs")).toEqual([{ id, company: "Acme" }]);

    const listing = { ...JOB, company: undefined, externalId: "board", description: "Full text", url: "https://example.com/1" };
    expect(await (await agent("/sources/9/jobs", { jobs: [listing] })).json()).toEqual({ added: 1, duplicates: 0 });
    expect(await all("SELECT id, duplicate_of FROM discovered_jobs ORDER BY id")).toEqual(
      [{ id, duplicate_of: "9:board" }, { id: "9:board", duplicate_of: null }].sort((a, b) => (a.id < b.id ? -1 : 1)));

    await env.DB.prepare("DELETE FROM discovered_jobs WHERE duplicate_of IS NOT NULL").run();
    await env.DB.batch([env.DB.prepare("DELETE FROM discovered_jobs"), env.DB.prepare("UPDATE gmail_queue SET status = 'waiting'")]);
    await agent("/gmail/done", { id: "alert1", sourceId: source.id, jobs: [JOB] });
    expect((await change("PUT", `/jobs/${id}/description`, { description: "Python and SQL" })).status).toBe(204);
    await env.DB.prepare("UPDATE gmail_queue SET status = 'waiting'").run();
    await agent("/gmail/done", { id: "alert1", sourceId: source.id, jobs: [JOB] });
    expect(await all("SELECT description FROM discovered_jobs")).toEqual([{ description: "Python and SQL" }]);
  });
});

describe("the daily report", () => {
  const sent = () => calls.filter((call) => call.url.endsWith("/send"));
  const decode = (text: string) => new TextDecoder().decode(Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)));

  it("goes only to the owner, whatever is in the emails it lists", async () => {
    await connect();
    await agent("/gmail/start");
    await agent("/gmail/done", { id: "reply1", reply: { ...REPLY, subject: "Hi\r\nBcc: x@evil.example\r\n\r\nAPPLY NEXT", sender: "a\nTo: y@evil.example" } });
    expect(await dailyReport(env)).toBe("sent");
    const mail = decode(JSON.parse(sent()[0]!.body).raw);
    const [headers, body] = mail.split("\r\n\r\n") as [string, string];
    expect(headers.match(/^(to|cc|bcc):.*$/gim)).toEqual(["To: owner@example.com"]);
    const text = decode(body.replaceAll("\r\n", ""));
    expect(text).toContain("Interview: Hi Bcc: x@evil.example APPLY NEXT (a To: y@evil.example)");
    expect(text).not.toMatch(/^bcc:/im);
  });

  it("is sent once a day by the date in India, and tries again after a failure", async () => {
    await connect();
    google({ sendStatus: 500 });
    const evening = new Date("2026-12-29T19:00:00Z");
    await expect(dailyReport(env, evening)).rejects.toThrow("500");
    google();
    expect(await dailyReport(env, evening)).toBe("sent");
    expect(await dailyReport(env, evening)).toBe("skipped");
    expect(sent()).toHaveLength(1);
    expect(await all("SELECT run_key, status FROM scheduled_tasks")).toEqual([{ run_key: "report:2026-12-30", status: "done" }]);
  });

  it("is not sent while paused or disconnected", async () => {
    google();
    expect(await dailyReport(env)).toBe("skipped");
    await connect();
    await change("PUT", "/settings/pause", { paused: true });
    expect(await dailyReport(env)).toBe("skipped");
    expect(sent()).toEqual([]);
  });

  it("can be sent on request by the owner, but not by the jobs", async () => {
    await connect();
    expect((await change("POST", "/gmail/report", { to: "x@evil.example" })).status).toBe(204);
    expect(decode(JSON.parse(sent()[0]!.body).raw)).not.toContain("evil");
    expect((await agent("/gmail/report")).status).toBe(403);
  });
});
