/**
 * Import this FIRST (static import), then `await import()` any .tsx module:
 *   import "./helpers/tsx-loader.ts";
 *   const { Lot } = await import("../web/src/components/Lot.tsx");
 * Static imports are hoisted and evaluated in order, so the hook is active before the dynamic imports run.
 */
import { register } from "node:module";

register(new URL("./tsx-hooks.mjs", import.meta.url));
