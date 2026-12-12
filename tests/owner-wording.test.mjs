// Decision 7 (7.0): text that ships to other owners says "the owner", never a
// personal name (audit F8), and points at rules that ship with it (F9). The
// name is checked by digest only (helpers/private-names.mjs), so this file
// does not put it back into the repository.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { listPackageFiles } from "../scripts/build-package.mjs";
import { linesCarryingTheHandle, linesNamingTheOwner, namesTheOwner } from "./helpers/private-names.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");
const shippedPaths = () => listPackageFiles(ROOT).map((file) => file.relative);
const textOf = (relative) => {
  const bytes = readFileSync(path.join(ROOT, relative));
  return bytes.includes(0) ? null : bytes.toString("utf8");
};

// History keeps its words in the private repository: the raw records are never
// rewritten. From 7.0 they, the rest of the C4/C5 documentation and its
// automation stay out of the package (C2: the package still named the owner in
// its history files), and the changelog that ships says "the owner". The public
// tree holds no raw records, so the check is shown a name built from the author
// credit itself.
test("the check finds a name outside the author credit, and lets the author credit through", () => {
  const credit = JSON.parse(read(".claude-plugin/plugin.json")).author.name;
  const words = credit.split(/\s+/);
  const given = words[words.length - 2];
  assert.equal(namesTheOwner(`asked for by ${given} on 1 December`), true, "the check would see a name");
  const shipped = shippedPaths();
  assert.ok(!shipped.some((relative) => relative.startsWith("docs/architecture/")), "the architecture records do not ship");
  assert.ok(!shipped.some((relative) => relative.startsWith("scripts/c5-documentation/")), "their automation does not ship");
  assert.ok(shipped.includes("CHANGELOG.md"), "the changelog ships");
  assert.equal(namesTheOwner(read(".claude-plugin/plugin.json")), false, "the author credit is the one place a name stands");
});

test("no shipped file names the owner outside the author credit", () => {
  const shipped = shippedPaths();
  assert.ok(shipped.includes("skills/super-outer/SKILL.md"), "the package list was read");
  const named = [];
  for (const relative of shipped) {
    const text = textOf(relative);
    if (text === null) continue;
    const lines = linesNamingTheOwner(text);
    if (lines.length) named.push(`${relative}:${lines.join(",")}`);
  }
  assert.deepEqual(named, [], "say \"the owner\" instead");
});

// The handle may stand only where it is an address something fetches from. In
// the public repository that is this repository's own address (owner/name, in
// the manifests, schema ids, the installer and links) and kit.config.json's
// account for it. The harness kit's own copy is built in its own lane and kept
// byte-identical across the four plugins, so its files are checked there.
const HANDLE_ACCOUNT = /^\s*"account":\s*"[^"]+",?\s*$/;
// A slug may be written with an escaped slash inside a regular expression.
const withoutRepositoryAddresses = (line) => line.replace(/[A-Za-z0-9-]+\\?\/(?=[A-Za-z0-9._-])/g, "");
test("no shipped file carries the owner's GitHub handle, apart from repository addresses", () => {
  const carrying = [];
  for (const relative of shippedPaths()) {
    if (relative.startsWith("harness-kit/")) continue;
    const text = textOf(relative);
    if (text === null) continue;
    const textLines = text.split("\n");
    const lines = linesCarryingTheHandle(text).filter((line) => {
      const content = textLines[line - 1];
      if (relative === "kit.config.json" && HANDLE_ACCOUNT.test(content)) return false;
      return linesCarryingTheHandle(withoutRepositoryAddresses(content)).length > 0;
    });
    if (lines.length) carrying.push(`${relative}:${lines.join(",")}`);
  }
  assert.deepEqual(carrying, [], "name the role, not the account");
  assert.ok(linesCarryingTheHandle(read("kit.config.json")).length > 0, "the check would see the handle where it stands");
});

test("the repository's own CLAUDE.md and AGENTS.md do not ship", () => {
  const shipped = shippedPaths();
  assert.ok(shipped.includes("README.md"), "the package list was read");
  assert.ok(!shipped.includes("CLAUDE.md"), "CLAUDE.md is the maintainer's reply rules for this repository");
  assert.ok(!shipped.includes("AGENTS.md"));
});

test("the internal register sends translation to the skill's own section, not to a CLAUDE.md that does not ship", () => {
  const register = read("skills/super-outer/references/internal-register.md");
  assert.doesNotMatch(register, /repository's `CLAUDE\.md`/);
  assert.match(register, /\(\.\.\/SKILL\.md#act-as-the-owners-translation-layer\)/);
  assert.match(read("skills/super-outer/SKILL.md"), /^## Act as the owner's translation layer$/m);
});
