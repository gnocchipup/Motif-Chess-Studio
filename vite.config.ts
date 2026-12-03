import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Local `YYYY-MM-DD HH:mm` build stamp: comparable with the clock of whoever reports a problem. */
function buildStamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  // Stamped into the bundle so a running copy can identify itself (logged on boot and shown in
  // Data & storage). Without it a stale dist/index.html is indistinguishable from a fresh one.
  // Local time, so it matches the clock of whoever reports a problem.
  define: {
    __BUILD_ID__: JSON.stringify(buildStamp()),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
