// Every major version is also a CI overhaul: a major bump in the project's own
// version or in a direct dependency adds the overhaul to the release record as
// a required step, once, and the step stays open until it is evidenced.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runCli } from "../src/cli.mjs";
import { detectMajorBump, isMajorBump, projectVersion, releaseCheck } from "../src/major-version.mjs";
import { OBLIGATIONS_PATH, openObligations } from "../src/sequencing.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const repo = (files) => {
  const dir = fs.realpathSync(tempDir("so-major-"));
  const g = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-q", "-b", "main");
  const write = (more) => {
    for (const [file, text] of Object.entries(more)) {
      fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
  };
  write(files);
  g("add", "-A");
  g("commit", "-qm", "main");
  g("checkout", "-q", "-b", "release");
  return { dir, g, write };
};

const pkg = (version, deps = {}) => `${JSON.stringify({ name: "app", version, dependencies: deps }, null, 2)}\n`;
const lock = (versions) => `${JSON.stringify({ lockfileVersion: 3, packages: Object.fromEntries(Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }])) }, null, 2)}\n`;

test("a breaking step is the major number, or the minor one before 1.0", () => {
  assert.equal(isMajorBump("6.11.3", "7.0.0"), true);
  assert.equal(isMajorBump("1.4.0", "1.5.0"), false);
  assert.equal(isMajorBump("0.4.0", "0.5.0"), true);
  assert.equal(isMajorBump("0.4.0", "0.4.9"), false);
  assert.equal(isMajorBump("2.0.0", "1.9.0"), false);
  assert.equal(isMajorBump("^18.2.0", "^19.0.0"), true);
  assert.equal(isMajorBump("not a version", "2.0.0"), false);
});

test("the project's own version is read from each kind of version file", () => {
  assert.equal(projectVersion("package.json", pkg("3.2.1")), "3.2.1");
  assert.equal(projectVersion("pyproject.toml", '[build-system]\nrequires = []\n\n[project]\nname = "x"\nversion = "0.9.0"\n'), "0.9.0");
  assert.equal(projectVersion("pyproject.toml", '[tool.poetry]\nname = "x"\nversion = "2.1.0"\n'), "2.1.0");
  assert.equal(projectVersion("Cargo.toml", '[package]\nname = "x"\nversion = "1.0.0"\n[dependencies]\nserde = "1"\n'), "1.0.0");
  assert.equal(projectVersion("package.json", "{ broken"), null);
});

test("a major bump in the lockfile is seen even when the manifest's range did not change", () => {
  const { dir, write } = repo({ "package.json": pkg("1.0.0", { react: "*" }), "package-lock.json": lock({ react: "18.3.1" }) });
  write({ "package-lock.json": lock({ react: "19.0.0" }) });
  const bump = detectMajorBump(dir);
  assert.equal(bump.major, true);
  assert.deepEqual(bump.dependencies.map((item) => [item.name, item.from, item.to]), [["react", "18.3.1", "19.0.0"]]);
  assert.deepEqual(bump.project, []);
});

test("a major version adds the CI overhaul to the release record once, and it stays open until evidenced", () => {
  const { dir, write } = repo({ "package.json": pkg("6.11.3") });
  write({ "package.json": pkg("7.0.0") });
  const first = releaseCheck(dir);
  assert.equal(first.major, true);
  assert.equal(first.required_steps.length, 1);
  assert.equal(first.required_steps[0].recorded, true);
  const open = openObligations(dir);
  assert.equal(open.length, 1);
  assert.equal(open[0].status, "UNPROVEN");
  const before = fs.readFileSync(path.join(dir, OBLIGATIONS_PATH), "utf8");
  const second = releaseCheck(dir);
  assert.equal(second.required_steps[0].recorded, false);
  assert.equal(fs.readFileSync(path.join(dir, OBLIGATIONS_PATH), "utf8"), before);
});

test("a release with no major change writes nothing", () => {
  const { dir, write } = repo({ "package.json": pkg("1.4.0", { lodash: "^4.17.0" }) });
  write({ "package.json": pkg("1.5.0", { lodash: "^4.18.0" }) });
  const result = releaseCheck(dir);
  assert.equal(result.major, false);
  assert.deepEqual(result.required_steps, []);
  assert.equal(fs.existsSync(path.join(dir, ".engineering")), false);
});

