/**
 * One-time setup of the online app. Run from the project folder, after `npx wrangler login`:
 *   node scripts/cloud.mjs secrets https://YOUR-SITE.pages.dev   sends the app's secrets to Cloudflare
 *   node scripts/cloud.mjs agent-key                             makes a new key for GitHub and copies it
 *   node scripts/cloud.mjs data                                  copies the local database to the online one
 * No secret is ever printed or saved to a file.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const WORKER = join(import.meta.dirname, "..", "worker");
const DATABASE = "damini-job-agent";
const CHUNK = 50_000;       // Cloudflare allows 100 KB in one SQL statement
// Parents come before children. Sign-ins and the Gmail key stay on this computer.
const TABLES = ["candidate_profile", "career_preferences", "job_sources", "discovered_jobs", "job_matches", "job_feedback", "resume_versions",
  "resume_files", "applications", "approval_queue", "gmail_queue", "recruiter_messages", "scheduled_tasks", "audit_logs"];

function wrangler(args, input) {
  const result = spawnSync(process.execPath, [join(WORKER, "../node_modules/wrangler/bin/wrangler.js"), ...args],
    { cwd: WORKER, input, encoding: "utf8", env: { ...process.env, CI: "1" }, maxBuffer: 50_000_000 });
  if (result.status !== 0) throw new Error(`Cloudflare's tool failed:\n${result.stderr || result.stdout}`);
  return result.stdout;
}

function sendSecrets(origin) {
  if (!/^https:\/\/[a-z0-9-]+\.pages\.dev$/.test(origin ?? "")) throw new Error("Add the site address, for example https://my-site.pages.dev");
  const local = Object.fromEntries(readFileSync(join(WORKER, ".dev.vars"), "utf8").split(/\r?\n/)
    .filter((line) => line.includes("=") && !line.startsWith("#")).map((line) => [line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim()]));
  const names = ["ALLOWED_EMAIL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
  const missing = names.filter((name) => !local[name]);
  if (missing.length) throw new Error(`Missing in worker/.dev.vars: ${missing.join(", ")}`);
  wrangler(["secret", "bulk"], JSON.stringify({
    ...Object.fromEntries(names.map((name) => [name, local[name]])), APP_ORIGIN: origin, TOKEN_KEY: randomBytes(32).toString("base64"),
  }));
  console.log("Done. Cloudflare has the app's secrets.");
}

function newAgentKey() {
  // Running this twice must not leave GitHub with an older key, so a key that is still copied is used again.
  const copied = spawnSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], { encoding: "utf8" }).stdout?.trim() ?? "";
  const key = /^[0-9a-f]{64}$/.test(copied) ? copied : randomBytes(32).toString("hex");
  wrangler(["secret", "bulk"], JSON.stringify({ AGENT_KEY: key }));
  if (spawnSync("clip", { input: key }).status !== 0) throw new Error("Couldn't copy the key. Run this again.");
  console.log("Done. The key is copied. Now paste it into GitHub as AGENT_KEY. You don't need to run this again.");
}

const quote = (value) => (value === null ? "NULL" : typeof value === "string" ? `'${value.replaceAll("'", "''")}'` : String(value));

function writeSql(db) {
  const lines = [], counts = {};
  for (const table of TABLES) {
    // A repeated job points at its original, so originals go first.
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY ${table === "discovered_jobs" ? "duplicate_of IS NOT NULL, " : ""}rowid`).all();
    counts[table] = rows.length;
    for (const row of rows) {
      // The database accepts a finished application only after its approvals are in place.
      const saved = table === "applications" ? { ...row, status: "awaiting_approval" } : row;
      const long = Object.entries(saved).filter(([, value]) => typeof value === "string" && value.length > CHUNK);
      if (long.length && table !== "resume_files") throw new Error(`A row in ${table} is too long to copy.`);
      const first = { ...saved, ...Object.fromEntries(long.map(([name, value]) => [name, value.slice(0, CHUNK)])) };
      lines.push(`INSERT ${table === "job_sources" ? "OR REPLACE " : ""}INTO ${table} (${Object.keys(first).join(", ")}) VALUES (${Object.values(first).map(quote).join(", ")});`);
      for (const [name, value] of long) {
        for (let at = CHUNK; at < value.length; at += CHUNK) {
          lines.push(`UPDATE ${table} SET ${name} = ${name} || ${quote(value.slice(at, at + CHUNK))} WHERE resume_id = ${quote(row.resume_id)} AND kind = ${quote(row.kind)};`);
        }
      }
    }
    if (table === "approval_queue") {
      for (const row of db.prepare("SELECT id, status FROM applications WHERE status <> 'awaiting_approval'").all()) {
        lines.push(`UPDATE applications SET status = ${quote(row.status)} WHERE id = ${quote(row.id)};`);
      }
    }
  }
  return { sql: lines.join("\n"), counts };
}

function copyData(target) {
  const file = globSync(join(WORKER, ".wrangler/state/v3/d1/**/*.sqlite")).find((path) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'candidate_profile'").get(); } finally { db.close(); }
  });
  if (!file) throw new Error("The local database wasn't found.");
  const online = (sql) => JSON.parse(wrangler(["d1", "execute", DATABASE, ...target, "--json", "--command", sql]))[0].results[0];
  if (online("SELECT COUNT(*) AS n FROM candidate_profile").n) throw new Error("The online database already has your data, so nothing was copied.");

  const db = new DatabaseSync(file, { readOnly: true });
  const { sql, counts } = writeSql(db);
  db.close();
  const folder = mkdtempSync(join(tmpdir(), "job-agent-"));
  try {
    writeFileSync(join(folder, "data.sql"), sql);
    wrangler(["d1", "execute", DATABASE, ...target, "--yes", "--file", join(folder, "data.sql")]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const copied = online(`SELECT ${TABLES.map((table) => `(SELECT COUNT(*) FROM ${table}) AS ${table}`).join(", ")}`);
  const wrong = TABLES.filter((table) => copied[table] !== counts[table]);
  if (wrong.length) throw new Error(`These tables don't match after copying: ${wrong.join(", ")}`);
  console.log("Done. Every row matches:", copied);
}

const [command, ...rest] = process.argv.slice(2);
const commands = { secrets: () => sendSecrets(rest[0]), "agent-key": newAgentKey, data: () => copyData(rest.length ? rest : ["--remote"]) };
try {
  if (!commands[command]) throw new Error("Choose secrets, agent-key or data.");
  commands[command]();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
