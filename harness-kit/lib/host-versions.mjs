/**
 * Pinned host CLI versions (C-3). <repo>/ci/host-versions.json is the one
 * place a repo pins the Claude Code and Codex releases its CI installs and
 * proves the plugin in; templates/ci.yml reads it at run time through
 * `kit host-versions --npm`, so no workflow carries its own copy. A missing or
 * loose file fails, so CI never falls back to whatever release is newest.
 * An optional "tools" map pins extra tools a plugin's CI installs (super-design
 * pins its browser library), each to one exact release with the reason; CI
 * reads one through `kit host-versions --tool <name>`, and `--npm` never
 * prints them, so the host install line stays the two hosts.
 *
 * Node >= 20, ESM, no dependencies.
 */
import fs from "node:fs";
import path from "node:path";

import { validate, loadSchema } from "./schema.mjs";
import { KitError } from "./util.mjs";

export const HOST_VERSIONS_FILE = path.join("ci", "host-versions.json");
const ORDER = Object.freeze(["claude", "codex"]);

/** <root>/ci/host-versions.json, checked against schemas/host-versions.schema.json. Throws KitError (exit 1). */
export function readHostVersions({ root } = {}) {
  const file = path.join(root, HOST_VERSIONS_FILE);
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) {
    throw new KitError("host-versions-missing", `${file} cannot be read (${error.code ?? error.message}); it pins the Claude Code and Codex releases CI installs.`, { details: { file } });
  }
  let value;
  try { value = JSON.parse(text); } catch (error) {
    throw new KitError("host-versions-invalid", `${file} is not valid JSON: ${error.message}`, { details: { file } });
  }
  const errors = validate(loadSchema("host-versions"), value);
  if (errors.length) {
    throw new KitError("host-versions-invalid", `${file} does not pin one exact release of each host (and of each tool it lists, with the reason): ${errors.slice(0, 3).join("; ")}`, { details: { file, errors } });
  }
  return value;
}

/** ["<claude package>@<version>", "<codex package>@<version>"], for npm install --global. */
export function npmSpecs(pins) {
  return ORDER.map((host) => `${pins.hosts[host].package}@${pins.hosts[host].version}`);
}

/** [{ name, version, why }] for every extra tool the file pins, by name; [] when it has no tools map. */
export function toolPins(pins) {
  const tools = pins.tools ?? {};
  return Object.keys(tools).sort().map((name) => ({ name, version: tools[name].version, why: tools[name].why }));
}

/**
 * One pinned tool: { name, version, why, spec: "<name>@<version>" }. A tool the
 * file does not pin fails (exit 1), so CI never installs an unpinned latest.
 */
export function toolPin(pins, name) {
  const tools = pins.tools ?? {};
  if (!Object.hasOwn(tools, name)) {
    const pinned = Object.keys(tools).sort();
    throw new KitError("host-versions-tool-missing", `${HOST_VERSIONS_FILE} pins no tool named ${JSON.stringify(name)}; ${pinned.length ? `it pins ${pinned.join(", ")}` : "it has no tools map"}.`, { details: { tool: name, pinned } });
  }
  return { name, version: tools[name].version, why: tools[name].why, spec: `${name}@${tools[name].version}` };
}