test("the release command compares with the base it is given", async () => {
  const { dir, g, write } = repo({ "package.json": pkg("1.0.0") });
  write({ "package.json": pkg("1.1.0") });
  g("commit", "-qam", "minor");
  g("tag", "v1.1.0");
  write({ "package.json": pkg("2.0.0") });
  const env = isolatedEnv({ HARNESS_KIT_TEST: "1" });
  let out = "";
  const code = await runCli(["release", "check", dir, "--base", "v1.1.0"], { cwd: os.tmpdir(), env, stdout: { write: (text) => { out += text; } }, stderr: { write: () => {} } });
  assert.equal(code, 0);
  const result = JSON.parse(out);
  assert.equal(result.main, "v1.1.0");
  assert.deepEqual(result.project.map((item) => [item.from, item.to]), [["1.1.0", "2.0.0"]]);
});

// Projects that are not npm: each lockfile, manifest and runtime pin is read,
// and a file that changed but could not be read is named, never passed over.
const majorOf = (files, changes) => {
  const { dir, write } = repo(files);
  write(changes);
  return detectMajorBump(dir);
};
const names = (bump) => bump.dependencies.map((item) => [item.name, item.from, item.to]);
const uvLock = (version) => `version = 1\nrequires-python = ">=3.11"\n\n[[package]]\nname = "flask"\nversion = "${version}"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "werkzeug"\nversion = "3.0.1"\n`;

test("a major upgrade in a Python project is seen in uv.lock, poetry.lock and the pyproject ranges", () => {
  const uv = majorOf(
    { "pyproject.toml": '[project]\nname = "app"\nversion = "1.0.0"\ndependencies = [\n  "flask>=2.3,<3",\n  "werkzeug>=3",\n]\n', "uv.lock": uvLock("2.3.3") },
    { "pyproject.toml": '[project]\nname = "app"\nversion = "1.0.0"\ndependencies = [\n  "flask>=3.0,<4",\n  "werkzeug>=3",\n]\n', "uv.lock": uvLock("3.0.2") },
  );
  assert.equal(uv.major, true);
  assert.deepEqual(names(uv), [["flask", "2.3.3", "3.0.2"]]);
  assert.equal(uv.not_read, undefined);
  const poetry = majorOf(
    { "pyproject.toml": '[tool.poetry]\nname = "app"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\npython = "^3.11"\npydantic = "^1.10"\n', "poetry.lock": '[[package]]\nname = "pydantic"\nversion = "1.10.13"\n' },
    { "pyproject.toml": '[tool.poetry]\nname = "app"\nversion = "1.0.0"\n\n[tool.poetry.dependencies]\npython = "^3.11"\npydantic = { version = "^2.5", extras = ["email"] }\n', "poetry.lock": '[[package]]\nname = "pydantic"\nversion = "2.5.2"\n' },
  );
  assert.deepEqual(names(poetry), [["pydantic", "1.10.13", "2.5.2"]]);
  const ranges = majorOf({ "requirements.txt": "SQLAlchemy>=1.4,<2\n" }, { "requirements.txt": "SQLAlchemy>=2.0\n" });
  assert.deepEqual(names(ranges), [["sqlalchemy", "1.4", "2.0"]]);
});

