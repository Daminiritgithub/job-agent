import { env as testEnv } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";
import { currentEmployer, kindOf, suggest, type Question } from "../src/questions";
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

const FORM = {
  questions: [
    { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text", values: [] }] },
    { label: "Resume/CV", required: true, fields: [{ name: "resume", type: "input_file", values: [] }] },
    { label: "LinkedIn Profile", required: false, fields: [{ name: "question_1", type: "input_text", values: [] }] },
    { label: "Expected CTC", required: true, fields: [{ name: "question_2", type: "input_text", values: [] }] },
    { label: "Do you agree to the NDA?", required: true, fields: [{ name: "question_3", type: "multi_value_single_select", values: [{ label: "Yes" }, { label: "No" }] }] },
    { label: "Which tools do you use?", required: false, fields: [{ name: "question_4", type: "multi_value_multi_select", values: [{ label: "SQL" }, { label: "Python" }] }] },
  ],
  location_questions: [{ label: "Latitude", required: true, fields: [{ name: "latitude", type: "input_hidden" }] }],
  demographic_questions: { questions: [{ label: "Which group?", required: false, type: "multi_value_single_select", answer_options: [{ id: 1, label: "Prefer not to say" }] }] },
};

let board: () => Response;
const requests: string[] = [];

beforeEach(async () => {
  board = () => Response.json(FORM);
  requests.length = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => { requests.push(String(input)); return board(); });
  const tables = ["recruiter_messages", "approval_queue", "applications", "resume_files", "resume_versions", "job_feedback", "job_matches",
    "discovered_jobs", "career_preferences", "candidate_profile", "audit_logs"];
  const source = (kind: string) => env.DB.prepare("SELECT id FROM job_sources WHERE kind = ? LIMIT 1").bind(kind).first<number>("id");
  const [greenhouse, lever] = [await source("greenhouse"), await source("lever")];
  const job = (id: string, from: number | null, resume = true) => [
    env.DB.prepare(`INSERT INTO discovered_jobs (id, source_id, external_id, fingerprint, company, title, description, apply_url)
                    VALUES (?1, ?2, ?1, ?1, 'Acme', 'Analyst ' || ?1, 'SQL', 'https://example.com')`).bind(id, from),
    ...(resume ? [env.DB.prepare(`INSERT INTO resume_versions (id, job_id, version, template, writer, facts_used_json, missing_skills_json, fact_check_passed)
                                  VALUES ('r' || ?1, ?1, 1, 'analytics', 'template', '[]', '[]', 1)`).bind(id)] : []),
  ];
  await env.DB.batch([
    ...tables.map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
    env.DB.prepare("INSERT OR REPLACE INTO sessions (token_sha256, expires_at) VALUES (?, datetime('now', '+1 hour'))").bind(await sha("t")),
    env.DB.prepare(`INSERT INTO candidate_profile (id, full_name, contact_json, facts_json, source_file, source_sha256, confirmed_at)
                    VALUES (1, 'Asha Rao', '{"email":"asha@example.com"}', '[{"text":"Beta Ltd.: Mar 2024 – Present"}]', 'cv.pdf', 'x', datetime('now'))`),
    env.DB.prepare(`INSERT INTO career_preferences (id, tracks_json, locations_json, exclusions_json, weights_json, ctc_min_lpa, ctc_max_lpa, notice_days)
                    VALUES (1, '[]', '[]', '[]', '{}', 5, 7, 30)`),
    ...job("g1", greenhouse), ...job("g2", greenhouse), ...job("l1", lever), ...job("bare", lever, false),
  ]);
});
afterEach(() => { vi.restoreAllMocks(); });

const prepare = (jobId: string) => owner("POST", "/approvals", { jobId });
const waiting = async () => (await owner("GET", "/approvals")).body.applications;
const answer = (id: string, value: string | null) => owner("PUT", `/approvals/questions/${id}`, { answer: value });
const today = "2026-12-20";

