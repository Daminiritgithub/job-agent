import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { audit } from "./audit";
import { GMAIL_SCOPES, revoke, saveGmail } from "./gmail";
import { loginUrl, randomToken, readApproval, type LoginAttempt } from "./google";
import type { Env } from "./types";

const SESSION = "__Host-session";
const ATTEMPT = "__Host-login";
const SESSION_DAYS = 7;
// Lax lets the browser send the cookie when Google redirects back to us.
const cookie = { path: "/", secure: true, httpOnly: true, sameSite: "Lax" } as const;

export const auth = new Hono<{ Bindings: Env }>();

auth.use(async (c, next) => {
  const { success } = await c.env.LOGIN_LIMIT.limit({ key: c.req.header("cf-connecting-ip") ?? "local" });
  if (!success) return c.json({ error: "Too many attempts. Wait a minute and try again." }, 429);
  await next();
});

auth.get("/login", async (c) => {
  return askGoogle(c, {});
});

/** Asks Google for Gmail access. Only the signed-in owner can start or finish this. */
auth.get("/gmail", async (c) => ((await isSignedIn(c)) ? askGoogle(c, { gmail: true }) : c.redirect("/")));

auth.get("/callback", async (c) => {
  const attempt = readAttempt(getCookie(c, ATTEMPT));
  deleteCookie(c, ATTEMPT, cookie);
  const { code, state } = c.req.query();
  if (attempt?.gmail) return c.redirect(`/?gmail=${await connectGmail(c, attempt, code, state)}#settings`);
  if (!attempt || !code || state !== attempt.state) return c.redirect("/?error=failed");

  const approval = await readApproval(c.env, code, attempt);
  if (!approval) return c.redirect("/?error=failed");
  if (!isOwner(c.env, approval.email)) {
    await audit(c.env.DB, "worker", "login_denied").run();
    return c.redirect("/?error=not_allowed");
  }

  const token = randomToken();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')"),
    c.env.DB.prepare("INSERT INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', ?))")
      .bind(await sha256(token), `+${SESSION_DAYS} days`),
    audit(c.env.DB, "damini", "login"),
  ]);
  setCookie(c, SESSION, token, { ...cookie, maxAge: SESSION_DAYS * 86400 });
  return c.redirect("/");
});

auth.post("/logout", async (c) => {
  const token = getCookie(c, SESSION);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE token_sha256 = ?").bind(await sha256(token)).run();
  deleteCookie(c, SESSION, cookie);
  return c.body(null, 204);
});

export const requireSession = createMiddleware<{ Bindings: Env }>(async (c, next) => {
  if (!(await isSignedIn(c))) return c.json({ error: "Sign in first." }, 401);
  await next();
});

type AuthContext = Context<{ Bindings: Env }>;

async function isSignedIn(c: AuthContext): Promise<boolean> {
  const token = getCookie(c, SESSION);
  return !!token && !!(await c.env.DB
    .prepare("SELECT 1 FROM sessions WHERE token_sha256 = ? AND expires_at > datetime('now')")
    .bind(await sha256(token)).first());
}

async function askGoogle(c: AuthContext, purpose: { gmail?: true }) {
  const attempt: LoginAttempt = { state: randomToken(), nonce: randomToken(), verifier: randomToken(), ...purpose };
  setCookie(c, ATTEMPT, JSON.stringify(attempt), { ...cookie, maxAge: 600 });
  return c.redirect(await loginUrl(c.env, attempt));
}

async function connectGmail(c: AuthContext, attempt: LoginAttempt, code?: string, state?: string): Promise<string> {
  if (!code || state !== attempt.state || !(await isSignedIn(c))) return "failed";
  const approval = await readApproval(c.env, code, attempt);
  if (!approval?.refreshToken) return "failed";
  const problem = !isOwner(c.env, approval.email) ? "wrong_account"
    : !GMAIL_SCOPES.every((scope) => approval.scope.split(" ").includes(scope)) ? "permissions" : null;
  if (problem) {
    await revoke(approval.refreshToken);
    return problem;
  }
  await saveGmail(c.env, approval.refreshToken, approval.scope);
  return "connected";
}

const isOwner = (env: Env, email: string) => !!env.ALLOWED_EMAIL && email.toLowerCase() === env.ALLOWED_EMAIL.toLowerCase();

function readAttempt(value?: string): LoginAttempt | null {
  try {
    const attempt = JSON.parse(value ?? "null");
    return attempt?.state && attempt.nonce && attempt.verifier ? attempt : null;
  } catch {
    return null;
  }
}

/** Only the hash is stored, so a leaked database cannot be used to sign in. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
