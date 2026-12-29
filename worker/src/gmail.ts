import { audit } from "./audit";
import type { Env } from "./types";

/** The only two Gmail permissions this app asks for. */
export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send"];
const API = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const RETRY_MS = 250;
const RECONNECT = "The Gmail connection has ended. Connect Gmail again in Settings.";

export class GmailError extends Error {}

export async function saveGmail(env: Env, refreshToken: string, scopes: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO oauth_tokens (provider, refresh_token_encrypted, scopes) VALUES ('gmail', ?, ?)")
      .bind(await encrypt(env, refreshToken), scopes),
    audit(env.DB, "damini", "gmail_connected"),
  ]);
}

/** Forgets the key here first, so access ends even if Google can't be reached. Returns whether Google confirmed it too. */
export async function disconnectGmail(env: Env): Promise<boolean> {
  const saved = await savedToken(env);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM oauth_tokens"),
    env.DB.prepare("DELETE FROM gmail_queue WHERE status = 'waiting'"),
  ]);
  cached = null;
  if (!saved) return true;
  try {
    return await revoke(await decrypt(env, saved));
  } catch {
    return false;
  }
}

export async function revoke(token: string): Promise<boolean> {
  try {
    return (await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }) })).ok;
  } catch {
    return false;
  }
}

export async function searchGmail(env: Env, query: string): Promise<string[]> {
  const url = `${API}?${new URLSearchParams({ q: query, maxResults: "100", fields: "messages/id" })}`;
  const { messages } = await (await gmail(env, url)).json<{ messages?: { id: string }[] }>();
  return (messages ?? []).map((message) => message.id);
}

export const readGmail = (env: Env, id: string) => gmail(env, `${API}/${encodeURIComponent(id)}?format=full`);

/** The only function that sends email. The receiver is always the owner, so no caller can choose another one. */
export async function emailOwner(env: Env, subject: string, text: string): Promise<void> {
  const mail = [
    `To: ${env.ALLOWED_EMAIL}`,
    `Subject: =?UTF-8?B?${base64(encoder.encode(subject))}?=`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64(encoder.encode(text)).replace(/.{76}/g, "$&\r\n"),
  ].join("\r\n");
  const raw = base64(encoder.encode(mail)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  await gmail(env, `${API}/send`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw }) });
}

async function gmail(env: Env, url: string, init: RequestInit = {}): Promise<Response> {
  const headers = { ...(init.headers as Record<string, string>), Authorization: `Bearer ${await accessToken(env)}` };
  let response = await fetch(url, { ...init, headers });
  // Gmail limits how fast one mailbox is read. Only reading is retried, so an email is never sent twice.
  for (let tries = 1; !init.method && tries < 4 && [403, 429, 500, 503].includes(response.status); tries++) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS * 2 ** tries));
    response = await fetch(url, { ...init, headers });
  }
  if (!response.ok) throw new GmailError(`Gmail answered with error ${response.status}.`);
  return response;
}

// Lives only in memory, for less than an hour, and only while the same saved key is in use.
let cached: { saved: string; token: string; until: number } | null = null;

async function accessToken(env: Env): Promise<string> {
  const saved = await savedToken(env);
  if (!saved) throw new GmailError("Gmail isn't connected.");
  if (cached?.saved === saved && cached.until > Date.now()) return cached.token;

  // Fails if TOKEN_KEY was changed after connecting.
  const refreshToken = await decrypt(env, saved).catch(() => null);
  if (!refreshToken) throw await failed(env, RECONNECT);

  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      grant_type: "refresh_token", refresh_token: refreshToken,
    }),
  });
  if (!response.ok) {
    const { error } = await response.json<{ error?: string }>().catch(() => ({ error: undefined }));
    throw await failed(env, error === "invalid_grant" ? RECONNECT : `Google sign-in answered with error ${response.status}.`);
  }
  const { access_token, expires_in } = await response.json<{ access_token: string; expires_in: number }>();
  cached = { saved, token: access_token, until: Date.now() + (expires_in - 120) * 1000 };
  return access_token;
}

async function failed(env: Env, problem: string): Promise<GmailError> {
  await env.DB.prepare("UPDATE oauth_tokens SET last_error = ?").bind(problem).run();
  return new GmailError(problem);
}

const savedToken = (env: Env) =>
  env.DB.prepare("SELECT refresh_token_encrypted FROM oauth_tokens WHERE provider = 'gmail'").first<string>("refresh_token_encrypted");

const encoder = new TextEncoder();
const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

function tokenKey(env: Env, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const bytes = fromBase64(env.TOKEN_KEY ?? "");
  if (bytes.length !== 32) throw new Error("TOKEN_KEY must be 32 random bytes in base64.");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [use]);
}

async function encrypt(env: Env, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await tokenKey(env, "encrypt"), encoder.encode(text));
  return `${base64(iv)}.${base64(new Uint8Array(data))}`;
}

async function decrypt(env: Env, saved: string): Promise<string> {
  const [iv, data] = saved.split(".").map(fromBase64) as [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await tokenKey(env, "decrypt"), data));
}
