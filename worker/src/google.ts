import { GMAIL_SCOPES } from "./gmail";
import type { Env } from "./types";

export interface LoginAttempt {
  state: string;
  nonce: string;
  verifier: string;
  /** Set when the owner is connecting Gmail, not signing in. */
  gmail?: boolean;
}

export interface Approval {
  email: string;
  scope: string;
  refreshToken: string | null;
}

interface IdToken {
  iss: string;
  aud: string;
  exp: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
}

export const redirectUri = (env: Env) => `${env.APP_ORIGIN}/api/auth/callback`;

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function loginUrl(env: Env, attempt: LoginAttempt): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(attempt.verifier));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(env),
    response_type: "code",
    scope: ["openid", "email", ...(attempt.gmail ? GMAIL_SCOPES : [])].join(" "),
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: "S256",
    // Google gives a lasting key only for offline access, and only after asking again.
    ...(attempt.gmail ? { access_type: "offline", prompt: "consent select_account" } : { prompt: "select_account" }),
  }).toString();
  return url.toString();
}

/** Returns what the owner approved, or null if anything about the login is wrong. */
export async function readApproval(env: Env, code: string, attempt: LoginAttempt): Promise<Approval | null> {
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: redirectUri(env),
      grant_type: "authorization_code",
      code_verifier: attempt.verifier,
    }),
  });
  if (!response.ok) return null;

  const { id_token, refresh_token, scope } = await response.json<{ id_token?: string; refresh_token?: string; scope?: string }>();
  // The token comes straight from Google over HTTPS, so OpenID Connect lets us skip the
  // signature check. The claims below still have to match this app and this login.
  const token = decode(id_token);
  const valid =
    token !== null &&
    ["https://accounts.google.com", "accounts.google.com"].includes(token.iss) &&
    token.aud === env.GOOGLE_CLIENT_ID &&
    token.exp * 1000 > Date.now() &&
    token.nonce === attempt.nonce &&
    token.email_verified === true;
  return valid && token.email ? { email: token.email, scope: scope ?? "", refreshToken: refresh_token ?? null } : null;
}

function decode(jwt?: string): IdToken | null {
  try {
    const payload = jwt!.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}
