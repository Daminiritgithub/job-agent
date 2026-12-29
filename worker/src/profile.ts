import { Hono } from "hono";
import { audit } from "./audit";
import type { Env } from "./types";

interface Fact {
  id: string;
  section: string;
  text: string;
  evidence: string;
  /** Present while the owner still has to check this fact. */
  question?: string;
}

interface ProfileFile {
  fullName: string;
  sourceFile: string;
  contact: Record<string, string>;
  facts: Fact[];
}

interface ProfileRow {
  full_name: string;
  source_file: string;
  contact_json: string;
  facts_json: string;
  confirmed_at: string | null;
}

const MAX_BYTES = 200_000;

export const profile = new Hono<{ Bindings: Env }>();

profile.get("/", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT full_name, source_file, contact_json, facts_json, confirmed_at FROM candidate_profile WHERE id = 1",
  ).first<ProfileRow>();
  if (!row) return c.json(null);
  return c.json({
    fullName: row.full_name,
    sourceFile: row.source_file,
    contact: JSON.parse(row.contact_json),
    facts: JSON.parse(row.facts_json),
    confirmedAt: row.confirmed_at,
  });
});

profile.put("/", async (c) => {
  const body = await c.req.text();
  if (body.length > MAX_BYTES) return c.json({ error: "This file is too large." }, 413);
  const file = parseProfile(body);
  if (!file) return c.json({ error: "This isn't a valid profile file." }, 400);

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO candidate_profile (id, full_name, contact_json, facts_json, source_file, source_sha256)
       VALUES (1, ?, ?, ?, ?, ?)`,
    ).bind(file.fullName, JSON.stringify(file.contact), JSON.stringify(file.facts), file.sourceFile, hash),
    audit(c.env.DB, "damini", "profile_imported", { facts: file.facts.length }),
  ]);
  return c.body(null, 204);
});

/** Saves the owner's answer for one fact. Any change means the profile must be confirmed again. */
profile.patch("/facts/:id", async (c) => {
  const id = c.req.param("id");
  const { text } = await c.req.json<{ text?: unknown }>().catch(() => ({ text: undefined }));
  if (typeof text !== "string" || !text.trim() || text.length > 1000) {
    return c.json({ error: "Enter between 1 and 1,000 characters." }, 400);
  }
  const index = await c.env.DB.prepare(
    `SELECT fact.key AS position FROM candidate_profile, json_each(facts_json) AS fact
     WHERE json_extract(fact.value, '$.id') = ?`,
  ).bind(id).first<number>("position");
  if (index === null) return c.json({ error: "Not found." }, 404);

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE candidate_profile
       SET facts_json = json_remove(json_set(facts_json, ?1 || '.text', ?2), ?1 || '.question'),
           confirmed_at = NULL, updated_at = datetime('now')`,
    ).bind(`$[${index}]`, text.trim()),
    audit(c.env.DB, "damini", "fact_checked", { id }),
  ]);
  return c.body(null, 204);
});

profile.post("/confirm", async (c) => {
  const { meta } = await c.env.DB.prepare(
    `UPDATE candidate_profile SET confirmed_at = datetime('now')
     WHERE NOT EXISTS (SELECT 1 FROM json_each(facts_json) WHERE json_extract(value, '$.question') IS NOT NULL)`,
  ).run();
  if (meta.changes === 0) return c.json({ error: "Answer every question first." }, 409);
  await audit(c.env.DB, "damini", "profile_confirmed").run();
  return c.body(null, 204);
});

function parseProfile(body: string): ProfileFile | null {
  try {
    const file = JSON.parse(body) as ProfileFile;
    const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
    const valid =
      text(file.fullName) &&
      text(file.sourceFile) &&
      typeof file.contact === "object" && file.contact !== null &&
      Object.values(file.contact).every(text) &&
      Array.isArray(file.facts) && file.facts.length > 0 &&
      file.facts.every((f) =>
        text(f.id) && text(f.section) && text(f.text) && text(f.evidence) &&
        (f.question === undefined || text(f.question))) &&
      new Set(file.facts.map((f) => f.id)).size === file.facts.length;
    return valid ? file : null;
  } catch {
    return null;
  }
}
