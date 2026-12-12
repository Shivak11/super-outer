// The mutation runner (scripts/mutation.mjs) that proves the 7.0 CI overhaul's
// removals (plan section 9 step 3): its operators make valid code, the sample
// takes the same lines in any commit, coverage picks the files that run a
// site, two runs compare site by site, and every answer key still fits the
// code it is replayed against.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import { tempDirFor } from "./helpers/temp-dir.mjs";
import {
  CONFIG_FILE, KEYS_FILE, OPERATORS, applySite, candidateMatcher, compareRuns, executedSites, filesReaching, findRegions,
  keySites, mutationSites, referenceRates, runKeys, runnerTests, sampleSites, samplingRates, summarise, testEnv, tokenize,
} from "../scripts/mutation.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const SAMPLE = `
// a comment with "quotes" and if (x) inside
const limit = 3;
function check(items, flag) {
  if (items.length > limit && flag === true) return "many";
  while (items.length < 2) items.push(0);
  const ratio = items.length / limit / 2;
  const re = /a\\/b[/]c/g;
  const message = \`count \${items.length > 1 ? "x" : \`y\${"}"}\`} done\`;
  log(message, ratio, re);
  if (!flag) {
    return;
  }
  return { ok: items.length >= 1, text: 'plain' };
}
function log() {}
`;

test("the tokenizer keeps strings, template literals, regular expressions and comments whole", () => {
  const tokens = tokenize(SAMPLE);
  assert.ok(!tokens.some((token) => token.value.includes("comment")), "comments are dropped");
  assert.deepEqual(tokens.filter((token) => token.type === "regex").map((token) => token.value), ["/a\\/b[/]c/g"]);
  const template = tokens.find((token) => token.type === "tmpl");
  assert.equal(template.value, "`count ${items.length > 1 ? \"x\" : `y${\"}\"}`} done`", "nested templates and a brace in a string stay inside");
  // A slash after a name or a closing bracket divides.
  assert.equal(tokens.filter((token) => token.value === "/").length, 2);
  assert.deepEqual(tokens.filter((token) => token.type === "str").map((token) => token.value), ["\"many\"", "'plain'"]);
});

test("each operator finds its sites, and every mutant of the sample still compiles", () => {
  const sites = mutationSites(SAMPLE);
  const byOp = (op) => sites.filter((site) => site.op === op);
  for (const op of OPERATORS) assert.ok(byOp(op).length > 0, `${op} has a site`);
  assert.deepEqual(byOp("negate-condition").map((site) => site.replacement), [
    "!(items.length > limit && flag === true)", "!(items.length < 2)", "!(!flag)",
  ]);
  assert.deepEqual(byOp("swap-comparison").map((site) => site.replacement), ["<=", "!==", ">=", "<"]);
  assert.deepEqual(byOp("drop-return").map((site) => site.replacement), ["return undefined", ";", "return undefined"]);
  assert.deepEqual(byOp("remove-call").map((site) => SAMPLE.slice(site.start, site.end)), ["items.push(0)", "log(message, ratio, re)"]);
  const constants = byOp("replace-constant").map((site) => `${SAMPLE.slice(site.start, site.end)}->${site.replacement}`);
  assert.ok(constants.includes("3->4") && constants.includes("true->false") && constants.includes("'plain'->\"\"") && constants.includes("/a\\/b[/]c/g->/(?!)/g"), constants.join(", "));
  assert.ok(!constants.some((entry) => entry.startsWith("ok") || entry.startsWith("text")), "object keys are not constants");
  for (const site of sites) {
    assert.doesNotThrow(() => new vm.Script(applySite(SAMPLE, site)), `${site.op} at line ${site.line} compiles`);
  }
});

test("a module's sites can be limited to named functions and an anchored block", () => {
  const source = "const a = (x) => { if (x) return 1; return 2; };\nfunction b(y) { return y > 1; }\nconst c = 3;\nif (event === \"Go\") { run(); }\n";
  const tokens = tokenize(source);
  const regions = findRegions(source, tokens, { functions: ["a", "b"], blocks: ["if (event === \"Go\")"] });
  assert.deepEqual(regions.map((region) => region.name), ["a", "b", "if (event === \"Go\")"]);
  const sites = mutationSites(source, { regions });
  assert.ok(!sites.some((site) => source.slice(site.start, site.end) === "3"), "a constant outside every region is not a site");
  assert.ok(sites.some((site) => site.op === "remove-call" && source.slice(site.start, site.end) === "run()"), "the anchored block is a region");
});

test("the sample takes the same lines in an older commit, whatever moved around them", () => {
  const sites = keySites(mutationSites(SAMPLE));
  const shifted = keySites(mutationSites(`// a new first line\nconst unrelated = 1 + 2;\n${SAMPLE}`));
  const rates = samplingRates(sites, 2);
  const taken = sampleSites(sites, "m.mjs", rates).map((site) => site.key);
  const takenShifted = sampleSites(shifted, "m.mjs", rates).map((site) => site.key).filter((key) => sites.some((site) => site.key === key));
  assert.deepEqual(takenShifted, taken);
  assert.equal(new Set(sites.map((site) => site.key)).size, sites.length, "every site has its own key");
  for (const op of OPERATORS) assert.ok(rates[op] > 0 && rates[op] <= 1, op);
});

test("coverage marks a site as run only when its innermost range ran", () => {
  const functions = [
    { ranges: [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 20, endOffset: 40, count: 0 }] },
    { ranges: [{ startOffset: 50, endOffset: 90, count: 2 }, { startOffset: 60, endOffset: 70, count: 0 }] },
  ];
  assert.deepEqual(executedSites(functions, [10, 25, 55, 65, 95, 150]), [true, false, true, false, true, false]);
});

