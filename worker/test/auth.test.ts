import { env as testEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import type { Env } from "../src/types";

const base = testEnv as unknown as Env;
const ORIGIN = "https://agent.test";
let env: Env;

beforeEach(async () => {
  env = { ...base, LOGIN_LIMIT: { limit: async () => ({ success: true }) } as RateLimit };
  await env.DB.batch([env.DB.prepare("DELETE FROM sessions"), env.DB.prepare("DELETE FROM audit_logs")]);
});
afterEach(() => vi.restoreAllMocks());

const get = (path: string, cookie = "") => app.request(ORIGIN + path, { headers: { cookie } }, env);
const cookieFrom = (r: Response, name: string) =>
  r.headers.getSetCookie().find((c) => c.startsWith(name))?.split(";")[0] ?? "";

async function startLogin() {
  const response = await get("/api/auth/login");
  const google = new URL(response.headers.get("location")!);
  return { google, cookie: cookieFrom(response, "__Host-login"), state: google.searchParams.get("state")! };
}

function googleReturns(claims: object, status = 200) {
  const payload = btoa(JSON.stringify(claims)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ id_token: `header.${payload}.signature` }, { status }));
}

async function finishLogin(claims: object = {}, status = 200) {
  const { google, cookie, state } = await startLogin();
  const google_ = googleReturns({
    iss: "https://accounts.google.com", aud: "client-id", exp: Date.now() / 1000 + 3600,
    nonce: google.searchParams.get("nonce"), email: "owner@example.com", email_verified: true, ...claims,
  }, status);
  const response = await get(`/api/auth/callback?code=abc&state=${state}`, cookie);
  return { response, google, sent: google_.mock.calls[0]?.[1]?.body as URLSearchParams, session: cookieFrom(response, "__Host-session") };
}

describe("signing in", () => {
  it("lets the owner in and keeps them signed in", async () => {
    const { response, session } = await finishLogin();
    expect(response.headers.get("location")).toBe("/");
    const flags = response.headers.getSetCookie().find((c) => c.startsWith("__Host-session"))!;
    for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(flags).toContain(flag);

    const status = await get("/api/status", session);
    expect(status.status).toBe(200);
    expect(await status.json()).toEqual({ jobs: 0, applications: 0 });
  });

  it("proves to Google that the same browser started the login", async () => {
    const { google, sent } = await finishLogin();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sent.get("code_verifier")!));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    expect(google.searchParams.get("code_challenge")).toBe(challenge);
    expect(google.searchParams.get("scope")).toBe("openid email");
  });

  it.each([
    ["another Google account", { email: "stranger@example.com" }, "not_allowed"],
    ["an unverified email", { email_verified: false }, "failed"],
    ["a token made for another app", { aud: "other-app" }, "failed"],
    ["a token from another issuer", { iss: "https://evil.example" }, "failed"],
    ["an expired token", { exp: 1 }, "failed"],
    ["a replayed token", { nonce: "old" }, "failed"],
  ])("refuses %s", async (_name, claims, error) => {
    const { response, session } = await finishLogin(claims);
    expect(response.headers.get("location")).toBe(`/?error=${error}`);
    expect(session).toBe("");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first("n")).toBe(0);
  });

  it("refuses when Google rejects the code", async () => {
    expect((await finishLogin({}, 400)).response.headers.get("location")).toBe("/?error=failed");
  });

  it("refuses a forged state without contacting Google", async () => {
    const { cookie } = await startLogin();
    const fetch = googleReturns({});
    expect((await get("/api/auth/callback?code=abc&state=forged", cookie)).headers.get("location")).toBe("/?error=failed");
    expect((await get("/api/auth/callback?code=abc&state=undefined")).headers.get("location")).toBe("/?error=failed");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets nobody in when no owner is configured", async () => {
    env.ALLOWED_EMAIL = "";
    expect((await finishLogin({ email: "" })).session).toBe("");
    expect((await finishLogin()).session).toBe("");
  });

  it("limits repeated attempts", async () => {
    env.LOGIN_LIMIT = base.LOGIN_LIMIT;
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await get("/api/auth/login")).status);
    expect(codes[0]).toBe(302);
    expect(codes.at(-1)).toBe(429);
  });
});

describe("sessions", () => {
  it("blocks every private route without a session", async () => {
    for (const path of ["/api/status", "/api/anything"]) expect((await get(path)).status).toBe(401);
    expect((await get("/api/status", "__Host-session=guess")).status).toBe(401);
  });

  it("stores only a hash of the session", async () => {
    const { session } = await finishLogin();
    const stored = await env.DB.prepare("SELECT token_sha256 FROM sessions").first<string>("token_sha256");
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(session).not.toContain(stored);
  });

  it("stops working after it expires", async () => {
    const { session } = await finishLogin();
    await env.DB.prepare("UPDATE sessions SET expires_at = datetime('now', '-1 second')").run();
    expect((await get("/api/status", session)).status).toBe(401);
  });

  it("ends on sign out, but only from our own site", async () => {
    const { session } = await finishLogin();
    const logout = (origin?: string) => app.request(`${ORIGIN}/api/auth/logout`,
      { method: "POST", headers: { cookie: session, ...(origin && { origin }) } }, env);
    expect((await logout("https://evil.example")).status).toBe(403);
    expect((await logout()).status).toBe(403);
    expect((await get("/api/status", session)).status).toBe(200);
    expect((await logout(ORIGIN)).status).toBe(204);
    expect((await get("/api/status", session)).status).toBe(401);
  });

  it("records sign-ins and refusals", async () => {
    await finishLogin();
    await finishLogin({ email: "stranger@example.com" });
    const { results } = await env.DB.prepare("SELECT actor, action FROM audit_logs ORDER BY id").all();
    expect(results).toEqual([{ actor: "damini", action: "login" }, { actor: "worker", action: "login_denied" }]);
  });
});
