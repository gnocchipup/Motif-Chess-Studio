import { readFileSync } from "node:fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const voskFile = "voice/vosk-0.0.8.js";
const voskSource = () => readFileSync(path.join(__dirname, "node_modules/vosk-browser/dist/vosk.js"));

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: __dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/**
 * Build identity stamped into the bundle, so a running copy can say exactly what it is.
 *
 * The commit is the part that matters (it maps straight onto `git log`); the timestamp is a fallback for
 * a build without `.git`, and it carries its own UTC offset because the deployed site is built on a UTC
 * GitHub runner — an unqualified "17:25" reads as "stale" to someone whose clock says 01:25.
 */
function buildId(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const zone = `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())} ${zone}`;
  const sha = git(["rev-parse", "--short=7", "HEAD"]);
  if (!sha) return stamp;
  const dirty = git(["status", "--porcelain"]) ? "-dirty" : "";
  return `${sha}${dirty} · ${stamp}`;
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(), tailwindcss(), viteSingleFile(),
    {
      name: "optional-vosk-runtime",
      enforce: "post",
      configureServer(server) {
        server.middlewares.use("/" + voskFile, (_, res) => {
          res.setHeader("Content-Type", "application/javascript");
          res.end(voskSource());
        });
      },
      generateBundle: {
        order: "post",
        handler() {
          this.emitFile({ type: "asset", fileName: voskFile, source: voskSource() });
        },
      },
    },
  ],
  // Stamped into the bundle so a running copy can identify itself (logged on boot and shown in
  // Data & storage). Without it a stale dist/index.html is indistinguishable from a fresh one.
  define: {
    __BUILD_ID__: JSON.stringify(buildId()),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