test("two runs compare on the sites both took, and a lost kill fails the comparison", () => {
  const plan = [{ module: { path: "m.mjs" }, sampled: [{}, {}, {}], total: 9 }];
  const record = (key, status) => ({ module: "m.mjs", key, op: "swap-comparison", line: 1, status });
  const before = summarise({ label: "old", plan, sentinel: {}, excluded: [], brokenFiles: [], records: [record("a", "killed"), record("b", "survived"), record("c", "killed"), record("gone", "killed")] });
  const after = summarise({ label: "new", plan, sentinel: {}, excluded: [], brokenFiles: [], records: [record("a", "killed"), record("b", "killed"), record("c", "survived"), record("added", "survived")] });
  assert.equal(before.modules["m.mjs"].score, 75);
  const result = compareRuns(before, after);
  assert.deepEqual(result.total, { shared: 3, before_killed: 2, after_killed: 2 });
  assert.deepEqual(result.modules["m.mjs"].lost.map((entry) => entry.key), ["c"]);
  assert.equal(result.holds, true, "equal counts hold");
  const worse = summarise({ label: "slim", plan, sentinel: {}, excluded: [], brokenFiles: [], records: [record("a", "survived"), record("b", "survived"), record("c", "survived")] });
  assert.equal(compareRuns(before, worse).holds, false);
});

test("a run that leaves out a module the floor measured, or leaves more than 5% of one not run, does not hold", (t) => {
  const run = (label, statuses, stoppedFor = null) => summarise({
    label, stoppedFor, sentinel: {}, excluded: [], brokenFiles: [],
    plan: Object.entries(statuses).map(([module, list]) => ({ module: { path: module }, sampled: list.map(() => ({})), total: 100 })),
    records: Object.entries(statuses).flatMap(([module, list]) => list.map((status, at) => ({ module, key: `k${at}`, op: "swap-comparison", line: at + 1, status }))),
  });
  const killed = (count) => Array(count).fill("killed");
  const floor = run("floor", { "a.mjs": killed(20), "b.mjs": ["killed", "survived", "killed"] });
  assert.equal(compareRuns(floor, run("nightly", { "a.mjs": killed(20), "b.mjs": ["killed", "survived", "killed"] })).holds, true);

  const missing = compareRuns(floor, run("nightly", { "a.mjs": killed(20) }));
  assert.equal(missing.kills_hold, true, "every shared mutant is still killed");
  assert.deepEqual(missing.incomplete, [{ module: "b.mjs", run: "nightly", why: "missing" }]);
  assert.equal(missing.holds, false);

  const stopped = run("nightly", { "a.mjs": [...killed(18), "not-run", "not-run"], "b.mjs": ["killed", "survived", "killed"] }, "the 120-minute cap");
  const cut = compareRuns(floor, stopped);
  assert.equal(cut.kills_hold, true, "the 18 run are all killed");
  assert.deepEqual(cut.incomplete, [{ module: "a.mjs", run: "nightly", why: "not-run", not_run: 2, mutants: 20 }]);
  assert.equal(cut.holds, false, "2 of 20 not run is more than 5%");
  assert.equal(compareRuns(floor, run("nightly", { "a.mjs": [...killed(19), "not-run"], "b.mjs": ["killed", "survived", "killed"] })).holds, true, "1 of 20 is within 5%");

  // The command the nightly lane runs says so and exits 1.
  const folder = tempDirFor(t, "so-mutation-compare-");
  const file = (name, value) => { fs.writeFileSync(path.join(folder, name), JSON.stringify(value)); return path.join(folder, name); };
  const compare = (after) => spawnSync(process.execPath, [path.join(root, "scripts/mutation.mjs"), "compare", file("floor.json", floor), file("after.json", after)], { encoding: "utf8" });
  const red = compare(stopped);
  assert.equal(red.status, 1, red.stdout + red.stderr);
  assert.match(red.stdout, /a\.mjs: 2 of 20 mutants not run in nightly, more than the 5% allowed/);
  assert.match(red.stdout, /nightly stopped early: the 120-minute cap\./);
  assert.match(red.stdout, /^Does not hold: a module floor measured is missing or mostly not run\.$/m);
  const gone = compare(run("nightly", { "a.mjs": killed(20) }));
  assert.equal(gone.status, 1);
  assert.match(gone.stdout, /b\.mjs: not measured in nightly/);
  const green = compare(run("nightly", { "a.mjs": killed(20), "b.mjs": ["killed", "killed", "killed"] }));
  assert.equal(green.status, 0, green.stdout + green.stderr);
  assert.match(green.stdout, /^Holds: /m);
});

