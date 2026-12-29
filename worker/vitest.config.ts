import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          MIGRATIONS: await readD1Migrations("../migrations"),
          APP_ORIGIN: "https://agent.test",
          ALLOWED_EMAIL: "owner@example.com",
          GOOGLE_CLIENT_ID: "client-id",
          GOOGLE_CLIENT_SECRET: "client-secret",
          AGENT_KEY: "test-agent-key",
          TOKEN_KEY: btoa("k".repeat(32)),
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