test("a major upgrade is seen in Cargo.lock, go.mod, pnpm-lock.yaml and yarn.lock", () => {
  const cargo = majorOf(
    { "Cargo.toml": '[package]\nname = "app"\nversion = "1.0.0"\n\n[dependencies]\ntokio = { version = "0.2", features = ["full"] }\n', "Cargo.lock": 'version = 3\n\n[[package]]\nname = "tokio"\nversion = "0.2.25"\n' },
    { "Cargo.toml": '[package]\nname = "app"\nversion = "1.0.0"\n\n[dependencies]\ntokio = { version = "1", features = ["full"] }\n', "Cargo.lock": 'version = 3\n\n[[package]]\nname = "tokio"\nversion = "1.35.1"\n' },
  );
  assert.deepEqual(names(cargo), [["tokio", "0.2.25", "1.35.1"]]);
  const go = majorOf(
    { "go.mod": "module example.com/app\n\ngo 1.21\n\nrequire (\n\tgithub.com/acme/web/v4 v4.11.0\n\tgithub.com/acme/log v1.2.0 // indirect\n)\n" },
    { "go.mod": "module example.com/app\n\ngo 1.22\n\nrequire (\n\tgithub.com/acme/web/v5 v5.0.1\n\tgithub.com/acme/log v1.2.0 // indirect\n)\n" },
  );
  assert.deepEqual(names(go), [["github.com/acme/web", "4.11.0", "5.0.1"]]);
  const pnpm = (version) => `lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      vue:\n        specifier: '*'\n        version: ${version}\n\n  packages/docs:\n    dependencies:\n      vue:\n        specifier: '*'\n        version: 2.7.0\n`;
  const pnpmBump = majorOf({ "package.json": pkg("1.0.0", { vue: "*" }), "pnpm-lock.yaml": pnpm("3.3.0") }, { "pnpm-lock.yaml": pnpm("4.0.1") });
  assert.deepEqual(names(pnpmBump), [["vue", "3.3.0", "4.0.1"]]);
  const yarn = (version) => `# yarn lockfile v1\n\n\nvue@*:\n  version "${version}"\n  resolved "https://registry.yarnpkg.com/vue/-/vue-${version}.tgz"\n`;
  const yarnBump = majorOf({ "package.json": pkg("1.0.0", { vue: "*" }), "yarn.lock": yarn("3.3.0") }, { "yarn.lock": yarn("4.0.1") });
  assert.deepEqual(names(yarnBump), [["vue", "3.3.0", "4.0.1"]]);
  const berry = (version) => `__metadata:\n  version: 8\n\n"vue@npm:*":\n  version: ${version}\n  resolution: "vue@npm:${version}"\n`;
  assert.deepEqual(names(majorOf({ "package.json": pkg("1.0.0", { vue: "*" }), "yarn.lock": berry("3.3.0") }, { "yarn.lock": berry("4.0.1") })), [["vue", "3.3.0", "4.0.1"]]);
});

test("a runtime upgrade is seen in engines, .nvmrc, .python-version and requires-python, and Python's minor number counts", () => {
  const engines = (node) => `${JSON.stringify({ name: "app", version: "1.0.0", engines: { node } }, null, 2)}\n`;
  assert.deepEqual(names(majorOf({ "package.json": engines(">=18") }, { "package.json": engines(">=20") })), [["node", "18", "20"]]);
  assert.deepEqual(names(majorOf({ ".nvmrc": "v18.19.0\n" }, { ".nvmrc": "v20.11.0\n" })), [["node", "18.19.0", "20.11.0"]]);
  assert.deepEqual(names(majorOf({ ".python-version": "3.11.7\n" }, { ".python-version": "3.12.1\n" })), [["python", "3.11.7", "3.12.1"]]);
  assert.deepEqual(names(majorOf({ ".python-version": "3.12.0\n" }, { ".python-version": "3.12.1\n" })), []);
  const requires = (spec) => `[project]\nname = "app"\nversion = "1.0.0"\nrequires-python = "${spec}"\n`;
  assert.deepEqual(names(majorOf({ "pyproject.toml": requires(">=3.10") }, { "pyproject.toml": requires(">=3.12") })), [["python", "3.10", "3.12"]]);
});

test("a version file that changed but could not be read is named, and the release check never says no overhaul is needed", () => {
  const { dir, write } = repo({ ".nvmrc": "lts/iron\n", "Podfile.lock": "PODS:\n  - Thing (1.0.0)\n", "flake.lock": "{}\n" });
  write({ ".nvmrc": "lts/jod\n", "flake.lock": '{ "nodes": {} }\n' });
  const result = releaseCheck(dir);
  assert.equal(result.major, false);
  assert.deepEqual([...(result.not_read ?? []), ...(result.unparsed ?? [])].sort(), [".nvmrc", "flake.lock"]);
  assert.doesNotMatch(result.says, /needs no CI overhaul/);
  assert.match(result.says, /by hand/);
  assert.match(result.says, /flake\.lock/);
  // A file that could not be read but did not change cannot hide an upgrade.
  const quiet = repo({ "flake.lock": "{}\n", "package.json": pkg("1.0.0") });
  quiet.write({ "package.json": pkg("1.1.0") });
  const calm = releaseCheck(quiet.dir);
  assert.equal(calm.not_read, undefined);
  assert.match(calm.says, /needs no CI overhaul/);
});
