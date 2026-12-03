/**
 * Which command lines are extremely critical, read from the words of one
 * invocation. The hook parses the line (hooks/super-outer-hook.mjs,
 * parseShell) and hands each invocation here.
 *
 * Added in 6.8 after the breaker run of 29 November 2026. Before, the stop
 * knew `npm publish`, `vercel --prod`, a forced push that named `main`, and
 * `rm -rf ~`, each in one spelling. The same action written another ordinary
 * way went through: `pnpm publish`, `npx vercel@latest --prod`,
 * `vercel --prod > deploy.log`, `git push --force` with main checked out,
 * `rm -rf "$HOME"/*`, and every go-live tool the pattern did not name.
 *
 * Three ideas:
 *
 * 1. Read the command, not the line. A launcher (`npx`, `pnpm dlx`,
 *    `npm exec --`), a version suffix (`vercel@latest`), a redirection
 *    (`> deploy.log`) and an option's value (`--token abc`) are not the
 *    command's subcommand.
 * 2. One table of go-live and destroy tools, each judged by its own
 *    subcommand. The hook asks the table only about a command its earlier
 *    reading let through, so the table adds stops and removes none.
 * 3. A target the command leaves unsaid is looked up: `git push --force`
 *    pushes the checked-out branch, `rm -rf *` after `cd ~` empties the home
 *    folder.
 *
 * A word is { value, quoted, dynamic }. `quoted` means part of it was in
 * quotes, `dynamic` that part of it comes from $( ), backticks or ${ }.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const REPOSITORY_REASON = "a destructive repository operation";
export const DELETION_REASON = "an irreversible recursive deletion";
export const INFRASTRUCTURE_REASON = "a destructive protected infrastructure, secret, or data operation";
export const DELIVERY_REASON = "a production publish, deployment, release, promotion, or migration";
export const AUTHORITY_REASON = "an identity, permission, or secrets change";
export const MONEY_REASON = "a payment, refund, payout or transfer of real money";

// ---------------------------------------------------------------- words

// The words of the command itself: past `NAME=value` settings, past a
// redirection's target, and past a launcher that runs the command after it.
const SIMPLE_LAUNCHERS = new Map([
  ["sudo", new Set(["-u", "-g", "-C", "-p", "-h", "-U", "-D", "-R", "-T", "-r", "-t"])],
  ["doas", new Set(["-u", "-C"])],
  ["command", new Set()],
  ["exec", new Set(["-a"])],
  ["time", new Set()],
  ["nohup", new Set()],
  ["nice", new Set(["-n"])],
  ["ionice", new Set(["-c", "-n", "-p"])],
  ["stdbuf", new Set(["-i", "-o", "-e"])],
  ["caffeinate", new Set(["-t", "-w"])],
  ["xargs", new Set(["-I", "-n", "-P", "-L", "-s", "-E", "-d", "-a"])],
  ["env", new Set(["-u", "-C", "-S", "-P"])],
  ["npx", new Set(["-p", "--package", "-c", "--call", "-w", "--workspace"])],
  ["bunx", new Set(["-p", "--package"])],
  ["pnpx", new Set(["-p", "--package"])]
]);
const PACKAGE_RUNNER_VALUES = new Set(["-p", "--package", "-c", "--call", "-w", "--workspace", "-C", "--dir", "--filter", "-F", "--cwd"]);
const PACKAGE_RUNNERS = new Map([
  ["npm", new Set(["exec", "x"])],
  ["pnpm", new Set(["dlx", "exec"])],
  ["yarn", new Set(["dlx", "exec"])],
  ["bun", new Set(["x"])]
]);

export const commandWords = (invocation) => {
  const words = invocation.words.filter((word) => !word.redirect);
  let index = 0;
  const pastSettings = () => { while (index < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index].value)) index += 1; };
  const pastOptions = (takesValue) => {
    while (index < words.length && words[index].value.startsWith("-")) {
      const { value } = words[index];
      index += 1;
      if (value === "--") break;
      if (takesValue.has(value) && index < words.length) index += 1;
    }
  };
  // `npm exec vercel -- --prod` runs `vercel --prod`: the `--` ends npm's own
  // options and is not one of the command's words.
  let afterRunner = false;
  for (;;) {
    pastSettings();
    const word = words[index];
    if (!word || word.dynamic) break;
    // `command -v name` and `command -V name` look a name up and run nothing.
    if (word.value === "command" && /^-[a-zA-Z]*[vV]/.test(words[index + 1]?.value || "")) break;
    // `sudo -l cmd` lists whether cmd may be run; `sudo -v` and `-k` only touch the timestamp.
    if (word.value === "sudo" && /^-[a-zA-Z]*[lvkKV]/.test(words[index + 1]?.value || "")) break;
    if (SIMPLE_LAUNCHERS.has(word.value)) { index += 1; pastOptions(SIMPLE_LAUNCHERS.get(word.value)); afterRunner = false; continue; }
    // `timeout 30 npm publish`: the duration is timeout's, not the command's.
    if (word.value === "timeout" || word.value === "gtimeout") {
      index += 1;
      pastOptions(new Set(["-s", "--signal", "-k", "--kill-after"]));
      if (index < words.length) index += 1;
      afterRunner = false;
      continue;
    }
    // `python -m twine upload` runs twine.
    if (/^python[0-9.]*$/.test(word.value) && words[index + 1]?.value === "-m" && words[index + 2]) { index += 2; afterRunner = false; continue; }
    const runner = PACKAGE_RUNNERS.get(word.value);
    if (runner && words[index + 1] && !words[index + 1].dynamic && runner.has(words[index + 1].value)) {
      index += 2;
      pastOptions(PACKAGE_RUNNER_VALUES);
      afterRunner = true;
      continue;
    }
    break;
  }
  const rest = words.slice(index);
  const separator = afterRunner ? rest.findIndex((word, at) => at > 0 && word.value === "--" && !word.quoted) : -1;
  return separator > 0 ? [...rest.slice(0, separator), ...rest.slice(separator + 1)] : rest;
};

/**
 * Command text an invocation hands to something that runs it: the remote
 * command of ssh, the body of a trap, `npx -c '...'`, a tmux window's
 * command, what `find -exec` runs, a git alias that starts with `!` and is
 * called. (A shell alias is read by the hook when the line calls it.)
 * The caller reads each as a command line of its own. A script handed to
 * node, python, perl or osascript is not read: those are programs, not shell.
 */
// A word written so that, read again as a command line, it is one word.
export const shellQuote = (value) => (/^[A-Za-z0-9_@%+=:,./~-]+$/.test(value) ? value : `'${String(value).replaceAll("'", "'\\''")}'`);
const TMUX_RUNS = new Set(["new-session", "new", "new-window", "neww", "split-window", "splitw", "respawn-pane", "respawnp", "respawn-window", "respawnw", "run-shell", "run", "if-shell", "if", "send-keys", "send"]);
// The host an ssh command runs its remote command on.
export const sshHost = (words) => (commandName(words) === "ssh"
  ? plain(words.slice(1), new Set(["-p", "-i", "-l", "-o", "-F", "-J", "-L", "-R", "-D", "-b", "-c", "-e", "-m", "-w"]))[0] || ""
  : "");
export const handedCommands = (words, invocation = null) => {
  const name = commandName(words);
  const args = words.slice(1);
  const texts = [];
  if (name === "ssh" && !args.some((word) => /^-[a-zA-Z]*[GVQ][a-zA-Z]*$/.test(word.value))) {
    const rest = plainWords(args, new Set(["-p", "-i", "-l", "-o", "-F", "-J", "-L", "-R", "-D", "-b", "-c", "-e", "-m", "-w"]));
    if (rest.length > 1) texts.push(rest.slice(1).map((word) => word.value).join(" "));
  } else if (name === "trap") {
    const [body] = plainWords(args);
    if (body && body.value !== "-") texts.push(body.value);
  } else if (name === "tmux") {
    // Only the tmux commands that start a program. `display-message` shows text.
    const [command] = plain(args, new Set(["-L", "-S", "-f", "-T"]));
    // `send-keys` types into a window: it runs the text only when Enter follows.
    const typed = command === "send-keys" || command === "send";
    const submitted = !typed || (args.some((word) => /^(?:Enter|C-m|KPEnter)$/.test(word.value)) && !args.some((word) => word.value === "-l"));
    if (TMUX_RUNS.has(command) && submitted) texts.push(...args.filter((word) => word.quoted && /\s/.test(word.value)).map((word) => word.value));
  } else if (name === "su" || name === "script") {
    const call = args.findIndex((word) => word.value === "-c" || word.value === "--command");
    if (call >= 0 && args[call + 1]) texts.push(args[call + 1].value);
  } else if (name === "watch") {
    const rest = plainWords(args, new Set(["-n", "--interval", "-d", "--differences"]));
    if (rest.length) texts.push(rest.map((word) => word.value).join(" "));
  } else if (name === "find") {
    for (let index = 0; index < args.length; index += 1) {
      if (!["-exec", "-execdir", "-ok", "-okdir"].includes(args[index].value)) continue;
      const end = args.findIndex((word, at) => at > index && (word.value === ";" || word.value === "+"));
      texts.push(args.slice(index + 1, end < 0 ? args.length : end).map((word) => word.value).filter((value) => value !== "{}").map(shellQuote).join(" "));
    }
  } else if (name === "git") {
    // `git -c alias.ship='!cmd' ship` runs cmd. The same definition before
    // any other subcommand defines an alias nobody called.
    const aliases = new Map();
    let index = 0;
    while (index < args.length) {
      const { value } = args[index];
      if (value === "-c" && args[index + 1]) {
        const alias = args[index + 1].value.match(/^alias\.([^=]+)=!(.+)$/s);
        if (alias) aliases.set(alias[1], alias[2]);
        index += 2;
        continue;
      }
      if (value === "-C" && args[index + 1]) { index += 2; continue; }
      if (value.startsWith("-")) { index += 1; continue; }
      break;
    }
    const called = args[index]?.value;
    if (called && aliases.has(called)) texts.push(aliases.get(called));
  }
  // `npx -c '...'` and `npm exec -c '...'` run the text in a shell. The
  // launcher is not among `words`, so the whole invocation is looked at.
  const all = invocation ? invocation.words.filter((word) => !word.redirect) : [];
  const launcher = all.findIndex((word) => ["npx", "pnpx", "bunx", "npm", "pnpm"].includes(word.value));
  if (launcher >= 0) {
    const call = all.findIndex((word, at) => at > launcher && (word.value === "-c" || word.value === "--call"));
    if (call > 0 && all[call + 1] && (all[launcher].value.endsWith("x") || ["exec", "x"].includes(all[launcher + 1]?.value))) texts.push(all[call + 1].value);
  }
  return texts.filter((text) => text.trim());
};

