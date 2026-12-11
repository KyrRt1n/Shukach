import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { flushSessions } from "./mono/oauth.ts";

if (process.env.NODE_ENV === "production" && !process.env.PUBLIC_URL)
  console.warn("PUBLIC_URL is not set: mono login only works when the site is opened on localhost");

if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET)
  console.warn("SESSION_SECRET is not set: mono tokens are stored unencrypted in DATA_DIR");

const port = Number(process.env.PORT ?? 8787);
const server = serve({ fetch: app.fetch, port }, () => console.log(`Шукач API: http://localhost:${port}`));

// mono rotates refresh tokens: a refresh that isn't on disk before exit is a lost login
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  flushSessions();
  server.close();
  // don't wait for long OLX/mono requests
  setTimeout(() => process.exit(0), 1_000).unref();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
