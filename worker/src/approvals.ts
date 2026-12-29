import { Hono } from "hono";
import { isPastDay, readBody } from "./applications";
import { audit } from "./audit";
import { currentEmployer, kindOf, readGreenhouse, suggest, type Facts, type Question } from "./questions";
import type { Env } from "./types";

/**
 * Prepare, answer, approve, submit. Only the signed-in owner can use these steps, and the app never submits anything itself.
 * Database triggers enforce the order too, so a mistake here can't skip an approval.
 */
export const approvals = new Hono<{ Bindings: Env }>();

const WAITING = "('prepared', 'awaiting_approval', 'approved')";
const MAX_ANSWER = 5000;
const MAX_QUESTIONS = 100;

/** Applications that are not submitted yet, with their questions. */
approvals.get("/approvals", async (c) => {
  const [applications, questions, profile] = await c.env.DB.batch<any>([
    c.env.DB.prepare(
      `SELECT a.id, a.status, a.resume_id AS resumeId, j.company, j.title, j.location, j.apply_url AS url,
              j.closed_at IS NOT NULL AS closed, s.kind = 'greenhouse' AS hasForm
       FROM applications a JOIN discovered_jobs j ON j.id = a.job_id JOIN job_sources s ON s.id = j.source_id
       WHERE a.status IN ${WAITING} AND a.applied_at IS NULL ORDER BY a.created_at DESC`,
    ),
    c.env.DB.prepare(
      `SELECT q.id, q.application_id AS applicationId, q.kind, q.question, q.required, q.choices_json AS choices, q.multiple,
              q.from_listing AS fromListing, q.suggested_answer AS suggestedAnswer, q.answer, q.status
       FROM approval_queue q JOIN applications a ON a.id = q.application_id
       WHERE q.kind <> 'submit' AND a.status IN ${WAITING} AND a.applied_at IS NULL ORDER BY q.rowid`,
    ),
    c.env.DB.prepare("SELECT full_name AS name, contact_json AS contact FROM candidate_profile WHERE id = 1 AND confirmed_at IS NOT NULL"),
  ]);
  const person = profile!.results[0];
  const contact = person ? JSON.parse(person.contact) : {};
  return c.json({
    details: person ? Object.entries({
      "Full name": person.name, Email: contact.email, Phone: contact.phone, LinkedIn: contact.linkedin, GitHub: contact.github, Portfolio: contact.portfolio,
    }).flatMap(([label, value]) => (typeof value === "string" && value ? [{ label, value }] : [])) : [],
    applications: applications!.results.map((application) => ({
      ...application, closed: application.closed === 1, hasForm: application.hasForm === 1,
      questions: questions!.results.filter((question) => question.applicationId === application.id).map(({ applicationId, ...question }) => ({
        ...question, required: question.required === 1, multiple: question.multiple === 1, fromListing: question.fromListing === 1,
        choices: question.choices && JSON.parse(question.choices),
      })),
    })),
  });
});

approvals.post("/approvals", async (c) => {
  const { jobId } = await readBody(c.req);
  const job = typeof jobId === "string" ? await c.env.DB.prepare(
    `SELECT j.id, j.company, j.title, j.external_id AS externalId, j.closed_at AS closedAt, j.duplicate_of AS original, s.kind,
            json_extract(s.config_json, '$.board') AS board,
            EXISTS (SELECT 1 FROM applications WHERE job_id = j.id) AS applied,
            (SELECT id FROM resume_versions WHERE job_id = j.id ORDER BY version DESC LIMIT 1) AS resumeId,
            (SELECT received_at FROM recruiter_messages WHERE category <> 'other'
               AND instr(lower(subject || ' ' || COALESCE(snippet, '')), lower(j.company)) > 0
               AND instr(lower(subject || ' ' || COALESCE(snippet, '')), lower(j.title)) > 0 LIMIT 1) AS emailedAt
     FROM discovered_jobs j JOIN job_sources s ON s.id = j.source_id WHERE j.id = ?`,
  ).bind(jobId).first<any>() : null;
  if (!job) return c.json({ error: "Not found." }, 404);
  if (job.applied || job.original) return c.json({ error: "You already have an application for this job." }, 409);
  if (job.closedAt) return c.json({ error: "This job is no longer listed." }, 409);
  if (job.emailedAt) {
    return c.json({ error: `An email from ${job.company} on ${showDay(job.emailedAt)} is about this job, so you may have applied already. If you did, click "I applied" instead.` }, 409);
  }
  if (!job.resumeId) return c.json({ error: "This job has no resume yet. Resumes are made after each search for jobs that score 70 or more." }, 409);

  let questions: Question[] = [];
  if (job.kind === "greenhouse") {
    const form = await readForm(job.board, job.externalId);
    if (form === "closed") return c.json({ error: "This job is no longer listed." }, 409);
    if (!form) return c.json({ error: "Couldn't read this job's application form. Please try again." }, 502);
    questions = form.slice(0, MAX_QUESTIONS);
  }
  const id = crypto.randomUUID();
  const facts = await loadFacts(c.env);
  const earlier = await earlierAnswers(c.env, questions);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO applications (id, job_id, resume_id, status) VALUES (?, ?, ?, 'awaiting_approval')").bind(id, job.id, job.resumeId),
    c.env.DB.prepare("INSERT INTO approval_queue (id, application_id, kind, question) VALUES (?, ?, 'submit', 'Submit this application?')").bind(crypto.randomUUID(), id),
    ...questions.map((question) => addQuestion(c.env, id, question, suggest(question, facts, earlier.get(question.text) ?? null), true)),
    audit(c.env.DB, "damini", "application_prepared", { id, jobId: job.id, questions: questions.length }),
  ]);
  return c.json({ id }, 201);
});