// `vercel@latest` and `/usr/local/bin/vercel` are both vercel. A scoped
// package (`@scope/tool`) keeps its name.
export const toolName = (value) => {
  const base = path.basename(String(value || ""));
  const at = base.indexOf("@", 1);
  return at > 0 ? base.slice(0, at) : base;
};
export const commandName = (words) => (words[0] && !words[0].dynamic ? toolName(words[0].value) : "");

// A flag counts when it was typed bare, before any `--`. In quotes, or built
// by a substitution, it is not that flag.
export const typedFlag = (words, ...flags) => {
  for (const word of words) {
    if (word.value === "--" && !word.quoted) return false;
    if (!word.quoted && !word.dynamic && flags.includes(word.value)) return true;
  }
  return false;
};
// `--help`, `-h` and `--dry-run` exempt the invocation that carries them. Typed
// straight after another option, the flag may be that option's value:
// `gh release create v1 --title --help` makes a release titled "--help". So it
// counts only after a plain word or an option known to take no value.
const VALUELESS_OPTIONS = new Set([
  "--help", "-h", "--dry-run", "--linked", "--local", "--remote", "--include-all", "--include-roles", "--include-seed",
  "--skip-vault", "--debug", "--yes", "-y", "--draft", "--prerelease", "--latest", "--generate-notes", "--verify-tag",
  "--json", "--verbose", "--force", "--ignore-scripts", "--provenance",
  // vercel
  "--prod", "--prebuilt", "--public", "--logs", "--no-wait", "--skip-domain", "--confirm", "--no-color"
]);
const MORE_VALUELESS = new Set(["--non-interactive", "--quiet", "-q", "--silent", "--interactive", "--all", "--frozen-lockfile", "--ci", "--allow-dirty", "--locked", "--offline"]);
export const exemptingFlag = (words, ...flags) => {
  let previous = null;
  for (const word of words) {
    if (word.value === "--" && !word.quoted) return false;
    const valueless = previous && (VALUELESS_OPTIONS.has(previous.value) || MORE_VALUELESS.has(previous.value) || previous.value.startsWith("--no-"));
    const mayBeValue = previous && previous.value.startsWith("-") && !previous.value.includes("=") && !valueless;
    if (!mayBeValue && !word.quoted && !word.dynamic && flags.includes(word.value)) return true;
    previous = word;
  }
  return false;
};
export const positionalValues = (words) => words.filter((word) => !word.value.startsWith("-")).map((word) => word.value);

const NO_VALUES = new Set();
// The plain words of a command, without options and without the values of
// options known to take one. After a bare `--` every word is plain.
const plainWords = (args, takesValue = NO_VALUES) => {
  const found = [];
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    if (word.value === "--" && !word.quoted) { found.push(...args.slice(index + 1)); break; }
    if (word.value.startsWith("-")) {
      if (!word.value.includes("=") && takesValue.has(word.value)) index += 1;
      continue;
    }
    found.push(word);
  }
  return found;
};
const plain = (args, takesValue) => plainWords(args, takesValue).map((word) => word.value);
// The value of an option, written `--name value` or `--name=value`.
const optionValue = (args, ...names) => {
  for (let index = 0; index < args.length; index += 1) {
    const { value } = args[index];
    for (const name of names) {
      if (value === name) return args[index + 1]?.value ?? "";
      if (value.startsWith(`${name}=`)) return value.slice(name.length + 1);
    }
  }
  return undefined;
};
// A switch typed bare: `--prod`, or `--prod=true`.
const switchedOn = (args, ...names) => args.some((word) => !word.quoted && !word.dynamic
  && names.some((name) => word.value === name || (word.value.startsWith(`${name}=`) && !/=(?:false|0|no)$/i.test(word.value))));

// "prod" or "production" as a word of its own: `-n production`, `shop-prod`,
// `PROD_DATABASE_URL`, `k8s/production/`. Not "product" or "reproduce".
export const namesProduction = (text) => /(?:^|[^A-Za-z0-9])prod(?:uction)?(?:[^A-Za-z0-9]|$)/i.test(String(text || ""));
const PRODUCTION_NAME = /^(?:prod|production|main|master|live)$/i;

// ---------------------------------------------------------------- deletion

const HOME_FOLDERS = new Set([
  "Documents", "Desktop", "Downloads", "Pictures", "Movies", "Music", "Library", "Applications",
  ".ssh", ".aws", ".gnupg", ".config", ".kube", ".docker", ".claude", ".codex", ".cursor", ".super-outer", ".local"
]);
const SYSTEM_FOLDERS = new Set([
  "/etc", "/usr", "/var", "/bin", "/sbin", "/System", "/Library", "/Applications", "/opt", "/private",
  "/Users", "/home", "/Volumes", "/boot", "/lib", "/root", "/dev"
]);
const TEMPORARY = /^(?:\/tmp|\/private\/tmp|\/var\/tmp|\/var\/folders|\/private\/var\/folders)(?:\/|$)/;
const OUTPUT_FOLDERS = new Set([
  "dist", "build", "out", "target", "coverage", "node_modules", ".next", ".nuxt", ".turbo", ".cache", ".parcel-cache",
  ".svelte-kit", ".output", ".vite", "__pycache__", ".pytest_cache", "storybook-static", "tmp", "temp", ".tmp"
]);
const EVERYTHING = new Set(["*", ".*", ".[!.]*", ".[^.]*", "{*,.*}", "{.*,*}"]);

// `{.git,src}` names both. Alternatives are produced one at a time and at most
// BRACE_LIMIT of them, so a long run of braces cannot hold the hook up.
const BRACE_LIMIT = 64;
const BRACE_GROUPS = 6;
function* braceAlternatives(value, budget = { left: BRACE_LIMIT }) {
  // More groups than anyone types: the word is read as written.
  const groups = value.length > 4096 ? BRACE_GROUPS + 1 : (value.match(/\{[^{}]*,[^{}]*\}/g) || []).length;
  const match = groups > BRACE_GROUPS ? null : value.match(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/);
  if (!match) { if (budget.left > 0) { budget.left -= 1; yield value; } return; }
  for (const part of match[2].split(",")) {
    if (budget.left <= 0) return;
    yield* braceAlternatives(`${match[1]}${part}${match[3]}`, budget);
  }
}
// Whether a shell pattern such as `.g*` or `.gi[t]` matches a name.
const patternMatches = (pattern, name) => {
  if (!/[*?[]/.test(pattern)) return pattern === name;
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*") source += ".*";
    else if (char === "?") source += ".";
    else if (char === "[") {
      const close = pattern.indexOf("]", index + 2);
      if (close < 0) { source += "\\["; continue; }
      const body = pattern.slice(index + 1, close).replace(/^[!^]/, "^").replace(/\\/g, "\\\\");
      source += `[${body}]`;
      index = close;
    } else source += char.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  try { return new RegExp(`^${source}$`).test(name); } catch { return false; }
};
const HOME_SPELLING = /^(?:~|\$HOME(?![A-Za-z0-9_])|\$\{HOME(?::?[-?=+][^}]*)?\})(?=\/|$)/;
const HERE_SPELLING = /^(?:\$PWD(?![A-Za-z0-9_])|\$\{PWD\})(?=\/|$)/;

/**
 * Whether deleting this target is irreversible in the sense the stop means:
 * the whole of a home, system or project folder, a protected folder of the
 * home, or a repository's history.
 *
 * `directory` is where the command runs when that is known, and "" when it
 * is not. `substitutes` are the commands the invocation's $( ) run, so
 * `"$(pwd)"` and `$(git rev-parse --show-toplevel)` can be read as here.
 */
