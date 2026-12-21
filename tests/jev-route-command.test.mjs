// `super-outer route --stdin` asks Jev, as the prompt hook does (7.2). The
// skill falls back to this command when no route arrived with the prompt
// (Codex before the owner reviews its hooks, or the skill on its own), so it
// must give the same reading. A local server stands in for OpenRouter, so no
// test reaches the network, and the CLI runs in this process so the server
// can answer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { runCli } from "../src/cli.mjs";
import { followsOwnSkill } from "../src/jev/route-reading.mjs";
import { routeTask } from "../src/router.mjs";
import { validateSchema } from "../src/schema-validation.mjs";
import { buildQuestions, DESIGN_KEYS, DEPTHS } from "../src/jev/questions.mjs";
import { isolatedEnv } from "./helpers/isolated-env.mjs";
import { json, startServer } from "./helpers/jev-server.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

const ROUTE_SCHEMA = JSON.parse(fs.readFileSync(new URL("../schemas/route-decision.schema.json", import.meta.url), "utf8"));
const FAKE_KEY = ["test", "only", "key", "0123456789"].join("-");

const temporary = (t, prefix) => {
  const directory = tempDir(prefix);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const answersFor = ({ design = false, small = 0.05, depth = "QUICK", confidence = 0.5 } = {}) => {
  const answers = {};
  for (const [key, question] of Object.entries(buildQuestions({ record: true }))) {
    if (question.type === "noul") answers[key] = { type: "noul", noul: 0.05 };
  }
  for (const key of DESIGN_KEYS) answers[key] = { type: "noul", noul: 0.05 };
  answers.surface_made = { type: "noul", noul: design ? 0.95 : 0.05 };
  answers.small_adjustment = { type: "noul", noul: small };
  answers.depth = { type: "choice", choice: depth, confidence, probabilities: Object.fromEntries(DEPTHS.map((d) => [d, d === depth ? confidence : 0])) };
  return answers;
};

const jevServer = async (t, respond) => {
  const server = await startServer(respond);
  t.after(() => server.close());
  return server;
};
const answering = (answers) => (_request, response) => json(response, 200, { model: "typesafe/jev-1.16-20261216", answers, usage: { input_tokens: 2600 } });

const jevOn = (t, server) => isolatedEnv({
  SUPER_OUTER_OPENROUTER_KEY: FAKE_KEY,
  SUPER_OUTER_JEV_ENDPOINT: server.url,
  SUPER_OUTER_CONFIG_DIR: temporary(t, "so-jev-route-config-"),
  SUPER_OUTER_DATA_DIR: temporary(t, "so-jev-route-data-"),
}, { jev: "on" });

const route = async (t, input, env) => {
  const cwd = temporary(t, "so-jev-route-repo-");
  fs.mkdirSync(path.join(cwd, ".git"));
  let out = "";
  let err = "";
  const code = await runCli(["route", "--stdin"], {
    cwd,
    env,
    stdin: (async function* () { yield JSON.stringify(input); })(),
    stdout: { write: (value) => { out += value; } },
    stderr: { write: (value) => { err += value; } },
  });
  assert.equal(code, 0, err);
  return JSON.parse(out);
};

const designPath = (decision) => decision.selected_modules.includes("product-ui-ux-motion")
  && ["new_feature", "major_overhaul", "replacement", "coordinated_cross_system_change"].includes(decision.change_shape?.shape);

test("the route command gives Jev's design path to a request the word lists miss, as the hook does", async (t) => {
  const description = "design the empty state screen for first-time users";
  assert.equal(designPath(routeTask({ description })), false, "the word lists alone miss it");

  const server = await jevServer(t, answering(answersFor({ design: true })));
  const decision = await route(t, { description, typed: description }, jevOn(t, server));

  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].body.model, "typesafe/jev-1.16");
  assert.equal(server.requests[0].body.state, description);
  assert.equal(server.requests[0].headers.authorization, `Bearer ${FAKE_KEY}`);
  assert.ok(designPath(decision), JSON.stringify(decision));
  assert.ok(["FOCUSED", "FULL", "CRITICAL"].includes(decision.mode), decision.mode);
  assert.ok(decision.signals.includes("jev:used"));
  assert.ok(decision.signals.includes("jev:design"));
  assert.deepEqual(validateSchema(ROUTE_SCHEMA, decision), [], "Jev's reading keeps the route-decision shape");
});