/** For forms that can't be read ahead of time, the owner types in the question. */
approvals.post("/approvals/:id/questions", async (c) => {
  const text = String((await readBody(c.req)).question ?? "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 1000) return c.json({ error: "Enter the question, up to 1,000 characters." }, 400);
  const id = c.req.param("id");
  if (!(await isWaiting(c.env, id))) return c.json({ error: "Not found." }, 404);
  const existing = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(question = ?), 0) AS same FROM approval_queue WHERE application_id = ?",
  ).bind(text, id).first<{ n: number; same: number }>();
  if (existing!.same) return c.json({ error: "This question is already in the list." }, 409);
  if (existing!.n > MAX_QUESTIONS) return c.json({ error: "This application has too many questions." }, 400);
  const question: Question = { kind: kindOf(text), text, required: true, choices: null, multiple: false };
  const earlier = await earlierAnswers(c.env, [question]);
  await addQuestion(c.env, id, question, suggest(question, await loadFacts(c.env), earlier.get(text) ?? null), false).run();
  return c.json({}, 201);
});

/** Approves one answer. An optional question can be left blank. */
approvals.put("/approvals/questions/:id", async (c) => {
  const { answer } = await readBody(c.req);
  const question = await c.env.DB.prepare(
    `SELECT q.required, q.choices_json AS choices, q.multiple FROM approval_queue q JOIN applications a ON a.id = q.application_id
     WHERE q.id = ? AND q.kind <> 'submit' AND a.status IN ${WAITING} AND a.applied_at IS NULL`,
  ).bind(c.req.param("id")).first<{ required: number; choices: string | null; multiple: number }>();
  if (!question) return c.json({ error: "Not found." }, 404);
  const value = typeof answer === "string" ? answer.trim() : "";
  if (!value && question.required) return c.json({ error: "This question needs an answer." }, 400);
  if (value.length > MAX_ANSWER) return c.json({ error: "Keep the answer under 5,000 characters." }, 400);
  if (value && question.choices) {
    const choices: string[] = JSON.parse(question.choices);
    const parts = question.multiple ? value.split("\n") : [value];
    if (!parts.every((part) => choices.includes(part))) return c.json({ error: "Choose one of the listed answers." }, 400);
  }
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE approval_queue SET answer = ?, status = 'approved', decided_at = datetime('now') WHERE id = ?").bind(value || null, c.req.param("id")),
    audit(c.env.DB, "damini", "answer_approved", { id: c.req.param("id") }),       // the answer itself is not logged
  ]);
  return c.body(null, 204);
});

/** Only questions the owner typed in can be removed, and only before the final approval. */
approvals.delete("/approvals/questions/:id", async (c) => {
  const { meta } = await c.env.DB.prepare(
    `DELETE FROM approval_queue WHERE id = ? AND from_listing = 0 AND kind <> 'submit'
       AND application_id IN (SELECT id FROM applications WHERE status = 'awaiting_approval')`,
  ).bind(c.req.param("id")).run();
  return meta.changes ? c.body(null, 204) : c.json({ error: "Not found." }, 404);
});