test("removal candidates are matched by file and title, template titles included", (t) => {
  const file = path.join(tempDirFor(t, "so-mutation-candidates-"), "candidates.json");
  fs.writeFileSync(file, JSON.stringify({ candidates: [
    { file: "tests/a.test.mjs", test: "a plain title" },
    { file: "tests/b.test.mjs", test: "${name} uses plain words" },
  ] }));
  const isCandidate = candidateMatcher(file);
  assert.ok(isCandidate("tests/a.test.mjs::0::a plain title"));
  assert.ok(!isCandidate("tests/hooks.test.mjs::0::a plain title"), "the same title in another file is not a candidate");
  assert.ok(isCandidate("tests/b.test.mjs::0::skills/x/SKILL.md uses plain words"));
  assert.ok(!isCandidate("tests/b.test.mjs::0::skills/x/SKILL.md uses long words"));
  assert.equal(candidateMatcher(null)("tests/a.test.mjs::0::a plain title"), false, "no list, no candidates");
});

test("the configured modules and the hook's decision paths are all still there", () => {
  const config = JSON.parse(read(CONFIG_FILE));
  for (const module of config.modules) {
    assert.ok(fs.existsSync(path.join(root, module.path)), module.path);
    const rates = referenceRates(module, root);
    assert.ok(Object.values(rates).some((rate) => rate > 0), `${module.path} has sites`);
    if (module.functions) {
      const source = read(module.path);
      const names = new Set(findRegions(source, tokenize(source), { functions: module.functions, blocks: module.blocks ?? [] }).map((region) => region.name));
      for (const name of [...module.functions, ...(module.blocks ?? [])]) assert.ok(names.has(name), `${module.path}: ${name} is found, so its sites are not silently dropped`);
    }
  }
});

test("every answer key fits the code once, so a nightly replay never skips one silently", () => {
  const { keys } = JSON.parse(read(KEYS_FILE));
  assert.ok(keys.length >= 11);
  const count = (text, part) => text.split(part).length - 1;
  for (const key of keys) {
    assert.match(key.id, /^SO\d{2}$/);
    assert.ok(key.miss && key.fixed_in, `${key.id} says what it was and when it was fixed`);
    assert.ok((key.first ?? []).some((file) => fs.existsSync(path.join(root, file))), `${key.id}: its regression test's file is named under its current name`);
    const fits = key.variants.filter((variant) => variant.every((edit) => fs.existsSync(path.join(root, edit.file)) && count(read(edit.file), edit.find) === 1));
    assert.ok(fits.length > 0, `${key.id}: one variant's every edit finds its text exactly once`);
  }
});

