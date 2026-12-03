import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * True when this module is the script Node was started with.
 *
 * Both sides are resolved to their real location first. Node hands a module
 * its real path, while `process.argv[1]` keeps the path as typed, so a script
 * started through a linked folder (every temporary path on macOS) would
 * otherwise look imported and silently do nothing.
 */
export function isMainModule(importMetaUrl, invoked = process.argv[1]) {
  if (!invoked) return false;
  try {
    return fs.realpathSync(path.resolve(invoked)) === fs.realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
}