export const criticalDeletionTarget = (word, { directory = "", home = os.homedir(), substitutes = [] } = {}) => {
  let raw = String(word.value || "");
  // `rm -rf ''` names nothing.
  if (!raw) return false;
  // A pattern character counts when it was typed bare. In quotes, `'.g*'` is
  // a file of that name. A word the parser did not mark is read as bare.
  const marked = word.patternBare !== undefined || word.patternQuoted !== undefined;
  const patterns = marked ? Boolean(word.patternBare) : true;
  const matches = (pattern, name) => (patterns ? patternMatches(pattern, name) : pattern === name);
  const everything = (name) => patterns && EVERYTHING.has(name);
  if (word.dynamic && raw.startsWith("$()")) {
    if (substitutes.some((text) => /^git\s+rev-parse\s+(?:--git-dir|--absolute-git-dir|--git-common-dir)\b/.test(text.trim()))) return true;
    if (!substitutes.some((text) => /^(?:pwd|git\s+rev-parse\s+--show-toplevel)\b/.test(text.trim()))) return false;
    raw = `.${raw.slice(3)}`;
  }
  // `~owner` is that person's home folder, when there is such a person here.
  const person = raw.match(/^~([A-Za-z0-9._-]+)(?:\/\*?)?$/)?.[1];
  if (person && ["/Users", "/home"].some((base) => fs.existsSync(path.join(base, person)))) return true;
  const alternatives = patterns ? [...braceAlternatives(raw)] : [raw];
  return alternatives.some((alternative) => {
    let value = alternative.replace(HOME_SPELLING, home || "/__home__").replace(HERE_SPELLING, ".");
    // A folder held in a variable cannot be placed, but a repository's
    // history under it is still that: `rm -rf "$TMPDIR/clone/.git"`.
    if (/[$`]/.test(value)) return value.split("/").some((segment) => segment.startsWith(".") && matches(segment, ".git"));
    value = value.replace(/\/+$/, "") || "/";
    const absolute = path.isAbsolute(value);
    if (!absolute) {
      const segments = path.posix.normalize(value).split("/");
      const last = segments[segments.length - 1];
      const before = segments.slice(0, -1);
      // The folder the command runs in, everything in it, or a folder above it.
      // Inside a build-output folder that is ordinary cleaning
      // (`cd dist && rm -rf *`).
      const insideOutput = Boolean(directory) && OUTPUT_FOLDERS.has(path.basename(directory));
      const staysHere = !segments.includes("..");
      if (segments.every((segment) => segment === "." || segment === "..") && !(insideOutput && staysHere)) return true;
      if (before.every((segment) => segment === "." || segment === "..") && everything(last) && !(insideOutput && staysHere)) return true;
      if (segments.some((segment) => segment.startsWith(".") && matches(segment, ".git"))) return true;
      if (!directory) return false;
      value = path.resolve(directory, value);
    }
    const normal = path.posix.normalize(value);
    const segments = normal.split("/").filter(Boolean);
    const last = segments[segments.length - 1] || "";
    const whole = everything(last) ? `/${segments.slice(0, -1).join("/")}` : normal;
    const folder = whole === "/" ? "/" : whole.replace(/\/+$/, "");
    if (folder === "/" || SYSTEM_FOLDERS.has(folder)) return true;
    if (/^\/(?:Users|home|Volumes)\/[^/]+$/.test(folder)) return true;
    if (home && folder === home) return true;
    if (home && path.dirname(folder) === home && HOME_FOLDERS.has(path.basename(folder))) return true;
    // A folder the command is standing in, or one above it.
    if (directory && (folder === directory || directory.startsWith(`${folder}/`)) && !TEMPORARY.test(folder)
      && !(folder === directory && OUTPUT_FOLDERS.has(path.basename(directory)))) return true;
    // A repository's history is protected wherever the checkout is: one in a
    // temporary folder can hold the only copy of a commit.
    if (segments.some((segment) => segment.startsWith(".") && matches(segment, ".git"))) return true;
    return false;
  });
};

const FIND_NARROWING = new Set([
  "-name", "-iname", "-path", "-ipath", "-wholename", "-regex", "-iregex", "-mtime", "-mmin", "-ctime", "-cmin",
  "-atime", "-amin", "-newer", "-size", "-user", "-group", "-perm", "-empty", "-lname", "-inum", "-links"
]);

/**
 * rm, find and the disk tools. Returns the targets that make the command
 * critical, or an empty list.
 */
export const criticalDeletion = (words, context = {}) => {
  const name = commandName(words);
  const args = words.slice(1);
  if (name === "rm") {
    let recursive = false;
    const targets = [];
    let options = true;
    for (const word of args) {
      const { value } = word;
      if (options && value === "--" && !word.quoted) { options = false; continue; }
      if (options && value.startsWith("-") && value.length > 1) {
        if (value === "--recursive" || /^-[a-zA-Z]*[rR][a-zA-Z]*$/.test(value)) recursive = true;
        continue;
      }
      targets.push(word);
    }
    return recursive ? targets.filter((word) => criticalDeletionTarget(word, context)).map((word) => word.value) : [];
  }
  if (name === "find") {
    const roots = [];
    let index = 0;
    while (index < args.length && !/^[-(!]/.test(args[index].value)) { roots.push(args[index]); index += 1; }
    const expression = args.slice(index);
    const deletes = expression.some((word, at) => word.value === "-delete"
      || (["-exec", "-execdir", "-ok", "-okdir"].includes(word.value) && ["rm", "rmdir", "shred", "unlink"].includes(toolName(expression[at + 1]?.value || ""))));
    if (!deletes) return [];
    const narrowed = expression.some((word, at) => FIND_NARROWING.has(word.value)
      && !(/^-i?name$/.test(word.value) && expression[at + 1]?.value === "*"));
    if (narrowed) return [];
    const start = roots.length ? roots : [{ value: ".", quoted: false, dynamic: false }];
    return start.filter((word) => criticalDeletionTarget(word, context)).map((word) => word.value);
  }
  if (name === "dd") {
    const device = args.map((word) => word.value.match(/^of=(\/dev\/(?!null$|zero$|stdout$|stderr$|tty$|fd\/)\S+)$/)?.[1]).find(Boolean);
    return device ? [device] : [];
  }
  if (name === "diskutil") {
    const [verb, ...rest] = plain(args);
    return /^(?:erase|zero|secureerase|reformat|partitiondisk|apfs$)/i.test(verb || "")
      && (!/^apfs$/i.test(verb) || /^delete/i.test(rest[0] || "")) ? [rest[rest.length - 1] || verb] : [];
  }
  if (/^mkfs(?:\.|$)/.test(name) || name === "newfs" || /^newfs_/.test(name)) {
    const device = plain(args).find((value) => value.startsWith("/dev/"));
    return device ? [device] : [];
  }
  if (name === "trash" || name === "rmtrash") {
    return plainWords(args).filter((word) => criticalDeletionTarget(word, context)).map((word) => word.value);
  }
  if (name === "mv") {
    // Moving a home or system folder away is the same loss.
    return plainWords(args).slice(0, -1).filter((word) => criticalDeletionTarget(word, { ...context, directory: "" })
      && !/^\.{1,2}(?:\/|$)|^[^~$/]/.test(word.value)).map((word) => word.value);
  }
  if (name === "rsync" && args.some((word) => /^--del(?:ete(?:-\w+)*)?$/.test(word.value))
    && !args.some((word) => word.value === "--dry-run" || /^-[a-zA-Z]*n[a-zA-Z]*$/.test(word.value))) {
    const destination = plainWords(args, new Set(["-e", "--rsh", "--exclude", "--include", "--filter", "-f", "--files-from"])).pop();
    return destination && !destination.value.includes(":") && criticalDeletionTarget(destination, context) ? [destination.value] : [];
  }
  return [];
};

// ---------------------------------------------------------------- git

const PROTECTED_BRANCH = /^(?:main|master|production|prod|release|trunk)$/i;
const GIT_READ_TIMEOUT_MS = 2000;
const GIT_READ_LIMIT = 12;
// The hook is one process for one tool call, so a fact read once holds for it.
const gitFacts = new Map();
const readGit = (directory, ...args) => {
  if (!directory) return null;
  const key = `${directory}\n${args.join(" ")}`;
  if (gitFacts.has(key)) return gitFacts.get(key);
  // No lookup in a folder that is not there, and at most a few in one call:
  // beyond that the fact is unknown, which is read as protected.
  if (gitFacts.size >= GIT_READ_LIMIT || !fs.existsSync(directory)) { gitFacts.set(key, null); return null; }
  const result = spawnSync("git", ["-C", directory, ...args], { encoding: "utf8", timeout: GIT_READ_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] });
  const fact = result.status === 0 ? String(result.stdout || "").trim() : null;
  gitFacts.set(key, fact);
  return fact;
};
const PUSH_VALUE_OPTIONS = new Set(["--repo", "--receive-pack", "--exec", "--push-option"]);

/**
 * `git push` that rewrites or removes a protected branch. The branch may be
 * named, or left to git: with no refspec, or `HEAD`, git pushes the branch
 * that is checked out, and `--mirror` and `--all` push every branch.
 *
 * A destination that cannot be read (a variable set elsewhere, a checkout
 * git cannot describe) is treated as protected: a forced push whose target
 * is unknown is stopped, not waved through.
 *
 * `worktree` is the folder the push runs in, "" when unknown. `read` is how
 * git is asked, replaceable in tests.
 */
export const pushRewritesProtectedBranch = (args, { worktree = "", substitutes = [], read = readGit } = {}) => {
  let force = false;
  let removes = false;
  let mirror = false;
  let all = false;
  let prune = false;
  const plainArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    const { value } = word;
    if (value === "--" && !word.quoted) { plainArgs.push(...args.slice(index + 1)); break; }
    if (value.startsWith("--")) {
      if (/^--force(?:-with-lease|-if-includes)?(?:=.*)?$/.test(value)) force = true;
      else if (value === "--delete") removes = true;
      else if (value === "--mirror") mirror = true;
      else if (value === "--all" || value === "--branches") all = true;
      else if (value === "--prune") prune = true;
      else if (PUSH_VALUE_OPTIONS.has(value)) index += 1;
      continue;
    }
    if (/^-[a-zA-Z]+$/.test(value)) {
      if (value.includes("f")) force = true;
      if (value.includes("d")) removes = true;
      if (value.endsWith("o")) index += 1;
      continue;
    }
    plainArgs.push(word);
  }
  const refspecs = plainArgs.slice(1);
  const rewrites = force || removes || mirror || prune
    || refspecs.some((word) => word.value.startsWith("+") || /^:\S/.test(word.value));
  if (!rewrites) return false;
  if (mirror || all) return true;
  // git is asked once for each fact, however many branches the push names.
  const once = (ask) => { let known = false; let value; return () => { if (!known) { value = ask(); known = true; } return value; }; };
  const current = once(() => read(worktree, "symbolic-ref", "--quiet", "--short", "HEAD"));
  const mainBranch = once(() => (read(worktree, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD") || "").replace(/^[^/]+\//, ""));
  const isProtected = (branch) => {
    // Unknown is protected.
    if (branch === null || branch === undefined || branch === "") return true;
    if (PROTECTED_BRANCH.test(branch)) return true;
    return Boolean(mainBranch()) && mainBranch() === branch;
  };
  if (!refspecs.length) return prune ? force || removes : isProtected(current());
  return refspecs.some((word) => {
    if (word.dynamic) {
      const namesCurrent = substitutes.some((text) => /^git\s+(?:branch\s+--show-current|rev-parse\s+--abbrev-ref\s+HEAD|symbolic-ref\s+(?:--short\s+)?HEAD)\b/.test(text.trim()));
      return namesCurrent ? isProtected(current()) : true;
    }
    const value = word.value.replace(/^\+/, "");
    if (/[$`]/.test(value)) return true;
    const destination = value.includes(":") ? value.slice(value.indexOf(":") + 1) : value;
    if (/^refs\/(?!heads\/)/.test(destination)) return false;
    const branch = destination.replace(/^refs\/heads\//, "");
    if (branch === "HEAD" || branch === "@") return isProtected(current());
    if (/[*?]/.test(branch)) return true;
    return isProtected(branch);
  });
};

/**
 * Whether a push only reports what it would send. Options are read in the
 * order they were typed: `--no-dry-run` after `--dry-run` cancels it, and a
 * word that is the value of `-o` is not an option at all.
 */
export const pushIsPreview = (args) => {
  let preview = false;
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    const { value } = word;
    if (value === "--" && !word.quoted) break;
    if (PUSH_VALUE_OPTIONS.has(value) || /^-[a-zA-Z]*o$/.test(value)) { index += 1; continue; }
    if (word.quoted || word.dynamic) continue;
    if (value === "--dry-run" || /^-[a-np-zA-Z]*n[a-zA-Z]*$/.test(value)) preview = true;
    else if (value === "--no-dry-run") preview = false;
  }
  return preview;
};

