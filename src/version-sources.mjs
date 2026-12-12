/**
 * Where a project records the versions of what it depends on (plan §9: "any
 * major framework or runtime upgrade"), and a small reader for each, so the
 * release check can compare main with the working tree for any project, not
 * only an npm one.
 *
 *   dependencies  package.json ranges, package-lock.json, npm-shrinkwrap.json,
 *                 pnpm-lock.yaml, yarn.lock (classic and berry);
 *                 pyproject.toml (PEP 621, dependency groups, Poetry),
 *                 requirements*.txt, uv.lock, poetry.lock, Pipfile,
 *                 Pipfile.lock; Cargo.toml, Cargo.lock; go.mod; Gemfile.lock;
 *                 composer.json, composer.lock; Package.resolved;
 *                 Podfile.lock; pubspec.lock; Gradle version catalogs and
 *                 build files
 *   runtimes      engines.node, .nvmrc, .node-version, .python-version,
 *                 requires-python, Poetry's python, go.mod's go line,
 *                 .ruby-version, .java-version, .tool-versions, the Gradle
 *                 wrapper, compileSdk and targetSdk, pubspec's SDKs
 *
 * Each reader takes a file's text and returns its entries, or null when the
 * text cannot be read as that kind of file. Lockfiles are narrowed to the
 * direct dependencies the manifests name, so a dependency of a dependency
 * does not count as the project's own upgrade.
 *
 * Node ESM, no dependencies; every function is pure.
 */

/** Files whose versions no reader here understands: named when they change, so a person checks them. */
export const UNREAD_VERSION_FILES = Object.freeze([
  "bun.lockb", "bun.lock", "deno.lock", "deno.json", "flake.lock", "mix.lock", "gradle.lockfile",
  "packages.lock.json", "Directory.Packages.props", "global.json", "conan.lock", "vcpkg.json", "Gemfile", "pubspec.yaml",
]);

/** Runtimes whose minor number is the breaking one: Python 3.11 -> 3.12 removes things, as does Ruby 3.2 -> 3.3. */
const MINOR_IS_MAJOR = new Set(["python", "ruby"]);
export const schemeFor = (entry) => (entry.kind === "runtime" && MINOR_IS_MAJOR.has(entry.name) ? "minor" : "semver");

/** The first version in a text such as "^18.2.0", ">=3.10", "v20.11.0" or "temurin-21.0.1", or null. */
export function versionIn(text) {
  const match = String(text ?? "").match(/(?:^|[^\w.])v?(\d+(?:\.\d+){0,3})/);
  return match ? match[1] : null;
}

/** The lowest version a range allows, as written: ">=4.2,<5" -> "4.2", "^1.10" -> "1.10", "*" -> null. */
export function lowerBound(spec) {
  const text = String(spec ?? "").trim();
  if (!text || /^[*xX]$/.test(text) || /^(?:latest|next|workspace:|link:|file:|git[+:]|https?:|github:)/.test(text)) return null;
  const bounded = text.match(/(?:===|==|~=|>=|\^|~>|~|>|=)\s*v?(\d+(?:\.\d+){0,3})/);
  if (bounded) return bounded[1];
  if (/^\s*</.test(text)) return null;
  return /^v?\d/.test(text) ? versionIn(text) : null;
}

