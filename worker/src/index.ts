import { Hono } from "hono";
import { agent } from "./agent";
import { applications } from "./applications";
import { approvals } from "./approvals";
import { auth, requireSession } from "./auth";
import { data } from "./data";
import { inbox } from "./inbox";
import { jobs } from "./jobs";
import { overview } from "./overview";
import { profile } from "./profile";
import { resumes } from "./resumes";
import { settings } from "./settings";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>().basePath("/api");

// Signed requests carry no cookie, so the website check below does not apply to them.
app.route("/agent", agent);

app.use(async (c, next) => {
  // Block other websites from sending changes with your login cookie.
  if (!["GET", "HEAD"].includes(c.req.method) && c.req.header("origin") !== c.env.APP_ORIGIN) {
    return c.json({ error: "Request blocked." }, 403);
  }
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
});

app.route("/auth", auth);

// Everything registered below this line needs a signed-in session.
app.use(requireSession);
app.route("/profile", profile);
app.route("/jobs", jobs);
app.route("/resumes", resumes);
app.route("/applications", applications);
app.route("/settings", settings);
app.route("/data", data);
app.route("/", approvals);
app.route("/", overview);
app.route("/", inbox);

app.get("/status", async (c) =>
  c.json(await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM discovered_jobs) AS jobs,
            (SELECT COUNT(*) FROM applications) AS applications`,
  ).first()));

app.notFound((c) => c.json({ error: "Not found." }, 404));
app.onError((error, c) => {
  console.error(error);
  return c.json({ error: "Something went wrong. Please try again." }, 500);
});

export default app;
