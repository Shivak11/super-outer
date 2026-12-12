/**
 * lib/config.mjs (DESIGN.md §3.3; planted faults K1–K4 in §13). Temporary
 * homes only; the real home and the real machine config are never read.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  CONFIG_FILE, configProblems, effectiveSkills, findConfig, ghAccount, hostsInUse, kitDir, loadConfig, loadMachineConfig,
  machineConfigPath, pluginVersion,
} from "../lib/config.mjs";
import { stageRootFor } from "../lib/install.mjs";
import { loadSchema, validate } from "../lib/schema.mjs";
import { KitError } from "../lib/util.mjs";
import { cleanup, makeTempDir, makeTempHome } from "./helpers/tmp.mjs";

after(cleanup);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures", "configs");
const DRAFTS = ["shva", "super-design", "super-outer", "super-writer"];
const readDraft = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.kit.config.json`), "utf8"));

/** Writes `config` at <repo>/<plugin_root>/kit.config.json and returns that file. */
function placeConfig(repo, config) {
  const dir = config.plugin.plugin_root === "." ? repo : path.join(repo, ...config.plugin.plugin_root.split("/"));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, CONFIG_FILE);
  fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  return file;
}

const writeMachine = (configHome, value) => {
  const file = path.join(configHome, "harness-kit", "machine.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
};

const rejects = (fn, code, exit) => assert.throws(fn, (error) => {
  assert.ok(error instanceof KitError, `expected KitError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code);
  assert.equal(error.exit, exit);
  return true;
});

test("K1 the four draft configs validate and load: frozen, roots placed, version files read", () => {
  const { env, home } = makeTempHome();
  const schema = loadSchema("kit-config");
  for (const name of DRAFTS) {
    const raw = readDraft(name);
    assert.deepEqual(validate(schema, raw), [], `${name} matches kit-config.schema.json`);
    assert.deepEqual(configProblems(raw), [], `${name} passes the cross-checks`);
    const repo = makeTempDir(`kit-config-${name}-`);
    const file = placeConfig(repo, raw);
    const config = loadConfig({ file, env });
    assert.equal(config.plugin.id, name);
    assert.equal(config._file, file);
    assert.equal(config._pluginRoot, path.dirname(file));
    assert.equal(config._repoRoot, repo, `${name}: plugin_root ${raw.plugin.plugin_root} walks back to the repo root`);
    assert.equal(config.install.marketplace.stage_root, raw.install.marketplace.stage_root, `${name}: stage_root keeps its "~" for the install home`);
    assert.ok(stageRootFor({ config, home, env }).startsWith(`${home}${path.sep}`), `${name}: stage_root is under the install home`);
    assert.ok(Object.isFrozen(config) && Object.isFrozen(config.ci.test_groups) && Object.isFrozen(config.skills.required), `${name} is deep-frozen`);
    assert.throws(() => { config.plugin.id = "changed"; }, TypeError);
    assert.throws(() => { config.skills.required.push("x"); }, TypeError);
    const manifest = path.join(config._pluginRoot, raw.plugin.version_files[0]);
    fs.mkdirSync(path.dirname(manifest), { recursive: true });
    fs.writeFileSync(manifest, JSON.stringify({ name, version: "9.8.7" }));
    assert.equal(pluginVersion(config), "9.8.7");
  }
  assert.deepEqual(readDraft("shva").plugin.plugin_root, "shva", "the fixture set includes a nested plugin root");
});

test("the draft fixtures carry config values only: no $comment notes, which would travel to every kit copy", () => {
  // DESIGN.md §14.2: recorded fixtures hold invented content only. The drafts' $comment
  // fields hold build-time observations about one machine, so the copies leave them out.
  const keysAnywhere = (value, found = []) => {
    if (Array.isArray(value)) for (const item of value) keysAnywhere(item, found);
    else if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) { found.push(key); keysAnywhere(child, found); }
    return found;
  };
  const listed = fs.readdirSync(FIXTURES).filter((name) => name.endsWith(".json")).sort();
  assert.deepEqual(listed, DRAFTS.map((draft) => `${draft}.kit.config.json`));
  for (const name of listed) {
    const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
    assert.deepEqual(keysAnywhere(raw).filter((key) => key === "$comment"), [], `${name} has no $comment`);
  }
});

test("K2 an unknown key is refused at the top and nested, naming the key; the file is not changed", () => {
  const { env } = makeTempHome();
  const plants = [
    ["top level", (config) => { config.surprise = true; }, "surprise"],
    ["inside ci", (config) => { config.ci.surprise = 1; }, "surprise"],
    ["inside a host entry", (config) => { config.install.hosts.claude.loaded_by = "x"; }, "loaded_by"],
  ];
  for (const [label, plant, key] of plants) {
    const raw = readDraft("super-writer");
    plant(raw);
    const file = placeConfig(makeTempDir("kit-config-k2-"), raw);
    const before = fs.readFileSync(file);
    assert.throws(() => loadConfig({ file, env }), (error) => {
      assert.ok(error instanceof KitError, label);
      assert.equal(error.code, "config-invalid", label);
      assert.equal(error.exit, 1, label);
      assert.ok(error.details.errors.some((line) => line.includes(key)), `${label}: errors name ${key}: ${error.details.errors.join(" | ")}`);
      return true;
    });
    assert.deepEqual(fs.readFileSync(file), before, `${label}: the config file is unchanged`);
  }
});

test("K3 ~ in stage_root is the install home (--home), never the HOME of the process that loaded the config", () => {
  const { env, home } = makeTempHome();
  const trial = makeTempHome({ prefix: "kit-config-k3-trial-" });
  for (const name of DRAFTS) {
    const raw = readDraft(name);
    const config = loadConfig({ file: placeConfig(makeTempDir("kit-config-k3-"), raw), env });
    assert.ok(raw.install.marketplace.stage_root.startsWith("~/"));
    assert.equal(stageRootFor({ config, home, env }), path.join(home, raw.install.marketplace.stage_root.slice(2)));
    assert.equal(stageRootFor({ config, home: trial.home, env }), path.join(trial.home, raw.install.marketplace.stage_root.slice(2)), `${name}: a --home install stages in that home`);
  }
});

test("K4 machine not_used removes a skill from required, lists it, and ignores names the plugin does not ship", () => {
  const { env, configHome } = makeTempHome();
  const config = loadConfig({ file: placeConfig(makeTempDir("kit-config-k4-"), readDraft("shva")), env });
  writeMachine(configHome, { schema_version: "1.0.0", not_used: { shva: ["meditate", "no-such-skill"], "super-design": ["build-dashboard"] } });
  const machine = loadMachineConfig({ env, config });
  const skills = effectiveSkills(config, machine);
  assert.ok(config.skills.required.includes("meditate"));
  assert.ok(!skills.required.includes("meditate"), "meditate left required");
  assert.deepEqual(skills.not_used, ["meditate"]);
  assert.equal(skills.required.length, config.skills.required.length - 1);
  assert.deepEqual(skills.required, config.skills.required.filter((skill) => skill !== "meditate"), "order kept");
  assert.deepEqual(skills.optional, []);
  const none = effectiveSkills(config, loadMachineConfig({ env: { ...env, HARNESS_KIT_CONFIG_HOME: makeTempDir("kit-empty-config-") }, config }));
  assert.deepEqual(none, { required: [...config.skills.required], optional: [], not_used: [] });
});

test("effectiveSkills: a not-used optional skill is listed and stays optional", () => {
  const config = { plugin: { id: "p" }, skills: { required: ["a", "b"], optional: ["c"] } };
  assert.deepEqual(effectiveSkills(config, { not_used: { p: ["c", "b"] } }), { required: ["a"], optional: ["c"], not_used: ["b", "c"] });
});

test("findConfig: explicit file, else <kit>/../kit.config.json; missing is a usage error (exit 2)", () => {
  const repo = makeTempDir("kit-find-");
  const kit = path.join(repo, "harness-kit");
  fs.mkdirSync(kit);
  rejects(() => findConfig({ kitDir: kit }), "config-missing", 2);
  const file = placeConfig(repo, readDraft("super-writer"));
  assert.equal(findConfig({ kitDir: kit }), file);
  assert.equal(findConfig({ explicit: "kit.config.json", kitDir: "/nowhere", cwd: repo }), file);
  rejects(() => findConfig({ explicit: path.join(repo, "nope.json"), kitDir: kit }), "config-missing", 2);
  rejects(() => findConfig({ explicit: repo, kitDir: kit }), "config-missing", 2);
});

test("loadConfig: missing file exit 2; bad JSON exit 1; inconsistent config refused", () => {
  const { env } = makeTempHome();
  const repo = makeTempDir("kit-load-");
  rejects(() => loadConfig({ file: path.join(repo, "absent.json"), env }), "config-missing", 2);
  const broken = path.join(repo, "broken.json");
  fs.writeFileSync(broken, "{ not json");
  rejects(() => loadConfig({ file: broken, env }), "config-unreadable", 1);
  const raw = readDraft("super-writer");
  raw.ci.always = ["kit", "no-such-group"];
  assert.throws(() => loadConfig({ file: placeConfig(makeTempDir("kit-load-x-"), raw), env }), (error) => {
    assert.equal(error.code, "config-invalid");
    assert.ok(error.details.errors.some((line) => line.includes("no-such-group")));
    return true;
  });
});

test("configProblems: each cross-check catches its planted fault", () => {
  const plants = [
    ["always group", (c) => { c.ci.always.push("ghost"); }, "ghost"],
    ["required and optional overlap", (c) => { c.skills.optional = [c.skills.required[0]]; }, "both required and optional"],
    ["plugin id prefix", (c) => { c.install.hosts.claude.plugin_id = "other@shva"; }, "does not start with"],
    ["marketplace suffix", (c) => { c.install.hosts.codex.plugin_id = "shva@elsewhere"; }, "does not use the marketplace"],
    ["live CI job in no lane", (c) => { c.ci.status = "live"; c.ci.required_jobs.push("Mystery"); }, "Mystery"],
    ["ssh without url", (c) => { delete c.github.ssh_url; }, "ssh_url"],
    ["required_for unknown skill", (c) => { c.binaries.push({ name: "x", required: false, required_for: ["nope"], why: "planted fault" }); }, "nope"],
    ["canary unknown skill", (c) => { c.doctor.canary.expect_skill = "nope-two"; }, "nope-two"],
  ];
  for (const [label, plant, needle] of plants) {
    const raw = readDraft("shva");
    assert.deepEqual(configProblems(raw), []);
    plant(raw);
    const problems = configProblems(raw);
    assert.ok(problems.some((line) => line.includes(needle)), `${label}: ${problems.join(" | ")}`);
  }
  const bundle = readDraft("super-outer");
  delete bundle.ci.artifact;
  assert.ok(configProblems(bundle).some((line) => line.includes("ci.artifact")));
  const noFetch = readDraft("super-writer");
  noFetch.github.fetch = ["github-artifact"];
  assert.ok(configProblems(noFetch).some((line) => line.includes("ssh or https-gh")));
});

test("loadMachineConfig: a missing file gives the DESIGN.md defaults, still valid against the schema", () => {
  const { env, configHome } = makeTempHome();
  const config = loadConfig({ file: placeConfig(makeTempDir("kit-machine-"), readDraft("shva")), env });
  assert.equal(machineConfigPath({ env }), path.join(configHome, "harness-kit", "machine.json"));
  const machine = loadMachineConfig({ env, config });
  assert.deepEqual(JSON.parse(JSON.stringify(machine)), {
    hosts: "auto",
    fetch: ["ssh", "https-gh"],
    self_update: { mode: "auto", schedule: { hour: 7, minute: 30 } },
    not_used: {},
    trigger: { codex_auth: "copy", budget_usd: 8, per_case_usd: 0.25, codex_max_cases: 150 },
    owner_display_name: "owner",
  });
  assert.deepEqual(validate(loadSchema("machine-config"), machine), []);
  assert.ok(Object.isFrozen(machine.trigger));
  assert.equal(loadMachineConfig({ env }).fetch, undefined, "no config, no fetch default");
});

test("loadMachineConfig: given values win, partial objects are filled, a keychain service means api-key", () => {
  const { env, configHome } = makeTempHome();
  writeMachine(configHome, {
    machine: "mini", hosts: ["codex"], fetch: ["https-gh"], self_update: { schedule: { hour: 6 } },
    trigger: { codex_keychain_service: "codex-api", budget_usd: 2 }, gh_accounts: { ExampleOrg: "OtherAccount" },
  });
  const machine = loadMachineConfig({ env });
  assert.deepEqual(machine.hosts, ["codex"]);
  assert.deepEqual(machine.fetch, ["https-gh"]);
  assert.deepEqual(machine.self_update, { mode: "auto", schedule: { hour: 6, minute: 30 } });
  assert.equal(machine.trigger.codex_auth, "api-key");
  assert.equal(machine.trigger.budget_usd, 2);
  assert.equal(machine.trigger.per_case_usd, 0.25);
  assert.equal(machine.owner_display_name, "owner");
  assert.deepEqual(validate(loadSchema("machine-config"), machine), []);
  const config = { github: { repo: "ExampleOrg/example-repo", account: "ExampleOrg" } };
  assert.equal(ghAccount(config, machine), "OtherAccount");
  assert.equal(ghAccount(config, {}), "ExampleOrg");
  assert.equal(ghAccount({ github: { repo: "SecondOrg/second-repo", account: "SecondAccount" } }, machine), "SecondAccount");
});

test("loadMachineConfig: bad JSON or a schema fault is refused (exit 1), never silently replaced by defaults", () => {
  const { env, configHome } = makeTempHome();
  writeMachine(configHome, "{ nope");
  rejects(() => loadMachineConfig({ env }), "machine-config-unreadable", 1);
  writeMachine(configHome, { not_used: { shva: ["Bad Name"] } });
  rejects(() => loadMachineConfig({ env }), "machine-config-invalid", 1);
  writeMachine(configHome, { surprise: true });
  rejects(() => loadMachineConfig({ env }), "machine-config-invalid", 1);
});

test("hostsInUse: the machine's list, else every present host, always claude then codex", () => {
  const discovered = { codex: { present: true }, claude: { present: true } };
  assert.deepEqual(hostsInUse({ hosts: "auto" }, discovered), ["claude", "codex"]);
  assert.deepEqual(hostsInUse({}, { claude: { present: false }, codex: { present: true } }), ["codex"]);
  assert.deepEqual(hostsInUse({ hosts: ["codex", "claude"] }, {}), ["claude", "codex"]);
  assert.deepEqual(hostsInUse({ hosts: ["codex"] }, discovered), ["codex"]);
  assert.deepEqual(hostsInUse({ hosts: "auto" }, ["codex"]), ["codex"]);
  assert.deepEqual(hostsInUse(undefined, {}), []);
});

test("pluginVersion: the first readable version file wins; none gives null", () => {
  const root = makeTempDir("kit-version-");
  const config = { _pluginRoot: root, plugin: { version_files: ["missing.json", "broken.json", "b.json", "c.json"] } };
  fs.writeFileSync(path.join(root, "broken.json"), "{");
  fs.writeFileSync(path.join(root, "b.json"), JSON.stringify({ version: "1.2.3" }));
  fs.writeFileSync(path.join(root, "c.json"), JSON.stringify({ version: "4.5.6" }));
  assert.equal(pluginVersion(config), "1.2.3");
  assert.equal(pluginVersion(config, { root: makeTempDir("kit-version-empty-") }), null);
});

test("kitDir is the harness-kit folder that holds this module", () => {
  assert.equal(kitDir(), path.dirname(HERE));
  assert.ok(fs.existsSync(path.join(kitDir(), "VERSION")));
});