test("a no from Jev is stated in the route, so a reader knows the design path does not apply", async (t) => {
  const description = "Add padding to the settings screen";
  assert.ok(designPath(routeTask({ description })), "the word lists read a design path");
  const server = await jevServer(t, answering(answersFor({ design: false, small: 0.9 })));
  const decision = await route(t, { description, typed: description }, jevOn(t, server));
  assert.equal(server.requests.length, 1);
  assert.ok(decision.signals.includes("jev:used"));
  assert.ok(decision.signals.includes("jev:no-design"));
  assert.ok(!decision.signals.includes("jev:design"));
  assert.deepEqual(validateSchema(ROUTE_SCHEMA, decision), []);
});

test("with Jev off, failing or refusing, the route is the word router's own and nothing extra is sent", async (t) => {
  const description = "design the empty state screen for first-time users";
  const words = routeTask({ description });

  const unused = await jevServer(t, answering(answersFor({ design: true })));
  assert.deepEqual(await route(t, { description, typed: description }, isolatedEnv({ SUPER_OUTER_JEV_ENDPOINT: unused.url })), words, "Jev off");
  const off = isolatedEnv({ SUPER_OUTER_OPENROUTER_KEY: FAKE_KEY, SUPER_OUTER_JEV_ENDPOINT: unused.url });
  assert.deepEqual(await route(t, { description, typed: description }, off), words, "SUPER_OUTER_JEV=off with a key");
  assert.equal(unused.requests.length, 0);

  const broken = await jevServer(t, (_request, response) => json(response, 500, { error: "down" }));
  assert.deepEqual(await route(t, { description, typed: description }, jevOn(t, broken)), words, "a failed call");
  assert.equal(broken.requests.length, 1);

  // Only the typed request is ever sent: a request with no typed words, and a
  // small safe one, send nothing.
  const quiet = await jevServer(t, answering(answersFor({ design: true })));
  await route(t, { title: "Design the onboarding screen", changedFiles: ["app/onboarding.tsx"] }, jevOn(t, quiet));
  await route(t, { description: "Fix a typo in the README", typed: "Fix a typo in the README", changedFiles: ["README.md"] }, jevOn(t, quiet));
  assert.equal(quiet.requests.length, 0);
});

test("a request handed to a skill with its own steps gets no Jev reading from the route command, by the rule the hook uses", async (t) => {
  const description = "clean up my mac";
  const words = routeTask({ description });
  assert.ok(words.skill, "the word lists hand it to a skill");
  assert.equal(followsOwnSkill(words), true);
  const server = await jevServer(t, answering(answersFor({ design: true })));
  assert.deepEqual(await route(t, { description, typed: description }, jevOn(t, server)), words);
  assert.equal(server.requests.length, 0);
});

// Only the owner's own words go to Jev. The description is the agent's
// summary and can name files or products, so without a `typed` field the
// command routes on the words alone and says Jev was not asked.
test("a description with no typed field never reaches Jev, and the route says Jev was not asked", async (t) => {
  const description = "design the empty state screen for first-time users in app/onboarding.tsx";
  const server = await jevServer(t, answering(answersFor({ design: true })));
  const decision = await route(t, { description }, jevOn(t, server));
  assert.equal(server.requests.length, 0, "nothing is sent");
  assert.ok(decision.signals.includes("jev:not-asked"), JSON.stringify(decision.signals));
  assert.ok(!decision.signals.includes("jev:used"));
  const { signals: _signals, ...rest } = decision;
  const { signals: _wordSignals, ...words } = routeTask({ description });
  assert.deepEqual(rest, words, "the route is the word router's own");
  assert.deepEqual(validateSchema(ROUTE_SCHEMA, decision), []);

  // With the owner's words in `typed`, only those words are sent.
  const typed = "design the empty state screen for first-time users";
  await route(t, { description, typed }, jevOn(t, server));
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].body.state, typed);
  assert.ok(!JSON.stringify(server.requests[0].body).includes("onboarding.tsx"));
});
