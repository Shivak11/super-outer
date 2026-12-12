/**
 * lib/check-copy.mjs and `kit check-copy` / `kit manifest` (DESIGN.md §3.14,
 * §11; planted faults C1–C4 in §13). Temp folders only; the upstream
 * manifest comes from an injected fetchText, never the network.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../bin/kit.mjs";
import {
  IGNORED, MANIFEST_FILE, buildManifest, checkCopy, checkUpstream, listKitFiles, manifestText, untrackedKitFiles, upstreamUrl, writeManifest,
} from "../lib/check-copy.mjs";
import { loadSchema, validate } from "../lib/schema.mjs";
import { KitError, sha256Hex } from "../lib/util.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";

after(cleanup);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REAL_KIT = path.dirname(HERE);
/** The real kit's version as a regex fragment: the messages name it, and it changes with every release. */
const REAL_VERSION = fs.readFileSync(path.join(REAL_KIT, "VERSION"), "utf8").trim().replace(/\./g, "\\.");
const FIXTURES = path.join(HERE, "fixtures", "configs");
const UPSTREAM = Object.freeze({ kit: { role: "upstream" } });
const COPY = Object.freeze({ kit: { role: "copy" } });

/** A small kit folder: VERSION, a lib, a bin, a nested schema and a dotfile. */
function makeKit(prefix = "kit-copy-") {
  const dir = makeTempDir(prefix);
  const files = {
    VERSION: "1.0.0\n",
    ".gitattributes": "* -text\n",
    "bin/kit.mjs": "export const cli = true;\n",
    "lib/a.mjs": "export const a = 1;\n",
    "lib/b.mjs": "export const b = 2;\n",
    "schemas/deep/x.schema.json": "{}\n",
  };
  for (const [relative, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), text);
  }
  return dir;
}

const copyKit = (from, prefix = "kit-copy-of-") => {
  const to = makeTempDir(prefix);
  fs.cpSync(from, to, { recursive: true });
  return to;
};

/** A repo with the kit at <repo>/harness-kit and the named draft config beside it. */
function makeRepo(draft, { kitFrom } = {}) {
  const repo = makeTempDir(`kit-repo-${draft}-`);
  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, `${draft}.kit.config.json`), "utf8"));
  raw.plugin.plugin_root = ".";
  const kit = path.join(repo, "harness-kit");
  fs.cpSync(kitFrom ?? makeKit(), kit, { recursive: true });
  const config = path.join(repo, "kit.config.json");
  fs.writeFileSync(config, `${JSON.stringify(raw, null, 2)}\n`);
  return { repo, kit, config };
}

const sink = () => {
  let text = "";
  return { write: (chunk) => { text += chunk; return true; }, get text() { return text; } };
};

async function kit(argv, { env, probes } = {}) {
  const stdout = sink();
  const stderr = sink();
  const code = await main(argv, { env: env ?? makeTempHome().env, stdout, stderr, probes, stdin: "" });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

const codes = (result) => result.problems.map((problem) => `${problem.code} ${problem.path}`);

test("C1 an identical copy passes: the real kit, a copy of it, and through the CLI", async () => {
  const upstream = copyKit(REAL_KIT, "kit-c1-upstream-");
  const manifest = writeManifest({ kitDir: upstream, config: UPSTREAM });
  assert.deepEqual(validate(loadSchema("kit-manifest"), manifest), []);
  assert.ok(Object.keys(manifest.files).length > 10, "the real kit's files are listed");
  assert.ok(!(MANIFEST_FILE in manifest.files));
  assert.ok("bin/kit.mjs" in manifest.files && "lib/check-copy.mjs" in manifest.files && ".gitattributes" in manifest.files);
  assert.deepEqual(checkCopy({ kitDir: upstream }), { ok: true, problems: [], kit_version: manifest.kit_version, files: Object.keys(manifest.files).length });

  const copy = copyKit(upstream, "kit-c1-copy-");
  fs.writeFileSync(path.join(copy, "lib", ".DS_Store"), "finder noise");
  assert.equal(checkCopy({ kitDir: copy }).ok, true, "a .DS_Store is ignored");
  const result = await kit(["check-copy", "--kit-dir", copy]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`^Kit copy: identical to its manifest \\(kit ${REAL_VERSION}, \\d+ files\\)\\.`));
});

