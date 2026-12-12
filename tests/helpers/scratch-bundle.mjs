/**
 * A real bundle for tests, built from a copy of the working tree.
 *
 * The repository pins the payload digest, and a branch under work is usually
 * ahead of the pin, so a test that built from the repository itself would fail
 * for a reason that has nothing to do with what it checks. The copy pins its
 * own digest; the repository's pin is never touched. One copy and one build
 * are shared by every test in a process.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { scratchCheckout } from "../../developer-update/build.mjs";
import { tempDir } from "./temp-dir.mjs";

export const REPOSITORY_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
/** The commit every scratch bundle claims. Tests give the fake `gh` the same one. */
export const SCRATCH_COMMIT = "5c0ffee5c0ffee5c0ffee5c0ffee5c0ffee5c0ff";

/** A throwaway folder at its real path, so paths recorded by a host compare equal on macOS, where /var is a link. */
export const scratchFolder = (name) => fs.realpathSync(tempDir(`so-${name}-`));

let shared = null;
export const scratchBundle = async () => {
  if (shared) return shared;
  const base = scratchFolder("scratch-bundle");
  process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
  const checkout = scratchCheckout({ root: REPOSITORY_ROOT, destination: path.join(base, "checkout") });
  const build = await import(pathToFileURL(path.join(checkout.root, "developer-update", "build.mjs")).href);
  const artifact = build.buildBundleArtifact({ root: checkout.root, outputDir: path.join(base, "artifact"), commit: SCRATCH_COMMIT });
  shared = { base, checkout, artifact, commit: SCRATCH_COMMIT };
  return shared;
};

/** A private copy of the artifact folder, for a test that damages it. */
export const copyArtifact = async () => {
  const { artifact } = await scratchBundle();
  const copy = scratchFolder("artifact-copy");
  fs.cpSync(artifact.directory, copy, { recursive: true });
  return copy;
};