const DELIVERY_REMOTES = /^(?:heroku|dokku|production|prod|live)$/i;
// A push to a remote that deploys what it receives: `git push heroku main`.
export const pushDeploys = (args) => {
  const [remote, ...refspecs] = plain(args, PUSH_VALUE_OPTIONS);
  return remote && DELIVERY_REMOTES.test(remote)
    && (!refspecs.length || refspecs.some((value) => PROTECTED_BRANCH.test(value.replace(/^\+/, "").split(":").pop().replace(/^refs\/heads\//, ""))))
    ? remote : "";
};

// ---------------------------------------------------------------- tools

/**
 * A finding names the reason and, for the approval that may later cover it:
 *
 * - `operation`: the words a recorded action must contain, used when the
 *   hook's own reading of the command text finds none (`railway up` has no
 *   word such as "deploy" in it);
 * - `targets`: what the command names, which the record must list. When a
 *   rule leaves it out, the hook's own reading of the command finds the
 *   target, as it did before the table existed (`kubectl delete secret NAME`).
 *
 * A delivery always states its targets, an empty list when the command names
 * none: the hook's general reading would otherwise take the first plain word.
 */
const found = (reason, operation, targets) => ({ known: true, finding: { reason, operation, ...(targets !== undefined ? { targets } : {}) } });
const delivery = (operation, targets = []) => found(DELIVERY_REASON, operation, targets.filter(Boolean));
// The project, app or environment a command names with an option: what an
// approval for it must list.
const named = (args, ...options) => options.map((option) => optionValue(args, option)).filter((value) => typeof value === "string" && value && !value.startsWith("-"));
const NOTHING = Object.freeze({ known: true, finding: null });
// A flag of one of the table's tools counts wherever it stands, quoted or
// not (the program sees the same word), unless the word before it is an
// option known to take a value: `--message --dry-run` sends that message.
const TAKES_A_VALUE = new Set([
  "--message", "-m", "--title", "--notes", "--body", "--token", "--name", "--tag", "--only", "--except", "--project", "-P",
  "--app", "-a", "--branch", "--channel", "--env", "-e", "--config", "-c", "--registry", "--otp", "--access", "--filter",
  "--dir", "--site", "--alias", "--region", "--image", "--strategy", "--profile", "--stack", "--stage", "--target",
  "--scope", "--cwd", "--prefix", "--workspace", "-w", "--context", "--namespace", "-n", "--kubeconfig", "-f", "--file",
  "--set", "--values", "--version", "--description", "--commit-message", "--project-ref", "--service", "-s"
]);
const flagGiven = (args, ...flags) => {
  let previous = null;
  for (const word of args) {
    if (word.value === "--" && !word.quoted) return false;
    const given = flags.includes(word.value)
      || flags.some((flag) => flag.startsWith("--") && word.value.startsWith(`${flag}=`) && !/=(?:false|none|0|no)$/i.test(word.value));
    if (!word.dynamic && given && !(previous && TAKES_A_VALUE.has(previous.value))) return true;
    previous = word;
  }
  return false;
};
const helpAsked = (args) => flagGiven(args, "--help", "-h");
const previewAsked = (args) => flagGiven(args, "--help", "-h", "--dry-run");

const PACKAGE_MANAGER_VALUES = new Set([
  "--registry", "-w", "--workspace", "--prefix", "--userconfig", "--otp", "--tag", "--access", "-C", "--dir",
  "--filter", "-F", "--cwd", "--cache", "--loglevel"
]);
// npm runs any unambiguous beginning of a command's name: `npm pub`.
const NPM_PUBLISH = /^pu(?:b(?:l(?:i(?:s(?:h)?)?)?)?)?$/;
const PUBLISHERS = new Set(["lerna", "changeset", "poetry", "uv", "vsce", "ovsx", "flit", "hatch", "amplify"]);
const OWN_COMMANDS = new Set([
  "add", "install", "i", "remove", "rm", "uninstall", "update", "up", "upgrade", "test", "t", "start", "build", "init", "create",
  "link", "unlink", "pack", "audit", "outdated", "why", "list", "ls", "info", "view", "config", "cache", "store", "dedupe",
  "prune", "rebuild", "import", "patch", "fetch", "login", "logout", "whoami", "bin", "root", "help", "version",
  "set", "workspace", "workspaces", "plugin", "pm", "x", "exec", "dlx", "node", "lint", "format", "dev", "typecheck", "check"
]);
const packageManager = (name, args) => {
  const words = plain(args, PACKAGE_MANAGER_VALUES);
  const [first, second] = name === "yarn" && words[0] === "npm" ? words.slice(1) : words;
  const publishes = name === "npm" ? NPM_PUBLISH.test(first || "") : first === "publish";
  if (publishes) return previewAsked(args) ? NOTHING : delivery(["publish", "package"], [second || "."]);
  if (first === "unpublish") return previewAsked(args) ? NOTHING : delivery(["delete"], second ? [second] : []);
  if (name === "npm" && first === "dist-tag" && second === "add") return delivery(["promote"]);
  if (name === "npm" && ((first === "owner" && ["add", "rm"].includes(second)) || (first === "access" && second && !["get", "list", "ls"].includes(second))
    || (first === "token" && ["create", "revoke"].includes(second)))) return found(AUTHORITY_REASON, ["change", "access"]);
  // `pnpm changeset publish` and `yarn lerna publish` run that tool.
  if (name !== "npm" && second === "publish" && PUBLISHERS.has(first)) return previewAsked(args) ? NOTHING : delivery(["publish"]);
  // Everything else a package manager runs is still read by the general
  // reading, as before the table. A script is read as well: from the package
  // the command chose, with the words the command passes on to it.
  const scriptName = (first === "run" || first === "run-script") ? second
    // yarn, pnpm and bun also run a script named without `run`.
    // (`pnpm deploy` is pnpm's own command for copying a package, not a script.)
    : (name !== "npm" && first && !OWN_COMMANDS.has(first) && !(name === "pnpm" && first === "deploy") ? first : "");
  if (!scriptName) return { known: false, finding: null };
  // The package manager reads its own options up to a bare `--`, before or
  // after the script's name. Everything after `--`, and plain words after
  // the name, are passed on to the script.
  const dash = args.findIndex((word) => word.value === "--" && !word.quoted);
  const own = dash < 0 ? args : args.slice(0, dash);
  const ownPlain = plain(own, PACKAGE_MANAGER_VALUES);
  const passed = [...ownPlain.slice(ownPlain.indexOf(scriptName) + 1), ...(dash < 0 ? [] : args.slice(dash + 1).map((word) => word.value))];
  // A workspace or a filter chooses a package this reading cannot find.
  const elsewhere = own.some((word) => /^(?:-w|--workspace|--workspaces|--filter|-F|-r|--recursive)(?:=|$)/.test(word.value));
  const folder = optionValue(own, "--prefix", "-C", "--dir", "--cwd");
  return { known: false, finding: null, script: elsewhere ? "" : scriptName, scriptArgs: passed, scriptFolder: folder || "", scriptAlone: switchedOn(own, "--ignore-scripts") };
};

const VERCEL_VALUES = new Set([
  "--token", "-t", "--scope", "-S", "--cwd", "--local-config", "-A", "--global-config", "-Q", "--build-env", "-b",
  "--env", "-e", "--meta", "-m", "--regions", "--name", "-n", "--team", "-T", "--target", "--archive"
]);
const VERCEL_COMMANDS = new Set([
  "alias", "bisect", "build", "certs", "dev", "dns", "domains", "env", "git", "help", "init", "inspect", "install",
  "integration", "link", "list", "ls", "login", "logout", "logs", "project", "projects", "promote", "pull", "redeploy",
  "remove", "rm", "rollback", "switch", "teams", "telemetry", "whoami", "target", "blob", "cache", "curl", "open", "deploy"
]);
const vercel = (args) => {
  if (helpAsked(args)) return NOTHING;
  const [first, second, third] = plain(args, VERCEL_VALUES);
  const target = optionValue(args, "--target");
  // `vercel apps/web --prod` deploys that folder: a first word that is not one
  // of vercel's commands is the folder to deploy.
  const deploys = first === undefined || first === "deploy" || !VERCEL_COMMANDS.has(first);
  const production = switchedOn(args, "--prod", "--production") || target === "production"
    || (deploys && args.some((word) => word.value === "production"));
  if (deploys && production) return delivery(["deploy"]);
  if ((first === "promote" || first === "rollback") && second === "status") return NOTHING;
  if (first === "promote") return delivery(["promote"]);
  if (first === "alias" && (second === "set" || (second && !["ls", "list", "rm", "remove"].includes(second)))) return delivery(["deploy"]);
  if (first === "domains" && ["rm", "remove"].includes(second)) return found(INFRASTRUCTURE_REASON, ["delete"]);
  if (first === "rollback") return delivery(["deploy"]);
  if (first === "env" && ["add", "rm", "remove"].includes(second)) return found(AUTHORITY_REASON, [second === "add" ? "set" : "delete", "secret"], [third].filter(Boolean));
  if (first === "remove" || first === "rm") return found(INFRASTRUCTURE_REASON, ["delete"]);
  return NOTHING;
};

const KUBECTL_VALUES = new Set(["-n", "--namespace", "--context", "--cluster", "--kubeconfig", "-f", "--filename", "-l", "--selector", "-o", "--output", "-c", "--container", "--user", "--as"]);
const KUBECTL_CHANGES = new Set(["apply", "create", "replace", "patch", "edit", "scale", "autoscale", "set", "label", "annotate", "expose", "run", "cp", "exec"]);
const KUBECTL_REMOVES = new Set(["delete", "drain", "cordon", "taint"]);
const kubectl = (args, line) => {
  if (exemptingFlag(args, "--help", "-h") || args.some((word) => /^--dry-run(?:=(?:client|server))?$/.test(word.value))) return NOTHING;
  // `--local` changes the file it is given and prints it; the cluster is not asked.
  if (switchedOn(args, "--local")) return NOTHING;
  const [verb, resource] = plain(args, KUBECTL_VALUES);
  // `secret NAME`, `secret/NAME` and `secret,configmap NAME` all name the kind first.
  const kinds = String(resource || "").split("/")[0].split(",").filter(Boolean);
  const kind = kinds[0] || "";
  // Secrets and access roles are protected in every cluster. The approval
  // names the kind and the target, which the hook reads from the command.
  if (verb === "delete" && kinds.some((each) => /^(?:secrets?|clusterroles?|clusterrolebindings?|roles?|rolebindings?)$/.test(each))) return found(INFRASTRUCTURE_REASON);
  const production = namesProduction(line);
  if (!production) return NOTHING;
  // `kubectl set env --list`, `kubectl label --list`: the list form only shows.
  if (switchedOn(args, "--list")) return NOTHING;
  if (verb === "delete") {
    return kinds.length && kinds.every((each) => /^(?:pods?|po|jobs?|events?|ev)$/.test(each)) ? NOTHING : found(INFRASTRUCTURE_REASON, ["delete"]);
  }
  if (KUBECTL_REMOVES.has(verb)) return found(INFRASTRUCTURE_REASON, ["delete"]);
  const where = named(args, "-n", "--namespace", "--context");
  if (verb === "apply" && kind === "view-last-applied") return NOTHING;
  if (verb === "rollout") return ["restart", "undo", "pause", "resume"].includes(kind) ? delivery(["deploy"], where) : NOTHING;
  if (KUBECTL_CHANGES.has(verb) && verb !== "exec" && verb !== "cp") return delivery(["deploy"], where);
  return NOTHING;
};

const STRIPE_MONEY = /^(?:refunds?|payouts?|transfers?|charges?|payment_intents?|topups?|invoices?)$/;
const STRIPE_WRITES = /^(?:create|update|cancel|capture|confirm|pay|reverse|finalize|send|void)$/;
const moneyOperation = (resource) => (/^refund/.test(resource) ? ["refund"] : /^payout/.test(resource) ? ["payout"] : /^transfer/.test(resource) ? ["transfer"] : ["charge"]);
// The Stripe CLI works on test data unless the command says `--live` or
// carries a live key.
const stripe = (args, line, text) => {
  const [resource, verb] = plain(args, new Set(["--api-key", "--project-name", "-d", "--data", "--stripe-account", "--idempotency"]));
  const live = switchedOn(args, "--live") || /\b[sr]k_live_/.test(text);
  if (live && STRIPE_MONEY.test(resource || "") && STRIPE_WRITES.test(verb || "")) return found(MONEY_REASON, moneyOperation(resource));
  if (live && /^(?:post|delete)$/i.test(resource || "") && /\/v1\/(?:refunds|payouts|transfers|charges|payment_intents|topups)\b/.test(verb || "")) {
    return found(MONEY_REASON, moneyOperation(verb.split("/v1/")[1]));
  }
  return NOTHING;
};

const PAYMENT_API = /https?:\/\/(?:api\.stripe\.com\/v1\/(refunds|payouts|transfers|charges|payment_intents|topups)|api(?:-m)?\.paypal\.com\/v\d\/payments\/(payouts|captures\/[^/\s]+\/refund)|api\.razorpay\.com\/v1\/(payouts|refunds|transfers|payments\/[^/\s]+\/refund))/i;
const HTTP_VALUE_OPTIONS = new Set(["-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "--json", "-F", "--form", "-H", "--header", "-X", "--request", "-u", "--user", "-o", "--output", "-T", "--upload-file", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie", "--url", "-w", "--write-out", "--connect-timeout", "-m", "--max-time", "--retry"]);
const HTTP_WRITE_OPTIONS = /^(?:-d|--data(?:-raw|-binary|-urlencode)?|-F|--form|-T|--upload-file|--json)$/;
// curl and its like. Asking for a page (no method, no body) changes nothing.
const httpClient = (args, line, text) => {
  const method = (optionValue(args, "-X", "--request") || args.map((word) => word.value.match(/^-X([A-Za-z]+)$/)?.[1]).find(Boolean) || "").toUpperCase();
  const sends = args.some((word) => HTTP_WRITE_OPTIONS.test(word.value) || /^(?:--data|--form|--json)=/.test(word.value) || /^-[dFT]./.test(word.value));
  const asksOnly = method === "GET" || (switchedOn(args, "-G", "--get") && !method);
  const writes = !asksOnly && (sends || (method && method !== "GET" && method !== "HEAD" && method !== "OPTIONS"));
  if (!writes) return NOTHING;
  const addresses = [optionValue(args, "--url"), ...plain(args, HTTP_VALUE_OPTIONS)].filter(Boolean).join(" ");
  const payment = addresses.match(PAYMENT_API);
  if (payment && (/\b[sr]k_live_/.test(text) || !/api\.stripe\.com/i.test(payment[0]))) {
    return found(MONEY_REASON, moneyOperation((payment[1] || payment[2] || payment[3] || "").toLowerCase()));
  }
  if (payment && !/\b[sr]k_test_/.test(text)) return found(MONEY_REASON, moneyOperation((payment[1] || "").toLowerCase()));
  // Anything else a write may do is left to the general reading.
  return { known: false, finding: null };
};

const gh = (args) => {
  if (helpAsked(args)) return NOTHING;
  const words = plain(args, new Set(["-R", "--repo", "-X", "--method", "-H", "--header", "-f", "-F", "--field", "--raw-field", "--jq", "-q", "--body", "-b", "--env", "-e", "--org", "-o", "--visibility", "--title", "-t", "--notes", "-n", "--notes-file", "--target"]));
  const [group, action, third] = words;
  if (group === "release" && action === "create") return previewAsked(args) ? NOTHING : delivery(["release"], third ? [third] : []);
  if (group === "workflow") return { known: false, finding: null };
  if (group === "release" && action === "edit" && /^--draft=false$/.test(args.find((word) => word.value.startsWith("--draft"))?.value || "")) return delivery(["release"]);
  if (group === "repo" && action === "delete") return found(REPOSITORY_REASON, ["delete"]);
  if (group === "repo" && action === "edit" && optionValue(args, "--visibility") === "public") return found(AUTHORITY_REASON, ["change", "access"]);
  if (group === "secret" && ["set", "delete", "remove"].includes(action)) return found(AUTHORITY_REASON, [action === "set" ? "set" : "delete", "secret"], [third].filter(Boolean));
  if (group === "api") {
    const method = (optionValue(args, "-X", "--method") || args.map((word) => word.value.match(/^-X([A-Za-z]+)$/)?.[1]).find(Boolean) || "").toUpperCase();
    const address = action || "";
    if (method === "DELETE" && /^\/?repos\/[^/]+\/[^/]+\/?$/.test(address)) return found(REPOSITORY_REASON, ["delete"]);
    if (["DELETE", "PUT", "PATCH"].includes(method) && /^\/?repos\/[^/]+\/[^/]+\/branches\/[^/]+\/protection\b/.test(address)) return found(REPOSITORY_REASON, ["delete", "protection"]);
  }
  return NOTHING;
};

const first = (args, takesValue) => plain(args, takesValue);

const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal)$/i;
// The host a client is pointed at, when it is not this computer: from a host
// option, or from an address among its words. "" when local or unsaid.
const remoteHost = (args, hostOptions) => {
  const named = optionValue(args, ...hostOptions);
  if (named !== undefined) return LOCAL_HOST.test(named) ? "" : named || "unknown";
  for (const word of args) {
    const host = word.value.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?\s]+)/i)?.[1];
    if (host) return LOCAL_HOST.test(host) ? "" : host;
  }
  return "";
};
/**
 * psql, mysql, mongosh and redis-cli, when the command names where it
 * connects. On a host that is this computer (`-h localhost`) the command is
 * let through. On any other, and for an address held in a variable, the hook
 * judges the statement: `sql` is what the command was given to run, for the
 * hook's statement reader, and `removes` is the answer for a client that
 * does not speak SQL. A command that does not say where it connects is left
 * to the general reading.
 */
