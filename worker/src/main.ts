import { cleanUp } from "./cleanup";
import app from "./index";
import { dailyReport } from "./report";
import type { Env } from "./types";

/** Must match wrangler.jsonc. */
const NIGHTLY = "30 20 * * *";

export default {
  fetch: app.fetch,
  async scheduled(event, env) {
    await (event.cron === NIGHTLY ? cleanUp(env) : dailyReport(env));
  },
} satisfies ExportedHandler<Env>;
