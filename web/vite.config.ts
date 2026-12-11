import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root,
  plugins: [react()],
  build: {
    outDir: fileURLToPath(new URL("../dist", import.meta.url)),
    emptyOutDir: true,
    // never inline fonts as data: URIs, the CSP allows fonts from 'self' only
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
  },
  server: {
    port: Number(process.env.PORT ?? 5783),
    // the API builds the mono OAuth redirect URI from the Host header, so the port must not drift
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://localhost:${process.env.API_PORT ?? 8787}`,
        // keep the browser's Host (localhost:5783), otherwise mono redirects back to the bare API port
        changeOrigin: false,
        xfwd: true,
      },
    },
  },
});
