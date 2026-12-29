import { env as testEnv } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import app from "../src/index";
import type { Env } from "../src/types";

const env = testEnv as unknown as Env;
const file = {
  fullName: "Asha Rao",
  sourceFile: "resume.pdf",
  contact: { email: "asha@example.com" },
  facts: [
    { id: "title", section: "Experience", text: "Analyst, Acme", evidence: "Resume" },
    { id: "cgpa", section: "Education", text: "CGPA: 7.0/10", evidence: "Marksheet", question: "Is this right?" },
  ],
};

const call = (method: string, path: string, body?: unknown, signedIn = true) =>
  app.request(`https://agent.test/api/profile${path}`, {
    method,
    headers: { origin: "https://agent.test", cookie: signedIn ? "__Host-session=test" : "" },
    ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
  }, env);
const saved = async () => (await call("GET", "")).json<any>();

const addResume = () => env.DB.prepare(
  `INSERT INTO resume_versions (id, job_id, version, template, writer, facts_used_json, missing_skills_json, fact_check_passed)
   VALUES ('r', 'j', 1, 'genai', 'template', '[]', '[]', 1)`).run();

beforeEach(async () => {
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("test")))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM resume_versions"),
    env.DB.prepare("DELETE FROM candidate_profile"),
    env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(hash),
    env.DB.prepare("INSERT OR IGNORE INTO job_sources (id, kind, name) VALUES (50, 'manual', 'Pasted')"),
    env.DB.prepare(`INSERT OR IGNORE INTO discovered_jobs (id, source_id, external_id, fingerprint, company, title, apply_url)
                    VALUES ('j', 50, '1', 'profile-test', 'Acme', 'AI Engineer', 'https://example.com')`),
  ]);
});

it("keeps the profile private", async () => {
  for (const [method, path] of [["GET", ""], ["PUT", ""], ["PATCH", "/facts/cgpa"], ["POST", "/confirm"]] as const) {
    expect((await call(method, path, method === "GET" ? undefined : file, false)).status).toBe(401);
  }
});

it("starts empty, then returns what was imported", async () => {
  expect(await saved()).toBeNull();
  expect((await call("PUT", "", file)).status).toBe(204);
  expect(await saved()).toEqual({ ...file, confirmedAt: null });
});

it("cannot be confirmed while a question is open", async () => {
  expect((await call("POST", "/confirm")).status).toBe(409);
  await call("PUT", "", file);
  expect((await call("POST", "/confirm")).status).toBe(409);
  await expect(addResume()).rejects.toThrow("profile not confirmed");
});

it("allows resumes only after every answer is checked", async () => {
  await call("PUT", "", file);
  expect((await call("PATCH", "/facts/cgpa", { text: " CGPA: 7.1/10 " })).status).toBe(204);
  expect((await saved()).facts[1]).toEqual({ id: "cgpa", section: "Education", text: "CGPA: 7.1/10", evidence: "Marksheet" });
  expect((await call("POST", "/confirm")).status).toBe(204);
  expect((await saved()).confirmedAt).not.toBeNull();
  await addResume();
});

it("asks for confirmation again after an edit or a new import", async () => {
  const ready = { ...file, facts: [file.facts[0]] };
  await call("PUT", "", ready);
  await call("POST", "/confirm");
  await call("PATCH", "/facts/title", { text: "Senior Analyst, Acme" });
  expect((await saved()).confirmedAt).toBeNull();
  await call("POST", "/confirm");
  await call("PUT", "", ready);
  expect((await saved()).confirmedAt).toBeNull();
});

it("rejects bad files and answers without changing anything", async () => {
  await call("PUT", "", file);
  const bad = ["not json", "null", "{}", { ...file, facts: [] }, { ...file, contact: null },
    { ...file, facts: [file.facts[0], file.facts[0]] }, { ...file, facts: [{ id: "x" }] }];
  for (const body of bad) expect((await call("PUT", "", body)).status).toBe(400);
  expect((await call("PUT", "", "x".repeat(200_001))).status).toBe(413);
  expect((await call("PATCH", "/facts/cgpa", { text: "  " })).status).toBe(400);
  expect((await call("PATCH", "/facts/cgpa", "broken")).status).toBe(400);
  expect((await call("PATCH", "/facts/missing", { text: "x" })).status).toBe(404);
  expect((await saved()).facts).toEqual(file.facts);
});