test("a key replay never counts the runner's own key check, so a key whose regression test is a placeholder is missed", async (t) => {
  // The 7.0 final review planted this: the check above fails whenever a key is
  // put back (its text is gone) and passes on the comment-only control, so it
  // was counted as the catch of a key whose real tests had been emptied.
  const base = tempDirFor(t, "so-mutation-keys-");
  const repo = path.join(base, "repo");
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  const git = (...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
  const keys = { keys: [{ id: "SO99", first: ["tests/limit.test.mjs"], variants: [[{ file: "src/limit.mjs", find: "=> 3;", replace: "=> 4;" }]] }] };
  const fitCheck = (header, keysFile) => `${header}
// Reads the key for src/limit.mjs and checks that its text is still there once.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
test("every key fits the code once", () => {
  for (const key of JSON.parse(fs.readFileSync(${keysFile}, "utf8")).keys) for (const edit of key.variants[0]) assert.equal(fs.readFileSync(edit.file, "utf8").split(edit.find).length - 1, 1, key.id);
});
`;
  fs.mkdirSync(repo, { recursive: true });
  git("init", "--quiet");
  write("src/limit.mjs", "export const limit = () => 3;\n");
  write("ci/answer-key-mutants.json", `${JSON.stringify(keys, null, 2)}\n`);
  write("scripts/mutation.mjs", "export const KEYS_FILE = \"ci/answer-key-mutants.json\";\n");
  write("tests/runner.test.mjs", fitCheck("import { KEYS_FILE } from \"../scripts/mutation.mjs\";", "KEYS_FILE"));
  write("tests/keys-named.test.mjs", fitCheck("", "\"ci/answer-key-mutants.json\""));
  const regression = (body) => `import assert from "node:assert/strict";\nimport test from "node:test";\nimport { limit } from "../src/limit.mjs";\n${body}\n`;
  write("tests/limit.test.mjs", regression("test(\"placeholder\", () => assert.equal(typeof limit, \"function\"));"));
  git("add", ".");
  git("commit", "--quiet", "-m", "placeholder");
  const placeholder = git("rev-parse", "HEAD");
  write("tests/limit.test.mjs", regression("test(\"the limit is three\", () => assert.equal(limit(), 3));"));
  git("commit", "--quiet", "-am", "real test");
  const real = git("rev-parse", "HEAD");

  assert.deepEqual(runnerTests(repo), ["tests/keys-named.test.mjs", "tests/runner.test.mjs"], "a file that imports the runner and one that names the keys file");
  assert.deepEqual(filesReaching(repo, ["src/limit.mjs"]), ["tests/keys-named.test.mjs", "tests/limit.test.mjs", "tests/runner.test.mjs"], "both fit checks reach the changed file, as the real one does");
  const replay = (rev, label) => runKeys({ repo, rev, label, keys: path.join(repo, "ci/answer-key-mutants.json"), out: path.join(base, label), temp: path.join(base, "temp"), jobs: 2 });
  const missed = await replay(placeholder, "placeholder");
  assert.deepEqual(missed.runner_tests_not_counted, ["tests/keys-named.test.mjs", "tests/runner.test.mjs"]);
  assert.equal(missed.keys[0].status, "missed", JSON.stringify(missed.keys[0]));
  assert.deepEqual(missed.keys[0].caught_by, []);
  const caught = await replay(real, "real");
  assert.equal(caught.keys[0].status, "caught", JSON.stringify(caught.keys[0]));
  assert.deepEqual(caught.keys[0].caught_by, ["tests/limit.test.mjs::0::the limit is three"]);
});

test("a replayed key runs the suite files that import or name a changed file, nearest first", () => {
  const reached = filesReaching(root, ["src/hook-deadline.mjs"], { withLevels: true });
  const level = new Map(reached.map((entry) => [entry.file, entry.level]));
  assert.equal(level.get("tests/prompt-hook-deadline.test.mjs"), 1, "a test that imports the module is one step away");
  assert.ok(level.get("tests/safety-hook-modes.test.mjs") >= 2, "a test that only starts the hook, which imports it, is further");
  const markdown = filesReaching(root, ["skills/super-outer/references/working-method.md"]);
  assert.ok(markdown.includes("tests/created-item-lifecycle.test.mjs"), "a test that reads a reference by name reaches it");
});

test("tests run with a throwaway home, Jev off and no keys or profile folders from the caller", (t) => {
  const home = path.join(tempDirFor(t, "so-mutation-env-"), "home");
  const made = testEnv(home, {
    PATH: "/bin", HOME: "/real", OPENROUTER_API_KEY: "x", CODEX_HOME: "/real/.codex", XDG_DATA_HOME: "/real/share", NODE_TEST_CONTEXT: "child",
  });
  assert.equal(made.HOME, home);
  assert.ok(fs.existsSync(home), "the home is made");
  assert.equal(made.SUPER_OUTER_JEV, "off");
  assert.equal(made.PATH, "/bin");
  for (const name of ["OPENROUTER_API_KEY", "CODEX_HOME", "XDG_DATA_HOME", "NODE_TEST_CONTEXT"]) assert.equal(made[name], undefined, name);
});