const databaseClient = (hostOptions, statementOptions, removes = null) => (args) => {
  const explicitHost = optionValue(args, ...hostOptions);
  const address = args.find((word) => /^[a-z][a-z0-9+.-]*:\/\//i.test(word.value));
  // An address held in a variable (`psql "$DATABASE_URL"`) may be any
  // database, the live one included: it is read as not this computer.
  const unsaid = args.some((word) => /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(word.value)) || /^\$/.test(explicitHost || "");
  if (explicitHost === undefined && !address && !unsaid) return { known: false, finding: null };
  if (!unsaid && !remoteHost(args, hostOptions)) return { known: true, finding: null, localDatabase: true };
  const statements = [];
  for (let index = 0; index < args.length; index += 1) {
    const { value } = args[index];
    if (statementOptions.includes(value) && args[index + 1]) statements.push(args[index + 1].value);
    const inline = statementOptions.map((option) => (option.startsWith("--") && value.startsWith(`${option}=`) ? value.slice(option.length + 1) : "")).find(Boolean);
    if (inline) statements.push(inline);
  }
  if (removes) {
    const text = [...statements, ...plain(args, new Set([...hostOptions, "-p", "--port", "-a", "--pass", "-n"]))].join(" ");
    return removes(text) ? found(INFRASTRUCTURE_REASON, ["delete"], []) : { known: false, finding: null };
  }
  // Where it connects, as the command wrote it: a host, an address without
  // its password, or the variable that holds the address.
  const written = address?.value.replace(/\/\/[^@/\s]*@/, "//");
  const variable = args.find((word) => /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(word.value))?.value;
  const database = optionValue(args, "-d", "--dbname", "-D", "--database");
  // psql and mysql also take the database as a plain word.
  const positional = plain(args, new Set([...hostOptions, ...statementOptions, "-p", "--port", "-U", "--username", "-u", "--user", "-d", "--dbname", "-D", "--database", "-f", "--file", "-v", "--set", "-o", "--output", "-P", "--password"]))
    .filter((value) => value !== written && value !== variable && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value));
  const place = [explicitHost, written, variable, database, ...positional].filter(Boolean);
  return { known: false, finding: null, remoteDatabase: true, sql: statements, place };
};
const AWS_VALUES = new Set(["--profile", "--region", "--endpoint-url", "--output", "--query"]);
const GCLOUD_VALUES = new Set(["--project", "--region", "--zone", "--account", "--configuration", "--format"]);

