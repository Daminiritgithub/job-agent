import { Hono } from "hono";
import { audit } from "./audit";
import type { Env } from "./types";

export const settings = new Hono<{ Bindings: Env }>();

const TRACKS = [
  "Applied AI Engineer", "GenAI Engineer", "ML Engineer", "AI Automation Engineer", "Data Engineer",
  "Analytics Engineer", "Data Analyst", "BI Analyst", "Python Developer", "Software Engineer",
];
const CITIES = ["Gurugram", "Delhi", "Noida", "Bengaluru", "Hyderabad", "Mumbai", "Pune"];
const PARTS = ["skills", "experience", "responsibilities", "projects", "location", "education", "ctc", "notice"];

interface Settings {
  tracks: string[];
  locations: string[];
  exclusions: string[];
  weights: Record<string, number>;
  ctcMinLpa: number | null;
  ctcMaxLpa: number | null;
  noticeDays: number;
  allowInternships: boolean;
  shortlistScore: number;
  priorityScore: number;
}

const DEFAULTS: Settings = {
  tracks: TRACKS, locations: CITIES, exclusions: [],
  weights: { skills: 35, experience: 20, responsibilities: 15, projects: 10, location: 8, education: 5, ctc: 4, notice: 3 },
  ctcMinLpa: null, ctcMaxLpa: null, noticeDays: 0, allowInternships: false, shortlistScore: 70, priorityScore: 80,
};

settings.get("/", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM career_preferences WHERE id = 1").first<any>();
  const saved: Settings = row ? {
    tracks: JSON.parse(row.tracks_json), locations: JSON.parse(row.locations_json), exclusions: JSON.parse(row.exclusions_json),
    weights: JSON.parse(row.weights_json), ctcMinLpa: row.ctc_min_lpa, ctcMaxLpa: row.ctc_max_lpa, noticeDays: row.notice_days,
    allowInternships: row.allow_internships === 1, shortlistScore: row.shortlist_score, priorityScore: row.priority_score,
  } : DEFAULTS;
  return c.json({ ...saved, paused: row?.paused === 1, choices: { tracks: TRACKS, locations: CITIES } });
});

settings.put("/", async (c) => {
  const value = await c.req.json<Settings>().catch(() => null);
  const problem = value ? findProblem(value) : "Something is missing.";
  if (!value || problem) return c.json({ error: problem }, 400);
  await c.env.DB.batch([
    save(c.env.DB, value, `tracks_json = excluded.tracks_json, locations_json = excluded.locations_json,
      exclusions_json = excluded.exclusions_json, weights_json = excluded.weights_json, ctc_min_lpa = excluded.ctc_min_lpa,
      ctc_max_lpa = excluded.ctc_max_lpa, notice_days = excluded.notice_days, allow_internships = excluded.allow_internships,
      shortlist_score = excluded.shortlist_score, priority_score = excluded.priority_score, updated_at = datetime('now')`),
    audit(c.env.DB, "damini", "settings_saved"),
  ]);
  return c.body(null, 204);
});

/** Stops new runs, and refuses anything a run already in progress tries to save. Works before any settings are saved. */
settings.put("/pause", async (c) => {
  const { paused } = await c.req.json<{ paused?: unknown }>().catch(() => ({ paused: undefined }));
  if (typeof paused !== "boolean") return c.json({ error: "Choose pause or resume." }, 400);
  await c.env.DB.batch([
    save(c.env.DB, DEFAULTS, "id = 1"),
    c.env.DB.prepare("UPDATE career_preferences SET paused = ? WHERE id = 1").bind(Number(paused)),
    audit(c.env.DB, "damini", paused ? "agent_paused" : "agent_resumed"),
  ]);
  return c.body(null, 204);
});

function save(db: D1Database, value: Settings, onConflict: string) {
  return db.prepare(
    `INSERT INTO career_preferences (id, tracks_json, locations_json, exclusions_json, weights_json, ctc_min_lpa, ctc_max_lpa,
       notice_days, allow_internships, shortlist_score, priority_score)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET ${onConflict}`,
  ).bind(JSON.stringify(value.tracks), JSON.stringify(value.locations), JSON.stringify(value.exclusions), JSON.stringify(value.weights),
    value.ctcMinLpa, value.ctcMaxLpa, value.noticeDays, Number(value.allowInternships), value.shortlistScore, value.priorityScore);
}

function findProblem(value: Settings): string | null {
  const some = (list: unknown, choices: string[]) =>
    Array.isArray(list) && list.length > 0 && list.every((item) => choices.includes(item)) && new Set(list).size === list.length;
  const whole = (n: unknown, max: number) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= max;
  const salary = (n: unknown) => n === null || (typeof n === "number" && n > 0 && n <= 1000);

  if (!some(value.tracks, TRACKS)) return "Choose at least one kind of job.";
  if (!some(value.locations, CITIES)) return "Choose at least one city.";
  if (!Array.isArray(value.exclusions) || value.exclusions.length > 100 ||
    !value.exclusions.every((word) => typeof word === "string" && word.trim() !== "" && word.length <= 100)) return "Check the words to skip.";
  if (!salary(value.ctcMinLpa) || !salary(value.ctcMaxLpa) ||
    (value.ctcMinLpa !== null && value.ctcMaxLpa !== null && value.ctcMinLpa > value.ctcMaxLpa)) return "Check the expected salary. The lowest can't be above the highest.";
  if (!whole(value.noticeDays, 365)) return "Enter a notice period between 0 and 365 days.";
  if (typeof value.allowInternships !== "boolean") return "Choose whether to include internships.";
  if (!whole(value.shortlistScore, 100) || !whole(value.priorityScore, 100) || value.shortlistScore >= value.priorityScore) {
    return "The priority score must be higher than the shortlist score.";
  }
  const weights = value.weights && typeof value.weights === "object" ? value.weights : {};
  if (Object.keys(weights).length !== PARTS.length || !PARTS.every((part) => whole(weights[part], 100))) return "Each score part must be a whole number from 0 to 100.";
  if (weights.skills === 0) return "Skills must count for something.";
  return null;
}
