import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const backend = process.env.BACKEND_URL ?? "http://localhost:3000";

// The backend only accepts sockets from ALLOWED_ORIGINS, so the port must not
// drift: fail loudly rather than silently moving to the next free one.
const server = {
  port: Number(process.env.WEB_PORT ?? 5173),
  strictPort: true,
  proxy: {
    "/api": { target: backend, rewrite: (path: string) => path.replace(/^\/api/, "") },
    "/ws": { target: backend, ws: true },
  },
};

export default defineConfig({
  plugins: [react()],
  server,
  preview: server,
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    restoreMocks: true,
  },
});