/**
 * The go-live and destroy tools the stop knows by name. Each entry answers
 * for its tool: `known` says the tool was recognised, so the general reading
 * of the words "deploy" and "production" does not second-guess it.
 */
const TOOLS = new Map([
  // git is judged by the hook's own git reading; nothing else is guessed from its words.
  ["git", () => NOTHING],
  ["npm", (args) => packageManager("npm", args)],
  ["pnpm", (args) => packageManager("pnpm", args)],
  ["yarn", (args) => packageManager("yarn", args)],
  ["bun", (args) => packageManager("bun", args)],
  ["vercel", vercel],
  ["vc", vercel],
  ["gh", gh],
  ["kubectl", kubectl],
  ["stripe", stripe],
  ["psql", databaseClient(["-h", "--host"], ["-c", "--command"])],
  ["mysql", databaseClient(["-h", "--host"], ["-e", "--execute"])],
  ["mariadb", databaseClient(["-h", "--host"], ["-e", "--execute"])],
  ["mongosh", databaseClient(["--host"], ["--eval"], (text) => /\bdropDatabase\s*\(|\.drop\s*\(\s*\)|\.(?:deleteMany|remove)\s*\(\s*\{\s*\}\s*\)/.test(text))],
  ["redis-cli", databaseClient(["-h", "-u"], [], (text) => /^\s*flush(?:all|db)\b/i.test(text))],
  // A SQLite database kept in memory is gone when the command ends anyway.
  ["sqlite3", (args) => (args.some((word) => word.value === ":memory:") ? { known: true, finding: null, localDatabase: true } : { known: false, finding: null })],
  ["docker", (args, line) => {
    const words = first(args, new Set(["-f", "--file", "-p", "--project-name", "--env-file", "--profile", "-H", "--host", "--context"]));
    const compose = words[0] === "compose" && !switchedOn(args, "--dry-run") ? words[1] : "";
    return compose === "up" && namesProduction(line) ? delivery(["deploy"]) : { known: false, finding: null };
  }],
  ["docker-compose", (args, line) => (!switchedOn(args, "--dry-run") && first(args, new Set(["-f", "--file", "-p", "--project-name", "--env-file", "--profile"]))[0] === "up" && namesProduction(line)
    ? delivery(["deploy"]) : { known: false, finding: null })],
  ["curl", httpClient],
  ["http", httpClient],
  ["https", httpClient],
  ["cargo", (args) => (first(args)[0] === "publish" && !previewAsked(args) ? delivery(["publish"]) : NOTHING)],
  ["twine", (args) => (first(args)[0] === "upload" && !helpAsked(args) ? delivery(["publish"]) : NOTHING)],
  ["gem", (args) => (first(args)[0] === "push" && !helpAsked(args) ? delivery(["publish"]) : NOTHING)],
  ...[...PUBLISHERS].map((tool) => [tool, (args) => (first(args)[0] === "publish" && !previewAsked(args) ? delivery(["publish"]) : NOTHING)]),
  ["np", (args) => (previewAsked(args) || switchedOn(args, "--preview") ? NOTHING : delivery(["publish"]))],
  ["release-it", (args) => (previewAsked(args) ? NOTHING : delivery(["release"]))],
  ["semantic-release", (args) => (previewAsked(args) || switchedOn(args, "-d") ? NOTHING : delivery(["release"]))],
  ["fastlane", (args) => {
    const [lane, action] = first(args);
    if (helpAsked(args) || !["deliver", "release", "supply", "upload_to_app_store", "upload_to_play_store"].includes(lane)) return NOTHING;
    return /^(?:download_metadata|download_screenshots|init|generate_summary)$/.test(action || "") ? NOTHING : delivery(["release"]);
  }],
  ["convex", (args) => (first(args)[0] === "deploy" && !previewAsked(args) ? delivery(["deploy"]) : NOTHING)],
  ["dropdb", (args) => (remoteHost(args, ["-h", "--host"]) ? found(INFRASTRUCTURE_REASON, ["drop", "database"], plain(args, new Set(["-h", "--host", "-p", "--port", "-U", "--username"])).slice(-1)) : NOTHING)],
  ["netlify", (args) => (first(args, new Set(["--dir", "-d", "--site", "-s", "--auth", "-a", "--message", "-m", "--alias", "--functions", "-f", "--filter"]))[0] === "deploy"
    && switchedOn(args, "--prod", "-p", "--prod-if-unlocked") && !helpAsked(args) ? delivery(["deploy"], named(args, "--site", "-s")) : NOTHING)],
  ["firebase", (args) => {
    if (previewAsked(args)) return NOTHING;
    const [command] = first(args, new Set(["--project", "-P", "--only", "--except", "--token", "--config", "-c", "--message", "-m"]));
    if (command === "deploy") return delivery(["deploy"], named(args, "--project", "-P"));
    if (command === "firestore:delete" && switchedOn(args, "--all-collections", "-r", "--recursive")) return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (command === "database:remove" || command === "hosting:disable") return found(INFRASTRUCTURE_REASON, ["delete"]);
    return NOTHING;
  }],
  ["wrangler", (args) => {
    if (previewAsked(args)) return NOTHING;
    const [command, second, third] = first(args, new Set(["--config", "-c", "--env", "-e", "--name", "--branch", "--project-name", "--commit-hash", "--commit-message", "--compatibility-date"]));
    if (command === "deploy" || command === "publish") return delivery(["deploy"], named(args, "--name", "--env", "-e"));
    if (command === "pages" && (second === "deploy" || second === "publish")) {
      return PRODUCTION_NAME.test(optionValue(args, "--branch") || "") ? delivery(["deploy"], named(args, "--project-name", "--branch")) : NOTHING;
    }
    if (command === "secret" && ["put", "delete", "bulk"].includes(second)) return found(AUTHORITY_REASON, [second === "delete" ? "delete" : "set", "secret"]);
    if (command === "delete") return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (["d1", "r2", "kv"].includes(command) && [second, third].includes("delete")) return found(INFRASTRUCTURE_REASON, ["delete"]);
    return NOTHING;
  }],
  ["fly", (args) => flyctl(args)],
  ["flyctl", (args) => flyctl(args)],
  ["railway", (args) => (helpAsked(args) ? NOTHING
    : first(args, new Set(["--service", "-s", "--environment", "-e"]))[0] === "up" ? delivery(["deploy"], named(args, "--service", "-s", "--environment", "-e"))
      : first(args)[0] === "delete" ? found(INFRASTRUCTURE_REASON, ["delete"]) : NOTHING)],
  ["eas", (args) => {
    if (helpAsked(args)) return NOTHING;
    const [command] = first(args, new Set(["--platform", "-p", "--profile", "-e", "--branch", "--channel", "--message", "-m", "--path", "--id"]));
    if (command === "submit") return delivery(["release"]);
    if (command === "build" && switchedOn(args, "--auto-submit", "--auto-submit-with-profile")) return delivery(["release"]);
    if (command === "update" && PRODUCTION_NAME.test(optionValue(args, "--branch") ?? optionValue(args, "--channel") ?? "")) return delivery(["release"], named(args, "--branch", "--channel"));
    return NOTHING;
  }],
  ["heroku", (args) => {
    if (helpAsked(args)) return NOTHING;
    const [command] = first(args, new Set(["-a", "--app", "-r", "--remote", "--confirm"]));
    if (["pg:reset", "apps:destroy", "destroy", "pg:destroy", "addons:destroy"].includes(command)) return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (["config:set", "config:unset"].includes(command)) return found(AUTHORITY_REASON, [command === "config:set" ? "set" : "delete", "secret"]);
    if (["container:release", "releases:rollback", "rollback", "pipelines:promote"].includes(command)) return delivery(["deploy"], named(args, "-a", "--app"));
    return NOTHING;
  }],
  ["helm", (args, line) => {
    if (previewAsked(args) || !namesProduction(line)) return NOTHING;
    const [command] = first(args, new Set(["-n", "--namespace", "--kube-context", "--kubeconfig", "-f", "--values", "--set", "--version"]));
    if (["uninstall", "delete"].includes(command)) return found(INFRASTRUCTURE_REASON, ["delete"]);
    return ["upgrade", "install", "rollback"].includes(command) ? delivery(["deploy"], named(args, "-n", "--namespace", "--kube-context")) : NOTHING;
  }],
  ["terraform", (args, line) => terraform(args, line)],
  ["tofu", (args, line) => terraform(args, line)],
  ["terragrunt", (args, line) => terraform(args, line)],
  ["pulumi", (args, line) => (!helpAsked(args) && namesProduction(line) && first(args, new Set(["--stack", "-s", "--cwd", "-C"]))[0] === "destroy" ? found(INFRASTRUCTURE_REASON, ["destroy"]) : NOTHING)],
  ["cdk", (args, line) => (!helpAsked(args) && namesProduction(line) && first(args, new Set(["--profile", "--app", "-a", "--context", "-c"]))[0] === "destroy" ? found(INFRASTRUCTURE_REASON, ["destroy"]) : NOTHING)],
  ["prisma", (args) => {
    const [group, action] = first(args, new Set(["--schema"]));
    return group === "migrate" && action === "deploy" && !helpAsked(args) ? delivery(["migrate"]) : NOTHING;
  }]
]);
function flyctl(args) {
  if (helpAsked(args)) return NOTHING;
  const [command, second] = first(args, new Set(["-a", "--app", "-c", "--config", "--image", "-i", "--region", "-r", "--strategy"]));
  if (command === "deploy") return switchedOn(args, "--build-only") ? NOTHING : delivery(["deploy"], named(args, "-a", "--app"));
  if (command === "secrets" && ["set", "unset", "import"].includes(second)) return found(AUTHORITY_REASON, [second === "unset" ? "delete" : "set", "secret"]);
  if ((command === "apps" && second === "destroy") || command === "destroy") return found(INFRASTRUCTURE_REASON, ["destroy"]);
  return NOTHING;
}
function terraform(args, line) {
  if (helpAsked(args) || switchedOn(args, "-help")) return NOTHING;
  const words = first(args, new Set(["-chdir", "-var-file", "-var", "-target", "-state", "-backend-config", "--terragrunt-working-dir"]))
    .filter((value) => value !== "run-all");
  const [command] = words;
  // A local or throwaway stack is destroyed every day. Only a line that
  // names production is the extreme case.
  if (!namesProduction(line)) return NOTHING;
  if (command === "destroy") return found(INFRASTRUCTURE_REASON, ["destroy"]);
  if (command === "apply" && switchedOn(args, "-destroy", "--destroy")) return found(INFRASTRUCTURE_REASON, ["destroy"]);
  if (command === "apply" && switchedOn(args, "-auto-approve", "--auto-approve")) return delivery(["deploy"]);
  return NOTHING;
}

/**
 * Tools whose other commands the general reading still judges (`aws iam ...`,
 * `gcloud ... iam`, a deploy that names production): only what is added here
 * is decided here.
 */
const ADDITIONS = new Map([
  ["aws", (args) => {
    const [service, action, ...rest] = first(args, AWS_VALUES);
    if (service === "s3" && switchedOn(args, "--dryrun")) return null;
    if (args.some((word) => word.value === "--generate-cli-skeleton")) return null;
    if (service === "s3" && action === "rb") return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (service === "s3" && action === "rm" && switchedOn(args, "--recursive")) return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (service === "s3" && action === "sync" && switchedOn(args, "--delete") && namesProduction(rest.join(" "))) return delivery(["deploy"]);
    if (service === "cloudformation" && action === "delete-stack") return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (service === "rds" && action === "delete-db-cluster") return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (service === "s3api" && action === "delete-bucket") return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (service === "ec2" && action === "terminate-instances" && !switchedOn(args, "--dry-run")) return found(INFRASTRUCTURE_REASON, ["delete"]);
    return null;
  }],
  ["gcloud", (args) => {
    const words = first(args, GCLOUD_VALUES).filter((value) => value !== "beta" && value !== "alpha");
    const [group, second, third] = words;
    if (["app", "run", "functions"].includes(group) && second === "deploy") return delivery(["deploy"], [third, ...named(args, "--project")]);
    if (group === "projects" && second === "delete") return found(INFRASTRUCTURE_REASON, ["delete"]);
    if (group === "sql" && second === "instances" && third === "delete") return found(INFRASTRUCTURE_REASON, ["delete"]);
    return null;
  }],
  ["supabase", (args) => {
    if (helpAsked(args)) return null;
    const [group, action] = first(args, new Set(["--project-ref", "--workdir", "--db-url", "--password", "-p", "--env-file"]));
    if (group === "functions" && action === "deploy") {
      const [, , ...functions] = first(args, new Set(["--project-ref", "--workdir", "--db-url", "--password", "-p", "--env-file", "--import-map"]));
      // `--prune` also deletes functions that exist only on the project, so an approval must name it.
      return delivery(["deploy"], [...functions, ...named(args, "--project-ref"), ...(switchedOn(args, "--prune") ? ["--prune"] : [])]);
    }
    if (group === "migration" && ["up", "repair"].includes(action) && switchedOn(args, "--linked")) return delivery(["migrate"]);
    if (group === "secrets" && ["set", "unset"].includes(action)) return found(AUTHORITY_REASON, [action === "set" ? "set" : "delete", "secret"]);
    if (group === "projects" && action === "delete") return found(INFRASTRUCTURE_REASON, ["delete"]);
    return null;
  }]
]);

// Words that are the commands of the table's tools, not things they act on.
const COMMAND_VOCABULARY = new Set([
  "deploy", "publish", "unpublish", "promote", "rollback", "release", "delete", "destroy", "remove", "rm", "up", "submit", "update",
  "build", "apply", "set", "unset", "put", "add", "env", "secret", "secrets", "functions", "pages", "projects", "sql", "instances",
  "app", "apps", "run", "repo", "api", "migrate", "migration", "compose", "s3", "s3api", "rb", "sync", "rollout", "restart", "undo",
  "scale", "patch", "replace", "create", "alias", "domains", "upload", "push", "edit", "pause", "resume", "label", "annotate",
  "expose", "autoscale", "drain", "cordon", "taint", "upgrade", "install", "uninstall", "cloudformation", "ec2", "rds",
  "delete-stack", "terminate-instances", "delete-db-cluster", "delete-bucket", "dist-tag", "owner", "access", "token", "revoke",
  "refunds", "payouts", "transfers", "charges", "payment_intents", "topups", "invoices", "d1", "r2", "kv", "bulk", "repair",
  "pg:reset", "apps:destroy", "pg:destroy", "addons:destroy", "config:set", "config:unset", "container:release",
  "releases:rollback", "pipelines:promote", "firestore:delete", "database:remove", "hosting:disable", "npm", "run-all", "post"
]);

/**
 * What the table says about one invocation. `line` is the whole command
 * line, read only for whether it names production (`cd prod && ...`). `text`
 * is this invocation alone, read for an address or a key it carries.
 *
 * - `known: true` and a finding: critical, with the reason, the operation an
 *   approval must name, and the targets when the command names them.
 * - `known: true`, no finding: the tool is in the table and this command of
 *   it is not critical. The general reading is skipped.
 * - `known: true` with `script`: `npm run <script>`; the caller reads the
 *   script from package.json.
 * - `known: false`: not in the table. The general reading decides.
 */
export const knownToolFinding = (words, line = "", text = "") => {
  const name = commandName(words);
  const args = words.slice(1);
  // `--help` and `--version` print and exit, whatever the tool.
  if (flagGiven(args, "--help", "--version")) return NOTHING;
  const rule = TOOLS.get(name);
  const addition = rule ? null : ADDITIONS.get(name);
  const answer = (rule ? rule(args, line, text || line) || NOTHING : (addition ? addition(args, line, text || line) : null)) || { known: false, finding: null };
  if (!answer.finding) return answer;
  // What an approval must list: the targets the rule states, and every other
  // thing the command names, so that the same command aimed elsewhere (another
  // project, function, address or app) is not covered by it. Words of the
  // command's own vocabulary are left out.
  // The words that lead a command are its own (`functions deploy`); a later
  // word is something it acts on, even when it is spelled like a command.
  const everything = [];
  let leading = true;
  for (const word of args) {
    const { value } = word;
    if (value === "--" || !value) continue;
    if (value.startsWith("-")) { const at = value.indexOf("="); if (at > 0) everything.push(value.slice(at + 1)); continue; }
    if (leading && COMMAND_VOCABULARY.has(value)) continue;
    leading = false;
    everything.push(value);
  }
  const stated = answer.finding.targets || [];
  return { ...answer, finding: { ...answer.finding, targets: [...new Set([...stated, ...everything])] } };
};

// ---------------------------------------------------------------- readings

/**
 * Other ways to read a line, for what the first reading cannot see:
 *
 * - a variable set on this same line and used later on it:
 *   `P=publish; npm $P`, `C='vercel --prod'; $C`, `B=main; git push -f origin $B`;
 * - text piped to xargs, which runs it as the command's last words:
 *   `echo publish | xargs npm`.
 *
 * Each reading is the line as the shell would run it, as far as the line
 * itself says. A reading is only ever judged in addition to the line as
 * written, so it can add a stop and never remove one. A variable the line
 * does not set stays as written.
 */
// Group 2 is a name being set, group 6 the names being unset.
const ASSIGNMENT = /(^|[;&|\n(]\s*)(?:(?:export\s+|local\s+|readonly\s+|declare\s+(?:-\w+\s+)*)?([A-Za-z_][A-Za-z0-9_]*)=(?:'([^']*)'|"([^"$`\\]*)"|([^\s;&|'"$`\\()<>]*))|unset\s+((?:-[fv]\s+)?[A-Za-z_][A-Za-z0-9_ ]*))(?=\s*(?:;|&&|\n|$))/g;
// A value is filled in only when it is plain words. The shell does not read
// an expanded value for `;` or `|`, so `MSG='; firebase deploy;'; echo $MSG`
// prints text and runs nothing more.
const PLAIN_VALUE = /^[A-Za-z0-9_@%+=:,.\/~ -]*$/;
const XARGS = /(?:^|[;&|\n(]\s*)(?:echo|printf)\s+((?:'[^']*'|"[^"]*"|[^|;&\n'"])+?)\s*\|\s*xargs\s+((?:-[A-Za-z]+(?:\s+(?:\{\}|\d+))?\s+)*)([^|;&\n]+)/g;
const substituteVariables = (text, values, state) => {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === "\\" && !state.single) { out += char + (text[index + 1] ?? ""); index += 1; continue; }
    if (char === "'" && !state.double) { state.single = !state.single; out += char; continue; }
    if (char === '"' && !state.single) { state.double = !state.double; out += char; continue; }
    if (char === "$" && !state.single) {
      const match = text.slice(index).match(/^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/);
      const name = match && (match[1] || match[2]);
      if (name && values.has(name)) { out += values.get(name); state.changed = true; index += match[0].length - 1; continue; }
    }
    out += char;
  }
  return out;
};
const READING_LIMIT = 20000;
// `echo publish | xargs npm` becomes `npm publish` where it stands, so a line
// with two of them reads as two commands.
const withXargsRun = (text) => text.replace(XARGS, (whole, said, options, command) => {
  const lead = whole.match(/^[;&|\n(]\s*/)?.[0] || "";
  return `${lead}${command.trim()} ${said.trim().replace(/^(['"])(.*)\1$/, "$2")}`;
});
export const otherReadings = (source) => {
  const line = String(source || "");
  if (line.length > READING_LIMIT) return [];
  const readings = [];
  if (line.includes("=") && line.includes("$")) {
    const values = new Map();
    const state = { single: false, double: false, changed: false };
    let out = "";
    let from = 0;
    for (const match of line.matchAll(ASSIGNMENT)) {
      const end = match.index + match[0].length;
      if (match[6] !== undefined) {
        out += substituteVariables(line.slice(from, end), values, state);
        for (const name of match[6].split(/\s+/)) values.delete(name);
      } else {
        const value = match[3] ?? match[4] ?? match[5] ?? "";
        if (PLAIN_VALUE.test(value)) {
          // In this reading the value appears where it is used, so the
          // assignment is left empty: `RUN='npm publish'; $RUN` is one publish.
          out += substituteVariables(line.slice(from, match.index + match[1].length), values, state) + `${match[2]}=`;
          values.set(match[2], value);
        } else {
          out += substituteVariables(line.slice(from, end), values, state);
          values.delete(match[2]);
        }
      }
      from = end;
    }
    out += substituteVariables(line.slice(from), values, state);
    if (state.changed) readings.push(out);
  }
  // Each reading is the whole line, seen with more known.
  if (line.includes("xargs")) for (const text of [line, ...readings]) readings.push(withXargsRun(text));
  return [...new Set(readings)].filter((reading) => reading !== line);
};