test("C2 one changed byte, one extra file, one missing file, VERSION bumped: exit 1, each path named", async () => {
  const upstream = makeKit();
  writeManifest({ kitDir: upstream, config: UPSTREAM });
  const plants = {
    changed: [(dir) => { const file = path.join(dir, "lib", "a.mjs"); const bytes = fs.readFileSync(file); bytes[7] ^= 1; fs.writeFileSync(file, bytes); }, ["changed lib/a.mjs"]],
    extra: [(dir) => fs.writeFileSync(path.join(dir, "lib", "extra.mjs"), "x\n"), ["extra lib/extra.mjs"]],
    missing: [(dir) => fs.rmSync(path.join(dir, "schemas", "deep", "x.schema.json")), ["missing schemas/deep/x.schema.json"]],
    version: [(dir) => fs.writeFileSync(path.join(dir, "VERSION"), "1.0.1\n"), ["changed VERSION", "version-mismatch VERSION"]],
  };
  for (const [label, [plant, expected]] of Object.entries(plants)) {
    const copy = copyKit(upstream);
    plant(copy);
    const result = checkCopy({ kitDir: copy });
    assert.equal(result.ok, false, label);
    assert.deepEqual(codes(result), expected, label);
    const cli = await kit(["check-copy", "--kit-dir", copy]);
    assert.equal(cli.code, 1, `${label}: ${cli.stdout}`);
    for (const line of expected) assert.ok(cli.stdout.includes(line.split(" ")[1]), `${label}: the output names ${line}`);
    assert.doesNotMatch(cli.stdout, /identical/);
  }
  const all = copyKit(upstream);
  for (const [plant] of Object.values(plants)) plant(all);
  const together = checkCopy({ kitDir: all });
  assert.deepEqual(codes(together), [
    "changed VERSION", "version-mismatch VERSION", "changed lib/a.mjs", "extra lib/extra.mjs", "missing schemas/deep/x.schema.json",
  ]);
  const changed = together.problems.find((problem) => problem.code === "changed" && problem.path === "lib/a.mjs");
  assert.equal(changed.actual, sha256Hex(fs.readFileSync(path.join(all, "lib", "a.mjs"))));
  assert.notEqual(changed.expected, changed.actual);
});

test("check-copy: no manifest, a broken manifest, or a symlink fails; listKitFiles refuses symlinks", async () => {
  const bare = makeKit();
  assert.deepEqual(codes(checkCopy({ kitDir: bare })), ["manifest-unreadable manifest.json"]);
  assert.equal((await kit(["check-copy", "--kit-dir", bare])).code, 1);
  const broken = makeKit();
  fs.writeFileSync(path.join(broken, MANIFEST_FILE), JSON.stringify({ schema: "harness-kit/manifest@1", kit_version: "1.0.0", files: { "manifest.json": "0".repeat(64) } }));
  assert.deepEqual(codes(checkCopy({ kitDir: broken })), ["manifest-unreadable manifest.json"]);

  const linked = makeKit();
  writeManifest({ kitDir: linked, config: UPSTREAM });
  fs.rmSync(path.join(linked, "lib", "b.mjs"));
  fs.symlinkSync("a.mjs", path.join(linked, "lib", "b.mjs"));
  assert.deepEqual(codes(checkCopy({ kitDir: linked })), ["symlink lib/b.mjs"]);
  assert.throws(() => listKitFiles(linked), (error) => error instanceof KitError && error.code === "symlink" && error.details.paths[0] === "lib/b.mjs");
  assert.throws(() => buildManifest({ kitDir: linked }), /symlink/);
  assert.deepEqual(IGNORED, [".DS_Store"]);
});

