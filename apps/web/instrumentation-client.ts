/**
 * Runs in the browser before the app's own code (Next.js client instrumentation).
 *
 * Zod 4 checks whether it may compile validators with `new Function` the first time it parses an
 * object. The app-wide CSP (M12a) has no 'unsafe-eval', so the browser blocks that check and
 * reports a CSP violation on every page; Zod then falls back to its interpreter anyway. `jitless`
 * skips the check, so a production page reports no violation at all. The server keeps the default.
 */
import { config } from "zod";

config({ jitless: true });