describe("approvals", () => {
  it("collects the form's questions and leaves out details from the profile", async () => {
    expect((await prepare("g1")).status).toBe(201);
    expect(requests).toEqual([expect.stringMatching(/^https:\/\/boards-api\.greenhouse\.io\/v1\/boards\/\w+\/jobs\/g1\?questions=true$/)]);
    const { applications: [application], details } = (await owner("GET", "/approvals")).body;
    expect(application).toMatchObject({ status: "awaiting_approval", resumeId: "rg1", hasForm: true });
    expect(application.questions.map((q: any) => [q.kind, q.question, q.required, q.suggestedAnswer, q.status])).toEqual([
      ["salary", "Expected CTC", true, "₹5–7 LPA, negotiable", "pending"],
      ["legal", "Do you agree to the NDA?", true, null, "pending"],
      ["unknown_question", "Which tools do you use?", false, null, "pending"],
      ["demographic", "Which group?", false, null, "pending"],
    ]);
    expect(details).toEqual([{ label: "Full name", value: "Asha Rao" }, { label: "Email", value: "asha@example.com" }]);
    expect((await prepare("g1")).status).toBe(409);
  });

  it("can't be submitted without every answer and the final yes", async () => {
    const { body: { id } } = await prepare("g1");
    const submit = () => owner("POST", `/approvals/${id}/submitted`, { appliedOn: today });
    const [salary, nda, tools, group] = (await waiting())[0].questions;
    expect((await submit()).status).toBe(409);
    expect((await owner("POST", `/approvals/${id}/approve`)).status).toBe(409);
    expect((await owner("PATCH", `/applications/${id}`, { status: "interview" })).status).toBe(404);
    expect((await owner("POST", "/applications", { jobId: "g1", appliedOn: today })).status).toBe(409);

    expect((await answer(salary.id, " ")).status).toBe(400);
    expect((await answer(nda.id, "Maybe")).status).toBe(400);
    expect((await answer(tools.id, "SQL\nExcel")).status).toBe(400);
    for (const [question, value] of [[salary, "₹6 LPA"], [nda, "Yes"], [tools, "SQL\nPython"], [group, null]]) {
      expect((await owner("POST", `/approvals/${id}/approve`)).status).toBe(409);
      expect((await answer(question.id, value)).status).toBe(204);
    }
    expect((await submit()).status).toBe(409);
    expect((await owner("POST", `/approvals/${id}/approve`)).status).toBe(204);

    expect((await answer(salary.id, "₹10 LPA")).status).toBe(204);           // a changed answer cancels the yes
    expect((await waiting())[0].status).toBe("awaiting_approval");
    expect((await submit()).status).toBe(409);
    await owner("POST", `/approvals/${id}/approve`);
    expect((await owner("POST", `/approvals/${id}/submitted`, { appliedOn: "2099-01-01" })).status).toBe(400);
    expect((await submit()).status).toBe(204);

    expect(await waiting()).toEqual([]);
    expect((await answer(salary.id, "₹11 LPA")).status).toBe(404);           // what was sent stays as it was
    expect((await owner("GET", "/applications")).body).toMatchObject([{ status: "submitted", appliedAt: today, resumeId: "rg1" }]);
    expect(await env.DB.prepare("SELECT group_concat(detail_json) AS t FROM audit_logs").first("t")).not.toContain("LPA");
  });

  it("lets the owner type in questions the form doesn't publish", async () => {
    const { body: { id } } = await prepare("l1");
    expect(requests).toEqual([]);
    const add = (question: string) => owner("POST", `/approvals/${id}/questions`, { question });
    expect((await owner("POST", `/approvals/${id}/approve`)).status).toBe(204);
    expect((await add("What is your notice period?")).status).toBe(201);
    expect((await add("What is your notice period?")).status).toBe(409);
    expect((await add("")).status).toBe(400);
    const [application] = await waiting();
    expect(application).toMatchObject({ status: "awaiting_approval", hasForm: false, questions: [{ suggestedAnswer: "30 days", fromListing: false }] });
    expect((await owner("DELETE", `/approvals/questions/${application.questions[0].id}`)).status).toBe(204);
    expect((await owner("DELETE", `/applications/${id}`)).status).toBe(204);
    expect((await prepare("l1")).status).toBe(201);
  });

  it("suggests an earlier answer, but never for legal questions", async () => {
    await prepare("g1");
    for (const question of (await waiting())[0].questions) await answer(question.id, question.kind === "salary" ? "₹6 LPA" : question.choices[0]);
    await prepare("g2");
    const second = (await waiting()).find((application: any) => application.resumeId === "rg2");
    expect(second.questions.map((q: any) => [q.suggestedAnswer, q.status])).toEqual([["₹6 LPA", "pending"], [null, "pending"], ["SQL", "pending"], ["Prefer not to say", "pending"]]);
    expect((await owner("DELETE", `/approvals/questions/${second.questions[0].id}`)).status).toBe(404);
  });

  it("refuses jobs that are closed, unreadable, without a resume, or already applied to", async () => {
    board = () => new Response("", { status: 404 });
    expect((await prepare("g1")).body.error).toContain("no longer listed");
    board = () => new Response("", { status: 500 });
    expect((await prepare("g1")).status).toBe(502);
    board = () => Response.json({ title: "changed" });
    expect((await prepare("g1")).status).toBe(502);
    expect((await prepare("bare")).body.error).toContain("no resume");
    await env.DB.prepare(`INSERT INTO recruiter_messages (gmail_id, sender, subject, category, received_at)
                          VALUES ('m', 'x', 'Thank you for applying to the ANALYST L1 role at acme', 'confirmation', '2026-12-17T05:34:24+00:00')`).run();
    expect((await prepare("l1")).body.error).toContain("17 December");
    expect(await waiting()).toEqual([]);
  });

  it("gives the scheduled jobs no way to approve", async () => {
    const { body: { id } } = await prepare("l1");
    for (const path of ["/approvals", `/approvals/${id}/approve`, `/approvals/${id}/submitted`]) expect((await agent(path, { appliedOn: today })).status).toBe(403);
  });
});

it("sorts questions by what they ask", () => {
  for (const [text, kind] of [
    ["Current CTC", "salary"], ["Will you require visa sponsorship?", "legal"], ["Have you ever been employed by Acme?", "legal"],
    ["What kind of customers have you worked with?", "unknown_question"], ["Are you open to relocation to Pune?", "relocation"],
    ["Do you identify as transgender?", "demographic"], ["What is your current job title?", "unknown_question"],
  ]) expect([text, kindOf(text!)]).toEqual([text, kind]);
});

it("suggests only what is known", () => {
  const facts = { ctcMinLpa: 5, ctcMaxLpa: 7, noticeDays: 45, employer: "Beta Ltd." };
  const ask = (text: string, choices: string[] | null = null) =>
    suggest({ text, kind: kindOf(text), required: true, choices, multiple: false } as Question, facts, null);
  expect(ask("Name of your current employer?")).toBe("Beta Ltd.");
  expect(ask("Current CTC")).toBeNull();
  expect(ask("Expected salary in USD")).toBeNull();
  expect(ask("Notice period", ["30 days", "60 days"])).toBeNull();
  expect(ask("Are you willing to relocate?")).toBeNull();
  expect(currentEmployer([{ text: "Beta: Mar 2024 – Present" }, { text: "Gamma: Jan 2026 – Present" }])).toBeNull();
});
