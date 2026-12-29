import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 },      // the security policy allows files from this site, not data inside the page
  server: { port: 5173, strictPort: true, proxy: { "/api": "http://127.0.0.1:8787" } },
});
