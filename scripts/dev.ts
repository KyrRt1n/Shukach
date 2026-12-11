// Runs API (watch mode) and Vite dev server together: `npm run dev`
// PORT (if set by the host) goes to Vite; the API always listens on API_PORT (default 8787).
import { spawn } from "node:child_process";

const apiPort = process.env.API_PORT ?? "8787";

const run = (script: string, env: Record<string, string>) =>
  spawn(`npm run ${script}`, { stdio: "inherit", shell: true, env: { ...process.env, ...env } });

const webPort = process.env.PORT ?? "5783";
const procs = [
  run("dev:server", { PORT: apiPort, API_PORT: apiPort, WEB_URL: `http://localhost:${webPort}` }),
  run("dev:web", { API_PORT: apiPort, PORT: webPort }),
];
const stop = () => procs.forEach((p) => p.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