const unquote = (text) => String(text ?? "").trim().replace(/^["']|["']$/g, "");
const pyName = (name) => String(name).toLowerCase().replace(/[-_.]+/g, "-");
const dep = (ecosystem, name, version, direct = false) => ({ kind: "dependency", ecosystem, name, version, direct });
const runtime = (name, version) => ({ kind: "runtime", ecosystem: "runtime", name, version, direct: true });
const json = (text) => { try { return JSON.parse(text); } catch { return undefined; } };

// ---------------------------------------------------------------------------
// TOML, just enough: sections, simple key = value lines, string arrays and
// [[package]] blocks.

function tomlSections(text) {
  const sections = [];
  let current = { name: "", array: false, lines: [] };
  sections.push(current);
  for (const line of String(text).split("\n")) {
    const header = line.match(/^\s*(\[\[?)\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$/);
    if (header) {
      current = { name: header[2].replace(/["']/g, ""), array: header[1] === "[[", lines: [] };
      sections.push(current);
    } else current.lines.push(line);
  }
  return sections;
}

/** The quoted strings of an array that starts at `= [` in `body`, up to its closing bracket. */
function stringArray(body, key) {
  const start = body.search(new RegExp(`(?:^|\\n)\\s*["']?${key.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")}["']?\\s*=\\s*\\[`));
  if (start === -1) return null;
  const out = [];
  let i = body.indexOf("[", start) + 1;
  let quote = null;
  let value = "";
  for (; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === "\\") { value += body[i + 1] ?? ""; i += 1; } else if (ch === quote) { out.push(value); quote = null; value = ""; } else value += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") { while (i < body.length && body[i] !== "\n") i += 1; }
    else if (ch === "]") return out;
  }
  return out;
}

/** `key = "value"` or `key = { version = "value", ... }` lines of a section. */
function tomlTable(lines) {
  const out = new Map();
  for (const line of lines) {
    const match = line.match(/^\s*["']?([A-Za-z0-9_.@/-]+)["']?\s*=\s*(.+?)\s*(?:#.*)?$/);
    if (!match) continue;
    const value = match[2];
    const inline = value.match(/^\{.*?\bversion\s*=\s*["']([^"']+)["']/);
    if (inline) out.set(match[1], inline[1]);
    else if (/^["']/.test(value)) out.set(match[1], unquote(value));
    else if (value.startsWith("{")) out.set(match[1], null);
  }
  return out;
}

const tomlValue = (lines, key) => {
  for (const line of lines) {
    const match = line.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`));
    if (match) return match[1];
  }
  return null;
};

/** [[package]] blocks with a name and version: uv.lock, poetry.lock, Cargo.lock. */
export function readTomlPackages(text, ecosystem) {
  const out = [];
  const sections = tomlSections(text);
  if (!sections.some((section) => section.array && section.name === "package") && String(text).trim()) {
    return /^\s*(?:version|lock-version)\s*=|\[metadata\]/m.test(text) ? out : null;
  }
  for (const section of sections) {
    if (!section.array || section.name !== "package") continue;
    const name = tomlValue(section.lines, "name");
    const version = tomlValue(section.lines, "version");
    if (name && version) out.push(dep(ecosystem, ecosystem === "python" ? pyName(name) : name, version));
  }
  return out;
}

/** A PEP 508 requirement such as `flask[async]>=2.3,<3; python_version>"3.8"`. */
function pep508(requirement) {
  const match = String(requirement).trim().match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/);
  if (!match) return null;
  return { name: pyName(match[1]), version: lowerBound(match[2].split(";")[0]) };
}

export function readPyproject(text) {
  const sections = tomlSections(text);
  if (!sections.some((section) => section.name)) return String(text).trim() ? null : [];
  const out = [];
  const body = (section) => section.lines.join("\n");
  for (const section of sections) {
    if (section.name === "project") {
      for (const item of stringArray(body(section), "dependencies") ?? []) {
        const parsed = pep508(item);
        if (parsed) out.push(dep("python", parsed.name, parsed.version, true));
      }
      const python = tomlValue(section.lines, "requires-python");
      if (python && lowerBound(python)) out.push(runtime("python", lowerBound(python)));
    }
    if (section.name === "project.optional-dependencies" || section.name === "dependency-groups") {
      for (const line of section.lines) {
        const key = line.match(/^\s*["']?([A-Za-z0-9_.-]+)["']?\s*=\s*\[/)?.[1];
        if (!key) continue;
        for (const item of stringArray(body(section), key) ?? []) {
          const parsed = typeof item === "string" ? pep508(item) : null;
          if (parsed) out.push(dep("python", parsed.name, parsed.version, true));
        }
      }
    }
    if (/^tool\.poetry\.(?:dependencies|dev-dependencies|group\.[^.]+\.dependencies)$/.test(section.name)) {
      for (const [name, spec] of tomlTable(section.lines)) {
        if (name === "python") { if (lowerBound(spec)) out.push(runtime("python", lowerBound(spec))); continue; }
        out.push(dep("python", pyName(name), lowerBound(spec), true));
      }
    }
  }
  return out;
}

/** requirements.txt: pins and lower bounds; options, URLs and comments are skipped. */
export function readRequirements(text) {
  const out = [];
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || /^(?:#|-|git\+|https?:)/.test(line)) continue;
    const parsed = pep508(line);
    if (parsed) out.push(dep("python", parsed.name, parsed.version, true));
  }
  return out;
}

export function readPipfile(text) {
  const out = [];
  for (const section of tomlSections(text)) {
    if (section.name === "packages" || section.name === "dev-packages") {
      for (const [name, spec] of tomlTable(section.lines)) out.push(dep("python", pyName(name), lowerBound(spec), true));
    }
    if (section.name === "requires") {
      const python = tomlValue(section.lines, "python_version") ?? tomlValue(section.lines, "python_full_version");
      if (python) out.push(runtime("python", versionIn(python)));
    }
  }
  return out;
}

export function readPipfileLock(text) {
  const doc = json(text);
  if (!doc || typeof doc !== "object") return null;
  const out = [];
  for (const group of ["default", "develop"]) {
    for (const [name, info] of Object.entries(doc[group] ?? {})) {
      const version = lowerBound(info?.version);
      if (version) out.push(dep("python", pyName(name), version));
    }
  }
  return out;
}

export function readCargoToml(text) {
  const out = [];
  for (const section of tomlSections(text)) {
    if (!/^(?:dependencies|dev-dependencies|build-dependencies|workspace\.dependencies|target\..+\.dependencies)$/.test(section.name)) continue;
    for (const [name, spec] of tomlTable(section.lines)) out.push(dep("cargo", name, lowerBound(spec), true));
  }
  return out;
}

// ---------------------------------------------------------------------------
// npm

export function readPackageJson(text) {
  const doc = json(text);
  if (!doc || typeof doc !== "object") return null;
  const out = [];
  for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
    for (const [name, range] of Object.entries(doc[group] ?? {})) out.push(dep("npm", name, lowerBound(range), true));
  }
  const node = lowerBound(doc.engines?.node);
  if (node) out.push(runtime("node", node));
  return out;
}

export function readPackageLock(text) {
  const doc = json(text);
  if (!doc || typeof doc !== "object") return null;
  const out = [];
  for (const [key, info] of Object.entries(doc.packages ?? {})) {
    const name = key.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)$/)?.[1];
    if (name && info?.version) out.push(dep("npm", name, info.version));
  }
  if (!doc.packages) for (const [name, info] of Object.entries(doc.dependencies ?? {})) if (info?.version) out.push(dep("npm", name, info.version));
  return out;
}

/** pnpm-lock.yaml (v5 to v9): the root project's dependencies only. */
export function readPnpmLock(text) {
  if (!/^lockfileVersion:/m.test(text)) return String(text).trim() ? null : [];
  const out = [];
  let inImporters = false;
  let importer = null;
  let depsIndent = -1;
  let pending = null;
  for (const line of String(text).split("\n")) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.match(/^ */)[0].length;
    if (depsIndent >= 0 && indent <= depsIndent) { depsIndent = -1; pending = null; }
    if (indent === 0) {
      inImporters = /^importers:/.test(line);
      importer = /^(?:dependencies|devDependencies|optionalDependencies):/.test(line) ? "." : null;
      if (importer) depsIndent = 0;
      continue;
    }
    if (inImporters && indent === 2) { importer = unquote(line.trim().replace(/:\s*$/, "")); continue; }
    if (inImporters && importer === "." && /^\s+(?:dependencies|devDependencies|optionalDependencies):\s*$/.test(line)) { depsIndent = indent; continue; }
    if (depsIndent < 0) continue;
    if (indent === depsIndent + 2) {
      const match = line.trim().match(/^(['"]?)(.+?)\1:\s*(.*)$/);
      if (!match) continue;
      pending = match[2];
      const inline = unquote(match[3]);
      if (inline) { out.push(dep("npm", pending, inline.split("(")[0])); pending = null; }
    } else if (pending) {
      const version = line.trim().match(/^version:\s*(.+)$/)?.[1];
      if (version) { out.push(dep("npm", pending, unquote(version).split("(")[0])); pending = null; }
    }
  }
  return out.filter((item) => /^\d/.test(item.version));
}

/** yarn.lock, classic (`version "1.2.3"`) and berry (`version: 1.2.3`). */
export function readYarnLock(text) {
  const out = [];
  let names = [];
  for (const line of String(text).split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      names = line.replace(/:\s*$/, "").split(/,\s*/).map((descriptor) => {
        const clean = unquote(descriptor);
        const at = clean.lastIndexOf("@");
        return at > 0 ? clean.slice(0, at) : null;
      }).filter((name) => name && name !== "__metadata");
      continue;
    }
    const version = line.match(/^ {2}version:?\s+"?([^"\s]+)"?/)?.[1];
    if (version && names.length) { for (const name of new Set(names)) out.push(dep("npm", name, version)); names = []; }
  }
  if (!out.length && String(text).trim() && !/^(?:# yarn lockfile|__metadata:)/m.test(text)) return null;
  return out;
}

// ---------------------------------------------------------------------------
// Go, Ruby, PHP, Swift, CocoaPods, Dart

/** go.mod: direct requirements, with the /vN major suffix taken off the module path, and the go line. */
export function readGoMod(text) {
  if (!/^module\s+\S+/m.test(text)) return String(text).trim() ? null : [];
  const out = [];
  const add = (spec) => {
    if (/\/\/\s*indirect/.test(spec)) return;
    const match = spec.trim().match(/^(\S+)\s+v(\d[^\s]*)/);
    if (match) out.push(dep("go", match[1].replace(/(?:\/v\d+|\.v\d+)$/, ""), match[2].replace(/\+incompatible$/, ""), true));
  };
  let block = false;
  for (const line of String(text).split("\n")) {
    if (/^require\s*\(/.test(line)) { block = true; continue; }
    if (block && /^\)/.test(line)) { block = false; continue; }
    if (block) add(line);
    else if (/^require\s+/.test(line)) add(line.replace(/^require\s+/, ""));
    const go = line.match(/^go\s+(\d[\d.]*)/)?.[1];
    if (go) out.push(runtime("go", go));
  }
  return out;
}

export function readGemfileLock(text) {
  if (!/^(?:GEM|DEPENDENCIES|PATH|GIT)\s*$/m.test(text)) return String(text).trim() ? null : [];
  const specs = new Map();
  const direct = new Set();
  let section = null;
  const out = [];
  for (const line of String(text).split("\n")) {
    if (/^\S/.test(line)) { section = line.trim(); continue; }
    if (section === "DEPENDENCIES") { const name = line.match(/^ {2}([^\s!(]+)/)?.[1]; if (name) direct.add(name); }
    else if (section === "RUBY VERSION") { const ruby = line.match(/ruby\s+(\d[\d.]*)/)?.[1]; if (ruby) out.push(runtime("ruby", ruby)); }
    else { const spec = line.match(/^ {4}([^\s(]+) \(([^)]+)\)/); if (spec) specs.set(spec[1], spec[2].split("-")[0]); }
  }
  for (const name of direct) if (specs.has(name)) out.push(dep("ruby", name, specs.get(name), true));
  return out;
}

export function readComposerJson(text) {
  const doc = json(text);
  if (!doc || typeof doc !== "object") return null;
  const out = [];
  for (const group of ["require", "require-dev"]) {
    for (const [name, range] of Object.entries(doc[group] ?? {})) {
      if (name === "php") { if (lowerBound(range)) out.push(runtime("php", lowerBound(range))); continue; }
      if (!name.startsWith("ext-")) out.push(dep("php", name, lowerBound(range), true));
    }
  }
  return out;
}

export function readComposerLock(text) {
  const doc = json(text);
  if (!doc || typeof doc !== "object") return null;
  return [...(doc.packages ?? []), ...(doc["packages-dev"] ?? [])]
    .filter((item) => item?.name && item?.version)
    .map((item) => dep("php", item.name, String(item.version).replace(/^v/, "")));
}

export function readPackageResolved(text) {
  const doc = json(text);
  if (!doc || typeof doc !== "object") return null;
  const pins = doc.pins ?? doc.object?.pins ?? [];
  return pins.filter((pin) => pin?.state?.version).map((pin) => dep("swift", String(pin.identity ?? pin.package ?? "").toLowerCase(), pin.state.version, true));
}

export function readPodfileLock(text) {
  if (!/^PODS:/m.test(text)) return String(text).trim() ? null : [];
  const pods = new Map();
  const direct = new Set();
  let section = null;
  for (const line of String(text).split("\n")) {
    if (/^\S/.test(line)) { section = line.replace(/:\s*$/, ""); continue; }
    const match = line.match(/^ {2}- "?([^\s"(]+)"?(?: \(([^)]+)\))?/);
    if (!match) continue;
    if (section === "PODS" && match[2]) pods.set(match[1], match[2]);
    if (section === "DEPENDENCIES") direct.add(match[1]);
  }
  return [...pods].filter(([name]) => !direct.size || direct.has(name)).map(([name, version]) => dep("cocoapods", name, version, true));
}

export function readPubspecLock(text) {
  if (!/^packages:/m.test(text) && !/^sdks:/m.test(text)) return String(text).trim() ? null : [];
  const out = [];
  let section = null;
  let name = null;
  let direct = false;
  for (const line of String(text).split("\n")) {
    if (/^\S/.test(line)) { section = line.replace(/:.*$/, ""); name = null; continue; }
    if (section === "packages") {
      const top = line.match(/^ {2}([A-Za-z0-9_]+):\s*$/);
      if (top) { name = top[1]; direct = false; continue; }
      if (/^ {4}dependency:\s*"?direct/.test(line)) direct = true;
      const version = line.match(/^ {4}version:\s*"?([^"\s]+)"?/)?.[1];
      if (name && version && direct) out.push(dep("dart", name, version, true));
    }
    if (section === "sdks") {
      const sdk = line.match(/^ {2}(dart|flutter):\s*"?([^"]+)"?/);
      if (sdk && lowerBound(sdk[2])) out.push(runtime(sdk[1], lowerBound(sdk[2])));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Gradle and Android

export function readVersionCatalog(text) {
  const out = [];
  for (const section of tomlSections(text)) {
    if (section.name === "versions") {
      for (const [key, value] of tomlTable(section.lines)) if (value && versionIn(value)) out.push(dep("gradle", key, versionIn(value), true));
    }
    if (section.name === "libraries" || section.name === "plugins") {
      for (const line of section.lines) {
        const module = line.match(/(?:module|id)\s*=\s*"([^"]+)"[^}]*?\bversion\s*=\s*"([^"]+)"/);
        const short = line.match(/=\s*"([\w.-]+:[\w.-]+):([\w.+-]+)"/);
        if (module) out.push(dep("gradle", module[1], module[2], true));
        else if (short) out.push(dep("gradle", short[1], short[2], true));
      }
    }
  }
  return out;
}

export function readGradleBuild(text) {
  const out = [];
  for (const match of String(text).matchAll(/["']([\w.-]+:[\w.-]+):(\d[\w.+-]*)["']/g)) out.push(dep("gradle", match[1], match[2], true));
  for (const match of String(text).matchAll(/\bid\s*\(?\s*["']([\w.-]+)["']\s*\)?\s*version\s*["'](\d[\w.-]*)["']/g)) out.push(dep("gradle", match[1], match[2], true));
  for (const match of String(text).matchAll(/\bkotlin\s*\(\s*["']([\w.-]+)["']\s*\)\s*version\s*["'](\d[\w.-]*)["']/g)) out.push(dep("gradle", `kotlin-${match[1]}`, match[2], true));
  for (const match of String(text).matchAll(/\b(compileSdk|targetSdk)(?:Version)?\s*(?:=\s*)?\(?\s*(\d+)/g)) out.push(runtime(`android ${match[1]}`, match[2]));
  return out;
}

export function readGradleWrapper(text) {
  const version = String(text).match(/distributionUrl=.*gradle-(\d[\w.]*?)-(?:bin|all)\.zip/)?.[1];
  return version ? [runtime("gradle", version)] : String(text).trim() ? null : [];
}

// ---------------------------------------------------------------------------
// Runtime pins

const pin = (name) => (text) => {
  const first = String(text).split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"));
  if (!first) return [];
  if (!/^v?\d/.test(first)) return null; // "lts/iron", "node", "system": an alias the reader cannot resolve
  return [runtime(name, versionIn(first))];
};

const TOOL_NAMES = { nodejs: "node", node: "node", python: "python", ruby: "ruby", golang: "go", go: "go", java: "java", rust: "rust", flutter: "flutter", dart: "dart", php: "php", elixir: "elixir", erlang: "erlang", deno: "deno", bun: "bun" };

export function readToolVersions(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const match = line.trim().match(/^([\w-]+)\s+(\S+)/);
    if (!match || line.trim().startsWith("#")) continue;
    const name = TOOL_NAMES[match[1]] ?? match[1];
    const version = versionIn(match[2]);
    if (version) out.push(runtime(name, version));
  }
  return out;
}

export function readSdkmanrc(text) {
  const out = [];
  for (const line of String(text).split("\n")) {
    const match = line.trim().match(/^(\w+)\s*=\s*(\S+)/);
    if (match && versionIn(match[2])) out.push(runtime(match[1], versionIn(match[2])));
  }
  return out;
}

// ---------------------------------------------------------------------------

const GRADLE_DIRS = ["", "app/", "android/", "android/app/"];

/** Every version source by file, with its reader. Lockfiles are marked so they can be narrowed to direct names. */
export const VERSION_SOURCES = Object.freeze([
  { file: "package.json", read: readPackageJson },
  { file: "package-lock.json", read: readPackageLock, lock: true },
  { file: "npm-shrinkwrap.json", read: readPackageLock, lock: true },
  { file: "pnpm-lock.yaml", read: readPnpmLock, lock: true },
  { file: "yarn.lock", read: readYarnLock, lock: true },
  { file: ".nvmrc", read: pin("node") },
  { file: ".node-version", read: pin("node") },
  { file: "pyproject.toml", read: readPyproject },
  { file: "uv.lock", read: (text) => readTomlPackages(text, "python"), lock: true },
  { file: "poetry.lock", read: (text) => readTomlPackages(text, "python"), lock: true },
  { file: "Pipfile", read: readPipfile },
  { file: "Pipfile.lock", read: readPipfileLock, lock: true },
  { file: ".python-version", read: pin("python") },
  { file: "Cargo.toml", read: readCargoToml },
  { file: "Cargo.lock", read: (text) => readTomlPackages(text, "cargo"), lock: true },
  { file: "go.mod", read: readGoMod },
  { file: "Gemfile.lock", read: readGemfileLock },
  { file: ".ruby-version", read: pin("ruby") },
  { file: "composer.json", read: readComposerJson },
  { file: "composer.lock", read: readComposerLock, lock: true },
  { file: "Package.resolved", read: readPackageResolved },
  { file: "Podfile.lock", read: readPodfileLock },
  { file: "ios/Podfile.lock", read: readPodfileLock },
  { file: "pubspec.lock", read: readPubspecLock },
  { file: ".java-version", read: pin("java") },
  { file: ".tool-versions", read: readToolVersions },
  { file: ".sdkmanrc", read: readSdkmanrc },
  ...GRADLE_DIRS.flatMap((dir) => [
    { file: `${dir}build.gradle`, read: readGradleBuild },
    { file: `${dir}build.gradle.kts`, read: readGradleBuild },
  ]),
  { file: "gradle/libs.versions.toml", read: readVersionCatalog },
  { file: "android/gradle/libs.versions.toml", read: readVersionCatalog },
  { file: "gradle/wrapper/gradle-wrapper.properties", read: readGradleWrapper },
  { file: "android/gradle/wrapper/gradle-wrapper.properties", read: readGradleWrapper },
]);

/** Root files named requirements*.txt, read like requirements.txt. */
export const isRequirementsFile = (file) => /^requirements[\w.-]*\.txt$/.test(file);

/**
 * Read one side (main or the working tree) of every source: `textOf(file)`
 * gives a file's text or null. Returns the entries keyed by ecosystem and
 * name, with the file each came from, plus the files that exist but could
 * not be read.
 */
export function readSide(files, textOf) {
  const entries = [];
  const unreadable = [];
  const present = [];
  // A lockfile counts only for the dependencies a manifest names, when one
  // does, even a manifest entry with no version of its own ("*").
  const direct = new Map();
  for (const source of files) {
    const text = textOf(source.file);
    if (text === null || text === undefined) continue;
    present.push(source.file);
    const read = source.read(text);
    if (read === null) { unreadable.push(source.file); continue; }
    for (const entry of read) {
      if (entry.direct && entry.kind === "dependency") {
        if (!direct.has(entry.ecosystem)) direct.set(entry.ecosystem, new Set());
        direct.get(entry.ecosystem).add(entry.name);
      }
      if (entry.name && entry.version) entries.push({ ...entry, file: source.file, lock: Boolean(source.lock) });
    }
  }
  const kept = entries.filter((entry) => !entry.lock || !direct.has(entry.ecosystem) || direct.get(entry.ecosystem).has(entry.name));
  return { entries: kept, unreadable, present };
}