/** The final yes. */
approvals.post("/approvals/:id/approve", async (c) => {
  const id = c.req.param("id");
  if (!(await isWaiting(c.env, id))) return c.json({ error: "Not found." }, 404);
  const open = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM approval_queue WHERE application_id = ? AND kind <> 'submit' AND status <> 'approved'")
    .bind(id).first<number>("n");
  if (open) return c.json({ error: open === 1 ? "1 question still needs your answer." : `${open} questions still need your answer.` }, 409);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE approval_queue SET status = 'approved', answer = 'yes', decided_at = datetime('now') WHERE application_id = ? AND kind = 'submit'").bind(id),
    c.env.DB.prepare("UPDATE applications SET status = 'approved', updated_at = datetime('now') WHERE id = ?").bind(id),
    audit(c.env.DB, "damini", "application_approved", { id }),
  ]);
  return c.body(null, 204);
});

/** Records that the owner sent the approved application on the company's site. */
approvals.post("/approvals/:id/submitted", async (c) => {
  const id = c.req.param("id");
  const { appliedOn } = await readBody(c.req);
  if (!isPastDay(appliedOn)) return c.json({ error: "Enter the date you applied. It can't be in the future." }, 400);
  const status = await c.env.DB.prepare(`SELECT status FROM applications WHERE id = ? AND status IN ${WAITING} AND applied_at IS NULL`).bind(id).first<string>("status");
  if (!status) return c.json({ error: "Not found." }, 404);
  if (status !== "approved") return c.json({ error: "Approve this application first." }, 409);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE applications SET status = 'submitted', method = 'manual', applied_at = ?, updated_at = datetime('now') WHERE id = ?").bind(appliedOn, id),
    audit(c.env.DB, "damini", "application_recorded", { id }),
  ]);
  return c.body(null, 204);
});

async function readForm(board: string, job: string): Promise<Question[] | "closed" | null> {
  try {
    const response = await fetch(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${encodeURIComponent(job)}?questions=true`,
      { signal: AbortSignal.timeout(10_000) },
    );
    if (response.status === 404) return "closed";
    const listing = response.ok ? await response.json<any>() : null;
    return Array.isArray(listing?.questions) ? readGreenhouse(listing) : null;
  } catch {
    return null;
  }
}

const addQuestion = (env: Env, applicationId: string, question: Question, suggestion: string | null, fromListing: boolean) =>
  env.DB.prepare(
    `INSERT INTO approval_queue (id, application_id, kind, question, suggested_answer, required, choices_json, multiple, from_listing)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(crypto.randomUUID(), applicationId, question.kind, question.text, suggestion, Number(question.required),
    question.choices && JSON.stringify(question.choices), Number(question.multiple), Number(fromListing));

const isWaiting = async (env: Env, id: string) =>
  (await env.DB.prepare(`SELECT 1 FROM applications WHERE id = ? AND status IN ${WAITING} AND applied_at IS NULL`).bind(id).first()) !== null;

async function loadFacts(env: Env): Promise<Facts> {
  const [profile, preferences] = await env.DB.batch<any>([
    env.DB.prepare("SELECT facts_json FROM candidate_profile WHERE id = 1 AND confirmed_at IS NOT NULL"),
    env.DB.prepare("SELECT ctc_min_lpa, ctc_max_lpa, notice_days FROM career_preferences WHERE id = 1"),
  ]);
  const saved = preferences!.results[0];
  return {
    ctcMinLpa: saved?.ctc_min_lpa ?? null, ctcMaxLpa: saved?.ctc_max_lpa ?? null, noticeDays: saved?.notice_days ?? null,
    employer: profile!.results[0] ? currentEmployer(JSON.parse(profile!.results[0].facts_json)) : null,
  };
}

/** What the owner last answered to the same question. */
async function earlierAnswers(env: Env, questions: Question[]): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare(
    `SELECT question, answer FROM approval_queue
     WHERE status = 'approved' AND answer IS NOT NULL AND kind <> 'submit' AND question IN (SELECT value FROM json_each(?)) ORDER BY decided_at`,
  ).bind(JSON.stringify(questions.map((question) => question.text))).all<{ question: string; answer: string }>();
  return new Map(results.map((row) => [row.question, row.answer]));
}

const showDay = (value: string) => new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