test("C3 upstream: identical passes; a differing published manifest fails; an unpublished tag is a note, or a failure when required", async () => {
  const { repo, kit: kitDir, config } = makeRepo("shva");
  writeManifest({ kitDir, config: UPSTREAM });
  const local = JSON.parse(fs.readFileSync(path.join(kitDir, MANIFEST_FILE), "utf8"));
  const upstream = { repo: "Shivak11/super-outer", tag_prefix: "harness-kit-v", manifest_path: "harness-kit/manifest.json" };
  const url = "https://raw.githubusercontent.com/Shivak11/super-outer/harness-kit-v1.0.0/harness-kit/manifest.json";
  assert.equal(upstreamUrl({ upstream, version: "1.0.0" }), url);
  const asked = [];
  const serve = (status, body) => async (target) => { asked.push(target); return { status, text: body }; };

  const same = await checkUpstream({ kitDir, upstream, fetchText: serve(200, manifestText(local)) });
  assert.deepEqual(same, { ok: true, published: true, url, problems: [] });
  assert.deepEqual(asked, [url]);

  const differing = structuredClone(local);
  differing.files["lib/a.mjs"] = "f".repeat(64);
  differing.files["lib/new.mjs"] = "e".repeat(64);
  const diff = await checkUpstream({ kitDir, upstream, fetchText: serve(200, JSON.stringify(differing)) });
  assert.equal(diff.ok, false);
  assert.deepEqual(codes(diff), ["changed lib/a.mjs", "missing lib/new.mjs"]);
  const viaCli = await kit(["check-copy", "--config", config, "--kit-dir", kitDir, "--upstream"], { probes: { fetchText: serve(200, JSON.stringify(differing)) } });
  assert.equal(viaCli.code, 1, viaCli.stdout + viaCli.stderr);
  assert.match(viaCli.stdout, /Upstream manifest: 2 differences/);
  assert.match(viaCli.stdout, /changed lib\/a\.mjs/);

  const unpublished = await checkUpstream({ kitDir, upstream, fetchText: serve(404, "404: Not Found") });
  assert.deepEqual(unpublished, { ok: true, published: false, url, problems: [] });
  const note = await kit(["check-copy", "--config", config, "--kit-dir", kitDir, "--upstream"], { probes: { fetchText: serve(404, "") } });
  assert.equal(note.code, 0, note.stdout + note.stderr);
  assert.match(note.stdout, /Note: no upstream manifest is published yet/);
  const required = await kit(["check-copy", "--config", config, "--kit-dir", kitDir, "--upstream", "required"], { probes: { fetchText: serve(404, "") } });
  assert.equal(required.code, 1, required.stdout);
  assert.match(required.stdout, /requires one, so it fails/);
  const requiredInline = await kit(["check-copy", "--config", config, "--kit-dir", kitDir, "--upstream=required"], { probes: { fetchText: serve(404, "") } });
  assert.equal(requiredInline.code, 1);

  const offline = async () => { throw new Error("getaddrinfo ENOTFOUND raw.githubusercontent.com"); };
  assert.equal((await checkUpstream({ kitDir, upstream, fetchText: offline })).ok, true);
  assert.equal((await checkUpstream({ kitDir, upstream, fetchText: offline, required: true })).ok, false);
  assert.equal((await checkUpstream({ kitDir, upstream, fetchText: serve(500, "") , required: true })).ok, false);
  assert.equal((await checkUpstream({ kitDir, upstream, fetchText: serve(200, "not json") })).ok, false);

  // The upstream repo itself skips the check and never fetches.
  const own = makeRepo("super-outer");
  writeManifest({ kitDir: own.kit, config: UPSTREAM });
  const fetched = [];
  const skip = await kit(["check-copy", "--config", own.config, "--kit-dir", own.kit, "--upstream", "required"], { probes: { fetchText: async (target) => { fetched.push(target); return { status: 404, text: "" }; } } });
  assert.equal(skip.code, 0, skip.stdout + skip.stderr);
  assert.match(skip.stdout, /Upstream check skipped/);
  assert.deepEqual(fetched, []);
  assert.ok(repo);
});

test("C4 manifest --write twice gives identical bytes in the upstream repo; a copy repo is refused with exit 2", async () => {
  const { kit: kitDir, config } = makeRepo("super-outer", { kitFrom: copyKit(REAL_KIT, "kit-c4-src-") });
  const first = await kit(["manifest", "--write", "--config", config, "--kit-dir", kitDir]);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`^Wrote .*manifest\\.json \\(kit ${REAL_VERSION}, \\d+ files\\)\\.`));
  const bytes = fs.readFileSync(path.join(kitDir, MANIFEST_FILE));
  const second = await kit(["manifest", "--write", "--config", config, "--kit-dir", kitDir]);
  assert.equal(second.code, 0);
  assert.deepEqual(fs.readFileSync(path.join(kitDir, MANIFEST_FILE)), bytes, "two runs, identical bytes");
  const text = bytes.toString("utf8");
  assert.ok(text.endsWith("}\n") && !text.endsWith("\n\n"), "one trailing newline");
  const parsed = JSON.parse(text);
  assert.deepEqual(Object.keys(parsed.files), Object.keys(parsed.files).slice().sort(), "file keys sorted");
  assert.deepEqual(Object.keys(parsed), ["files", "kit_version", "schema"], "top-level keys sorted");
  assert.equal(text, manifestText(buildManifest({ kitDir })));
  assert.equal((await kit(["check-copy", "--config", config, "--kit-dir", kitDir])).code, 0);

  const copyRepo = makeRepo("super-writer");
  const before = fs.existsSync(path.join(copyRepo.kit, MANIFEST_FILE));
  const refused = await kit(["manifest", "--write", "--config", copyRepo.config, "--kit-dir", copyRepo.kit]);
  assert.equal(refused.code, 2, refused.stderr);
  assert.match(refused.stderr, /Only the kit's upstream repo writes manifest\.json/);
  assert.equal(fs.existsSync(path.join(copyRepo.kit, MANIFEST_FILE)), before, "nothing written");
  assert.throws(() => writeManifest({ kitDir: copyRepo.kit, config: COPY }), (error) => error.code === "manifest-in-copy" && error.exit === 2);
  assert.throws(() => writeManifest({ kitDir: copyRepo.kit, config: null }), (error) => error.exit === 2);
});

