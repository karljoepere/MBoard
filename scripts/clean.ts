import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

import {
  CLEAN_TARGETS,
  CleanRefusedError,
  formatBytes,
  inspectTarget,
  removeTree,
  resolveCleanTarget
} from "./clean-paths";

/**
 * `pnpm clean`: removes regenerable build and test output only (see CLEAN_TARGETS). It never
 * touches private/, .mboard-storage/, environment files, node_modules/, Docker volumes or any
 * database. Stop the development server and any Playwright run first: on Windows, files they hold
 * open cannot be removed and are reported instead.
 */
const root = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
  name?: string;
};
if (manifest.name !== "mboard") throw new Error(`Unexpected repository root: ${root}`);

let freed = 0;
let incomplete = false;
for (const target of CLEAN_TARGETS) {
  try {
    const path = resolveCleanTarget(root, target);
    if (inspectTarget(root, path) === "missing") {
      console.log(`- ${target}: not present`);
      continue;
    }
    const { bytes, failures } = removeTree(path);
    freed += bytes;
    if (failures.length === 0) {
      console.log(`- ${target}: removed (${formatBytes(bytes)})`);
      continue;
    }
    incomplete = true;
    console.log(
      `- ${target}: partly removed (${formatBytes(bytes)}); ${failures.length} entries could not be removed`
    );
    for (const failure of failures.slice(0, 5))
      console.log(`    ${failure.code} ${relative(root, failure.path)}`);
    if (failures.length > 5) console.log(`    … and ${failures.length - 5} more`);
  } catch (error) {
    incomplete = true;
    const message = error instanceof CleanRefusedError ? error.message : String(error);
    console.log(`- ${target}: skipped. ${message}`);
  }
}

console.log(`Freed ${formatBytes(freed)}.`);
if (incomplete) {
  console.log(
    "Some output was left in place. If files were locked, stop the development server and any Playwright run, then run pnpm clean again."
  );
  process.exitCode = 1;
}
