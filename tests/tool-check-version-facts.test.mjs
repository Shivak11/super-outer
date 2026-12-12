import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createFetcher, summariseVersionFacts, versionFacts } from "../src/tool-check.mjs";
import { tempDir } from "./helpers/temp-dir.mjs";

// From the user cabinet of 29 November 2026. In three rounds the principal
// engineer's first answer about an old mobile stack came back with version
// facts unsourced, once wrong ("SDK 57 looks current"; it was 58). Whether the
// assistant searched well was left to the assistant. The registry knows the
// answer, so a command now reads it: installed, latest, and the newest release
// in the installed line, for the project's own packages.

const REGISTRY = {
  expo: { "dist-tags": { latest: "58.1.0" }, versions: { "54.0.33": {}, "54.0.38": {}, "55.0.32": {}, "58.0.0": {}, "58.1.0": {}, "59.0.0-canary.1": {} } },
  "expo-image": { "dist-tags": { latest: "58.0.19" }, versions: { "3.0.10": {}, "3.0.11": {}, "3.1.0-canary.2": {}, "56.0.11": {}, "58.0.5": {}, "58.0.19": {} } },
  react: { "dist-tags": { latest: "19.2.0" }, versions: { "19.1.0": {}, "19.2.0": {} } },
};

const project = (t, { privateScope = false } = {}) => {
  const root = fs.realpathSync(tempDir("so-version-facts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deps = { expo: "~54.0.33", "expo-image": "~3.0.11", react: "19.1.0", ...(privateScope ? { "@acme/secret-kit": "^1.0.0" } : {}) };
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "gallery", private: true, dependencies: deps }));
  fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({
    name: "gallery", lockfileVersion: 3,
    packages: {
      "": { name: "gallery", dependencies: deps },
      "node_modules/expo": { version: "54.0.33" },
      "node_modules/expo-image": { version: "3.0.11" },
      "node_modules/react": { version: "19.1.0" },
    },
  }));
  if (privateScope) fs.writeFileSync(path.join(root, ".npmrc"), "@acme:registry=https://npm.acme.invalid/\n");
  return root;
};

const fetcherFor = (registry, seen = []) => createFetcher({
  fetchImpl: async (url) => {
    seen.push(url);
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    return registry[name] ? new Response(JSON.stringify({ name, ...registry[name] }), { status: 200 }) : new Response("{}", { status: 404 });
  },
});

test("each of the project's packages gets its installed version, the latest, and the newest in its installed line, with the source", async (t) => {
  const facts = await versionFacts({ root: project(t), fetcher: fetcherFor(REGISTRY) });
  const byName = Object.fromEntries(facts.packages.map((item) => [item.name, item]));
  assert.deepEqual(
    { installed: byName.expo.installed, from: byName.expo.installedFrom, latest: byName.expo.latest, line: byName.expo.newestInLine },
    { installed: "54.0.33", from: "the lockfile", latest: "58.1.0", line: "54.0.38" },
  );
  assert.deepEqual(
    { installed: byName["expo-image"].installed, latest: byName["expo-image"].latest, line: byName["expo-image"].newestInLine },
    { installed: "3.0.11", latest: "58.0.19", line: "3.0.11" },
  );
  assert.equal(byName["expo-image"].source, "https://registry.npmjs.org/expo-image");
  assert.equal(byName.react.newestInLine, "19.2.0");
});

test("pre-release versions are never offered as the newest in the line", async (t) => {
  const facts = await versionFacts({ root: project(t), fetcher: fetcherFor(REGISTRY) });
  assert.equal(facts.packages.find((item) => item.name === "expo-image").newestInLine, "3.0.11");
});

test("the summary is one plain line per package and says what the line number does not prove", async (t) => {
  const text = summariseVersionFacts(await versionFacts({ root: project(t), fetcher: fetcherFor(REGISTRY) }));
  assert.match(text, /- expo: installed 54\.0\.33 \(the lockfile\); latest 58\.1\.0; newest 54\.x 54\.0\.38; source https:\/\/registry\.npmjs\.org\/expo/);
  assert.match(text, /- expo-image: installed 3\.0\.11 \(the lockfile\); latest 58\.0\.19; newest 3\.x 3\.0\.11 \(already installed\); source https:\/\/registry\.npmjs\.org\/expo-image/);
  assert.match(text, /does not prove it works with the installed framework/);
});

test("a private package's name is never sent to the public registry", async (t) => {
  const seen = [];
  const facts = await versionFacts({ root: project(t, { privateScope: true }), fetcher: fetcherFor(REGISTRY, seen) });
  assert.equal(seen.some((url) => url.includes("acme") || url.includes("secret-kit")), false, seen.join(" "));
  assert.match(facts.packages.find((item) => item.name === "@acme/secret-kit").state, /private/);
});

test("when the registry cannot be reached, each line says so and nothing is invented", async (t) => {
  const fetcher = createFetcher({ fetchImpl: async () => { throw new Error("offline"); } });
  const facts = await versionFacts({ root: project(t), fetcher });
  for (const item of facts.packages) {
    assert.equal(item.installed !== undefined && item.latest === undefined, true, item.name);
    assert.match(item.state, /not checked/);
  }
  assert.match(summariseVersionFacts(facts), /installed 54\.0\.33 \(the lockfile\); not checked \(network\)/);
  assert.equal(facts.reached, false);
});

test("a project with no lockfile reports the range it asks for and still looks up the registry", async (t) => {
  const root = project(t);
  fs.rmSync(path.join(root, "package-lock.json"));
  const facts = await versionFacts({ root, fetcher: fetcherFor(REGISTRY) });
  const expo = facts.packages.find((item) => item.name === "expo");
  assert.equal(expo.installedFrom, "package.json range ~54.0.33");
  assert.equal(expo.latest, "58.1.0");
});

test("below 1.0 the installed line is the minor, because a minor release may break", async (t) => {
  const root = project(t);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  manifest.dependencies["react-native"] = "0.81.5";
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(manifest));
  const registry = { ...REGISTRY, "react-native": { "dist-tags": { latest: "0.88.1" }, versions: { "0.81.5": {}, "0.81.9": {}, "0.88.1": {} } } };
  const item = (await versionFacts({ root, fetcher: fetcherFor(registry) })).packages.find((entry) => entry.name === "react-native");
  assert.deepEqual({ line: item.line, newest: item.newestInLine, latest: item.latest }, { line: "0.81", newest: "0.81.9", latest: "0.88.1" });
});