/** git in a temp repo with no global or system config. */
const gitIn = (root) => (...args) => {
  const result = spawnSync("git", args, {
    cwd: root, encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "kit test", GIT_AUTHOR_EMAIL: "kit-test@example.invalid", GIT_COMMITTER_NAME: "kit test", GIT_COMMITTER_EMAIL: "kit-test@example.invalid",
    },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
};

test("C5 manifest --write refuses a kit file git does not track, so a clean checkout of the upstream never fails check-copy", async () => {
  const { repo, kit: kitDir, config } = makeRepo("super-outer");
  const git = gitIn(repo);
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, ".gitignore"), "*.log\n");
  git("add", "-A");
  git("commit", "-q", "-m", "kit");
  assert.deepEqual(untrackedKitFiles({ kitDir }), []);

  // An ignored stray file is refused, by the function and through the CLI, and nothing is written.
  fs.writeFileSync(path.join(kitDir, "lib", "debug.log"), "stray\n");
  assert.throws(() => writeManifest({ kitDir, config: UPSTREAM }), (error) => error.code === "untracked-kit-files" && error.exit === 1 && error.details.paths.join() === "lib/debug.log");
  assert.equal(fs.existsSync(path.join(kitDir, MANIFEST_FILE)), false, "nothing written");
  const refused = await kit(["manifest", "--write", "--config", config, "--kit-dir", kitDir]);
  assert.equal(refused.code, 1, refused.stderr);
  assert.match(refused.stderr, /not tracked by git.*lib\/debug\.log/);
  assert.equal(fs.existsSync(path.join(kitDir, MANIFEST_FILE)), false, "nothing written by the CLI either");
  fs.rmSync(path.join(kitDir, "lib", "debug.log"));

  // A new file never added is refused too; once added (staged), it is listed.
  fs.writeFileSync(path.join(kitDir, "lib", "c.mjs"), "export const c = 3;\n");
  assert.throws(() => writeManifest({ kitDir, config: UPSTREAM }), (error) => error.code === "untracked-kit-files" && error.details.paths.join() === "lib/c.mjs");
  git("add", "harness-kit/lib/c.mjs");
  const manifest = writeManifest({ kitDir, config: UPSTREAM });
  assert.ok(Object.hasOwn(manifest.files, "lib/c.mjs"));
  git("add", "-A");
  git("commit", "-q", "-m", "manifest");

  // What a clean checkout gets passes check-copy.
  const clone = makeTempDir("kit-c5-clone-");
  gitIn(clone)("clone", "-q", repo, "checkout");
  assert.deepEqual(codes(checkCopy({ kitDir: path.join(clone, "checkout", "harness-kit") })), []);

  // Outside any git work tree there is no checkout to differ from, so the manifest is written.
  assert.equal(untrackedKitFiles({ kitDir: makeKit() }), null);
  // A git failure inside a work tree is an error, never a silent write.
  const broken = (command, args) => (args[0] === "rev-parse" ? { status: 0, stdout: "true\n" } : { status: 128, stdout: "", stderr: "fatal: index file corrupt" });
  assert.throws(() => writeManifest({ kitDir, config: UPSTREAM, run: broken }), (error) => error.code === "git-failed" && /index file corrupt/.test(error.message));
});

test("buildManifest: kit_version from VERSION, every file hashed by raw bytes, keys in byte order", () => {
  const dir = makeKit();
  fs.writeFileSync(path.join(dir, "lib", "Z.mjs"), Buffer.from([0x00, 0xff, 0x0d, 0x0a]));
  const manifest = buildManifest({ kitDir: dir });
  assert.equal(manifest.kit_version, "1.0.0");
  assert.equal(manifest.schema, "harness-kit/manifest@1");
  assert.deepEqual(Object.keys(manifest.files), [".gitattributes", "VERSION", "bin/kit.mjs", "lib/Z.mjs", "lib/a.mjs", "lib/b.mjs", "schemas/deep/x.schema.json"]);
  assert.equal(manifest.files["lib/Z.mjs"], sha256Hex(Buffer.from([0x00, 0xff, 0x0d, 0x0a])));
  fs.rmSync(path.join(dir, "VERSION"));
  assert.throws(() => buildManifest({ kitDir: dir }), (error) => error.code === "version-missing");
});
