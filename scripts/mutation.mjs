#!/usr/bin/env node
/**
 * Mutation testing and answer-key replay for the test suite, with no
 * dependencies (plan section 9, step 3: a slimmed suite must catch every
 * answer key and kill at least as many mutants as the suite it replaces).
 *
 *   node scripts/mutation.mjs run  --label new [--rev HEAD] [--repo .] [--patch file] [--modules a,b]
 *                                  [--workers 4] [--jobs 6] [--minutes 90] [--out dir] [--candidates file]
 *                                  [--files part,part]   (only suite files whose path holds a part; for trials)
 *                                  [--temp dir]          (test temp folders and the throwaway home)
 *                                  [--resume] [--reuse-baseline] [--recheck]   (go on from, or recheck the timeouts of, a run in --out)
 *   node scripts/mutation.mjs keys --label new [--rev HEAD] [--repo .] [--patch file] [--keys ci/answer-key-mutants.json]
 *                                  [--only SO02,SO05] [--jobs 6] [--out dir] [--candidates file] [--baseline baseline.json] [--all-catchers]
 *   (--candidates names tests/removal-candidates.json: a kill or catch made only by a listed test is reported apart)
 *   node scripts/mutation.mjs compare <before summary.json> <after summary.json> [--json]
 *   node scripts/mutation.mjs sites <module> [--repo .]       lists every site and whether the sample takes it
 *
 * `run` copies the commit (`--rev`, plus an optional `git apply` patch) into
 * one clone per worker under the output folder, so the working copy is never
 * touched. It runs every suite file once on the unchanged code with V8
 * coverage, which gives each test's pass or fail and which mutation sites each
 * file executes. A sentinel (a comment appended to the module) finds tests
 * that fail on any change of bytes, such as the pinned payload digest; they do
 * not count as kills for that module. Then each sampled mutant runs only the
 * files that execute its site, fastest first, until a test that passed on the
 * unchanged code fails (killed) or every file passes (survived). A file that
 * runs past its time limit twice (the second time with three times as long)
 * kills the mutant and is reported as a timeout.
 *
 * Operators: negate a condition, swap a comparison, drop a return value,
 * replace a constant (boolean, number, string or regular expression) and
 * remove a call statement. The sample is deterministic: a site is taken when a
 * hash of its module, operator and line text falls under that operator's rate,
 * which comes from the reference tree (this script's own). The same line in an
 * older commit is therefore sampled the same way, and `compare` matches the
 * two runs by site. `compare` holds only when the second run kills at least
 * as many on every shared module and ran every module the first one measured,
 * with at most 5% of each module's mutants not run (a run stopped by its time
 * cap); otherwise it prints "Does not hold" and exits 1.
 *
 * `keys` re-introduces Super-outer's own recorded misses (ci/answer-key-mutants.json)
 * one at a time and runs every suite file that imports, starts or names a
 * changed file. A key is caught when a test that passed on the unchanged code
 * fails, and does not also fail when only a comment is added to those files.
 * Files nearest the change run first, and a key is proved at its first catch
 * by a test that is not a removal candidate (--all-catchers runs every file).
 * The runner's own tests (files that import this script or name the keys
 * file) never run for a key: their check that every key fits the code fails
 * whenever a key is put back, so they would count as a catch of every key.
 *
 * Tests run with HOME and TMPDIR in a throwaway folder (--temp, else the
 * system temp folder; it must be outside the signed-in user's home, which the
 * kit's tests refuse), Jev off, no keys and no profile folder variables in the
 * environment. The clones and reports go in --out. The run stops starting
 * work when the disk holding --out has less than 3 GiB free.
 * Node >= 20.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isMainModule } from "../src/is-main.mjs";

const REF_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPORTER = path.join(REF_ROOT, "scripts", "mutation-reporter.mjs");
export const CONFIG_FILE = "ci/mutation.json";
export const KEYS_FILE = "ci/answer-key-mutants.json";
export const TEST_FOLDERS = Object.freeze(["tests", "developer-update/tests", "harness-kit/tests"]);
export const OPERATORS = Object.freeze(["negate-condition", "swap-comparison", "drop-return", "replace-constant", "remove-call"]);
const MIN_FREE_BYTES = 3 * 1024 ** 3;
const OUTPUT_LIMIT = 64 * 1024 * 1024;

// ---------------------------------------------------------------------------
// A small JavaScript tokenizer: enough to tell code from strings, template
// literals, regular expressions and comments, which is all the operators need.
// ---------------------------------------------------------------------------

const PUNCTUATORS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=",
  "&=", "|=", "^=", "<<", ">>", "**",
  "{", "}", "(", ")", "[", "]", ";", ",", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^",
  "!", "~", "?", ":", "=", ".", "@", "#",
];
const KEYWORDS = new Set([
  "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do",
  "else", "export", "extends", "finally", "for", "function", "if", "import", "in", "instanceof", "let",
  "new", "return", "super", "switch", "this", "throw", "try", "typeof", "var", "void", "while", "with",
  "yield", "of", "async", "static", "get", "set", "from", "as", "null", "true", "false", "undefined",
]);
// After these words a "/" starts a regular expression, not a division.
const REGEX_AFTER_WORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const IDENT_START = /[A-Za-z_$\u0080-￿]/;
const IDENT_PART = /[\w$\u0080-￿]/;
const NUMBER = /^(?:0[xX][\da-fA-F_]+n?|0[oO][0-7_]+n?|0[bB][01_]+n?|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?n?)/;

const regexAllowedAfter = (previous) => {
  if (!previous) return true;
  if (previous.type === "ident") return REGEX_AFTER_WORDS.has(previous.value);
  if (previous.type === "punct") return ![")", "]"].includes(previous.value) && previous.value !== "++" && previous.value !== "--";
  return false;
};

/**
 * Tokens of `source`: { type, value, start, end, nl } with type ident, num,
 * str, tmpl, regex or punct. Comments and whitespace are dropped; `nl` says a
 * line break came before the token. A template literal is one token, its
 * expressions included, so nothing inside one is mutated.
 */
export function tokenize(source) {
  const tokens = [];
  const n = source.length;

  // Lexes from `from`; when `untilBrace`, stops after the "}" that closes a
  // template expression and returns the index after it.
  const lex = (from, untilBrace, out) => {
    let i = from;
    let depth = 0;
    let newline = false;
    while (i < n) {
      const c = source[i];
      if (c === "\n") { newline = true; i += 1; continue; }
      if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === " " || c === "﻿" || c === " " || c === " ") { i += 1; continue; }
      if (c === "#" && i === 0 && source[1] === "!") { while (i < n && source[i] !== "\n") i += 1; continue; }
      if (c === "/" && source[i + 1] === "/") { while (i < n && source[i] !== "\n") i += 1; continue; }
      if (c === "/" && source[i + 1] === "*") {
        const close = source.indexOf("*/", i + 2);
        const end = close < 0 ? n : close + 2;
        if (source.slice(i, end).includes("\n")) newline = true;
        i = end;
        continue;
      }
      const start = i;
      const push = (type, end) => {
        out.push({ type, value: source.slice(start, end), start, end, nl: newline });
        newline = false;
        i = end;
      };
      if (untilBrace) {
        if (c === "{") depth += 1;
        if (c === "}") {
          if (depth === 0) return i + 1;
          depth -= 1;
        }
      }
      if (c === "\"" || c === "'") {
        let j = i + 1;
        while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
        push("str", Math.min(n, j + 1));
        continue;
      }
      if (c === "`") {
        let j = i + 1;
        while (j < n && source[j] !== "`") {
          if (source[j] === "\\") { j += 2; continue; }
          if (source[j] === "$" && source[j + 1] === "{") { j = lex(j + 2, true, []); continue; }
          j += 1;
        }
        push("tmpl", Math.min(n, j + 1));
        continue;
      }
      if (c === "/" && regexAllowedAfter(out[out.length - 1])) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n && source[j] !== "\n") {
          const d = source[j];
          if (d === "\\") { j += 2; continue; }
          if (d === "[") inClass = true;
          else if (d === "]") inClass = false;
          else if (d === "/" && !inClass) { closed = true; break; }
          j += 1;
        }
        if (closed) {
          j += 1;
          while (j < n && /[a-z]/.test(source[j])) j += 1;
          push("regex", j);
          continue;
        }
      }
      if (/\d/.test(c) || (c === "." && /\d/.test(source[i + 1] ?? ""))) {
        const match = NUMBER.exec(source.slice(i, i + 64));
        if (match) { push("num", i + match[0].length); continue; }
      }
      if (IDENT_START.test(c) || (c === "\\" && source[i + 1] === "u")) {
        let j = i + 1;
        while (j < n && IDENT_PART.test(source[j])) j += 1;
        push("ident", j);
        continue;
      }
      const punct = PUNCTUATORS.find((p) => source.startsWith(p, i));
      push("punct", i + (punct ? punct.length : 1));
    }
    return i;
  };

  lex(0, false, tokens);
  return tokens;
}

/** For every bracket token, the index of its partner: { open: close } and { close: open }. */
export function bracketPairs(tokens) {
  const pairs = new Map();
  const stack = [];
  const opens = { "(": ")", "[": "]", "{": "}" };
  tokens.forEach((token, index) => {
    if (token.type !== "punct") return;
    if (opens[token.value]) stack.push(index);
    else if (token.value === ")" || token.value === "]" || token.value === "}") {
      // An unbalanced close (rare in valid code) pops nothing.
      for (let k = stack.length - 1; k >= 0; k -= 1) {
        if (opens[tokens[stack[k]].value] === token.value) {
          const open = stack[k];
          stack.length = k;
          pairs.set(open, index);
          pairs.set(index, open);
          break;
        }
      }
    }
  });
  return pairs;
}

const lineStarts = (source) => {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === "\n") starts.push(i + 1);
  return starts;
};
const lineOf = (starts, offset) => {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return lo;
};

// ---------------------------------------------------------------------------
// Regions: a module can limit its sites to named functions and to the blocks
// that follow an anchor line (the hook's decision paths).
// ---------------------------------------------------------------------------

/** [start, end) offsets of each named function and anchored block in `source`. */
export function findRegions(source, tokens, { functions = [], blocks = [] } = {}) {
  const pairs = bracketPairs(tokens);
  const regions = [];
  const wanted = new Set(functions);
  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k];
    if (token.type !== "ident") continue;
    // const name = <expression>;
    if ((token.value === "const" || token.value === "let") && tokens[k + 1]?.type === "ident" && wanted.has(tokens[k + 1].value) && tokens[k + 2]?.value === "=") {
      let j = k + 3;
      while (j < tokens.length && tokens[j].value !== ";") {
        if (pairs.has(j) && pairs.get(j) > j) j = pairs.get(j);
        j += 1;
      }
      regions.push({ name: tokens[k + 1].value, start: token.start, end: (tokens[j] ?? tokens[tokens.length - 1]).end });
    }
    // function name(...) { ... }
    if (token.value === "function" && tokens[k + 1]?.type === "ident" && wanted.has(tokens[k + 1].value) && tokens[k + 2]?.value === "(") {
      const close = pairs.get(k + 2);
      const body = close !== undefined && tokens[close + 1]?.value === "{" ? close + 1 : -1;
      if (body > 0 && pairs.has(body)) regions.push({ name: tokens[k + 1].value, start: token.start, end: tokens[pairs.get(body)].end });
    }
  }
  for (const anchor of blocks) {
    const at = source.indexOf(anchor);
    if (at < 0) continue;
    const open = tokens.findIndex((token) => token.start >= at + anchor.length && token.value === "{");
    if (open >= 0 && pairs.has(open)) regions.push({ name: anchor, start: at, end: tokens[pairs.get(open)].end });
  }
  return regions;
}

// ---------------------------------------------------------------------------
// Mutation sites.
// ---------------------------------------------------------------------------

const SWAPS = { "===": "!==", "!==": "===", "==": "!=", "!=": "==", "<": ">=", ">": "<=", "<=": ">", ">=": "<" };
const STATEMENT_BEFORE = new Set([";", "{", "}"]);

const constantReplacement = (token, previous, next, beforePrevious) => {
  if (token.type === "ident" && (token.value === "true" || token.value === "false")) {
    if (previous?.value === "." || previous?.value === "?.") return null;
    return token.value === "true" ? "false" : "true";
  }
  if (token.type === "num") {
    if (/n$/.test(token.value) || /^0[xXoObB]/.test(token.value)) return null;
    const value = Number(token.value.replaceAll("_", ""));
    if (!Number.isFinite(value)) return null;
    if (value === 0) return "1";
    if (value === 1) return "0";
    return Number.isInteger(value) ? String(value + 1) : "0";
  }
  if (token.type === "str") {
    if (previous?.type === "ident" && (previous.value === "from" || previous.value === "import")) return null;
    if (previous?.value === "(" && beforePrevious?.type === "ident" && (beforePrevious.value === "import" || beforePrevious.value === "require")) return null;
    if (next?.value === ":" && (previous?.value === "{" || previous?.value === ",")) return null;
    if (token.value === "\"use strict\"" || token.value === "'use strict'") return null;
    return token.value.length > 2 ? "\"\"" : "\"__mutant__\"";
  }
  if (token.type === "regex") {
    const flags = token.value.slice(token.value.lastIndexOf("/") + 1);
    return `/(?!)/${flags}`;
  }
  return null;
};

/**
 * Every mutation site in `source`: { op, start, end, replacement, line, text }.
 * `regions` ([start, end) pairs) limits the sites to those starting inside one.
 */
export function mutationSites(source, { regions = null } = {}) {
  const tokens = tokenize(source);
  const pairs = bracketPairs(tokens);
  const starts = lineStarts(source);
  const sites = [];
  const inRegion = (offset) => !regions || regions.some((region) => offset >= region.start && offset < region.end);
  const add = (op, start, end, replacement) => {
    if (!inRegion(start)) return;
    const line = lineOf(starts, start);
    const lineEnd = starts[line + 1] !== undefined ? starts[line + 1] - 1 : source.length;
    sites.push({ op, start, end, replacement, line: line + 1, text: source.slice(starts[line], lineEnd).trim() });
  };
  const controlHeaderClose = (index) => {
    if (tokens[index]?.value !== ")") return false;
    const open = pairs.get(index);
    if (open === undefined) return false;
    const before = tokens[open - 1];
    if (before?.type !== "ident") return false;
    if (["if", "for", "while"].includes(before.value)) return true;
    return before.value === "await" && tokens[open - 2]?.value === "for";
  };

  for (let k = 0; k < tokens.length; k += 1) {
    const token = tokens[k];
    const previous = tokens[k - 1];
    const next = tokens[k + 1];

    // negate-condition: if (x) / while (x) -> !(x)
    if (token.type === "ident" && (token.value === "if" || token.value === "while") && next?.value === "(") {
      const close = pairs.get(k + 1);
      if (close !== undefined && close > k + 2) {
        const from = tokens[k + 2].start;
        const to = tokens[close - 1].end;
        add("negate-condition", from, to, `!(${source.slice(from, to)})`);
      }
    }

    // swap-comparison
    if (token.type === "punct" && SWAPS[token.value]) add("swap-comparison", token.start, token.end, SWAPS[token.value]);

    // drop-return: a value becomes undefined; a bare return is removed.
    if (token.type === "ident" && token.value === "return") {
      if (!next || next.value === ";" || next.value === "}" || next.nl) {
        add("drop-return", token.start, token.end, ";");
      } else {
        let j = k + 1;
        // To the end of the statement: a ";" or the close of the block around it.
        while (j < tokens.length && tokens[j].value !== ";" && !(tokens[j].type === "punct" && [")", "]", "}"].includes(tokens[j].value))) {
          if (pairs.has(j) && pairs.get(j) > j) j = pairs.get(j);
          j += 1;
        }
        const last = tokens[j - 1];
        const exprText = source.slice(next.start, last.end);
        if (last && last.end > next.start && exprText !== "undefined") add("drop-return", token.start, last.end, "return undefined");
      }
    }

    // replace-constant
    if (["ident", "num", "str", "regex"].includes(token.type)) {
      const replacement = constantReplacement(token, previous, next, tokens[k - 2]);
      if (replacement !== null) add("replace-constant", token.start, token.end, replacement);
    }

    // remove-call: a statement that is only a call, such as `fs.writeFileSync(a, b);`
    const statementStart = k === 0
      || (previous?.type === "punct" && STATEMENT_BEFORE.has(previous.value))
      || (previous?.type === "ident" && previous.value === "else")
      || controlHeaderClose(k - 1);
    if (statementStart && token.type === "ident") {
      let j = k;
      if (tokens[j].value === "await") j += 1;
      const head = tokens[j];
      if (head?.type === "ident" && (!KEYWORDS.has(head.value) || head.value === "this" || head.value === "super")) {
        j += 1;
        let calls = 0;
        for (;;) {
          const t = tokens[j];
          if (!t) break;
          if ((t.value === "." || t.value === "?.") && tokens[j + 1]?.type === "ident") { j += 2; continue; }
          if (t.value === "?." && tokens[j + 1]?.value === "(") { j += 1; continue; }
          if ((t.value === "(" || t.value === "[") && pairs.has(j)) {
            if (t.value === "(") calls += 1;
            j = pairs.get(j) + 1;
            continue;
          }
          break;
        }
        if (calls > 0 && tokens[j]?.value === ";") add("remove-call", token.start, tokens[j - 1].end, "void 0");
      }
    }
  }
  return sites;
}

/** Applies one site to `source`. */
export const applySite = (source, site) => source.slice(0, site.start) + site.replacement + source.slice(site.end);

/**
 * Gives each site a key that survives edits elsewhere in the file: the
 * operator, the trimmed line, the site's place among that operator's sites on
 * the line, and how many identical lines came before.
 */
export function keySites(sites) {
  const perLine = new Map();
  const seen = new Map();
  return sites.map((site) => {
    const lineKey = `${site.op}|${site.line}`;
    const place = perLine.get(lineKey) ?? 0;
    perLine.set(lineKey, place + 1);
    const base = `${site.op}|${site.text}|${place}`;
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return { ...site, key: `${base}#${occurrence}` };
  });
}

/** A number in [0, 1) from a string, the same on every machine. */
export const unitHash = (text) => parseInt(createHash("sha256").update(text).digest("hex").slice(0, 12), 16) / 2 ** 48;

/** Per-operator rates that take about `perOperator` sites of each operator from `referenceSites`. */
export function samplingRates(referenceSites, perOperator) {
  const counts = Object.fromEntries(OPERATORS.map((op) => [op, 0]));
  for (const site of referenceSites) counts[site.op] += 1;
  return Object.fromEntries(OPERATORS.map((op) => [op, counts[op] ? Math.min(1, perOperator / counts[op]) : 0]));
}

/** The sites the sample takes: those whose hash falls under their operator's rate. */
export const sampleSites = (keyedSites, module, rates) =>
  keyedSites.filter((site) => unitHash(`${module}|${site.key}`) < (rates[site.op] ?? 0));

/** The configured sites of `module` in `root`, keyed, with the sample marked. */
export function moduleSites(root, moduleConfig, rates) {
  const file = path.join(root, moduleConfig.path);
  if (!fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, "utf8");
  const regions = moduleConfig.functions || moduleConfig.blocks
    ? findRegions(source, tokenize(source), { functions: moduleConfig.functions ?? [], blocks: moduleConfig.blocks ?? [] })
    : null;
  const sites = keySites(mutationSites(source, { regions }));
  const taken = new Set(sampleSites(sites, moduleConfig.path, rates).map((site) => site.key));
  return { source, regions, sites: sites.map((site) => ({ ...site, sampled: taken.has(site.key) })) };
}

/** The reference tree's rates for a module, so every tree samples the same lines. */
export function referenceRates(moduleConfig, referenceRoot = REF_ROOT) {
  const reference = moduleSites(referenceRoot, moduleConfig, {});
  if (!reference) throw new Error(`${moduleConfig.path} is missing from the reference tree ${referenceRoot}`);
  return samplingRates(reference.sites, moduleConfig.per_operator);
}

// ---------------------------------------------------------------------------
// Coverage: which sites a test file executes.
// ---------------------------------------------------------------------------

/**
 * Marks the sites a process executed, from one V8 coverage script entry: a
 * site ran when the innermost range holding its start has a count above 0.
 */
export function executedSites(functions, offsets) {
  const ranges = [];
  for (const fn of functions ?? []) for (const range of fn.ranges ?? []) ranges.push(range);
  return offsets.map((offset) => {
    let best = null;
    for (const range of ranges) {
      if (range.startOffset <= offset && offset < range.endOffset && (!best || range.endOffset - range.startOffset <= best.endOffset - best.startOffset)) best = range;
    }
    return Boolean(best && best.count > 0);
  });
}

/** Reads a NODE_V8_COVERAGE folder: for each target module, whether it loaded and which of its site offsets ran. */
export function readCoverage(folder, targets) {
  const result = Object.fromEntries(Object.keys(targets).map((module) => [module, { loaded: false, ran: new Set() }]));
  let names = [];
  try { names = fs.readdirSync(folder); } catch { return result; }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let report;
    try { report = JSON.parse(fs.readFileSync(path.join(folder, name), "utf8")); } catch { continue; }
    for (const script of report.result ?? []) {
      if (!String(script.url).startsWith("file:")) continue;
      let file;
      try { file = fileURLToPath(script.url).split(path.sep).join("/"); } catch { continue; }
      for (const [module, offsets] of Object.entries(targets)) {
        if (!file.endsWith(`/${module}`)) continue;
        const entry = result[module];
        entry.loaded = true;
        const open = offsets.map((offset, index) => [offset, index]).filter(([, index]) => !entry.ran.has(index));
        if (!open.length) continue;
        const ran = executedSites(script.functions, open.map(([offset]) => offset));
        open.forEach(([, index], at) => { if (ran[at]) entry.ran.add(index); });
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Running test files.
// ---------------------------------------------------------------------------

/** Every suite file of `root`, repo-relative, sorted. */
export function suiteFiles(root) {
  const files = [];
  for (const folder of TEST_FOLDERS) {
    let names = [];
    try { names = fs.readdirSync(path.join(root, folder)); } catch { continue; }
    for (const name of names) if (name.endsWith(".test.mjs")) files.push(`${folder}/${name}`);
  }
  return files.sort();
}

// Folders that would otherwise point a test at the developer's own profile.
const PROFILE_VARIABLES = ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "HARNESS_KIT_DATA_HOME", "HARNESS_KIT_CONFIG_HOME", "SUPER_OUTER_CONFIG_DIR", "SUPER_OUTER_DATA_DIR", "SUPER_OUTER_INSTALL_HOME"];
const KEY_VARIABLES = [
  "OPENROUTER_API_KEY", "SUPER_OUTER_OPENROUTER_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GH_TOKEN", "GITHUB_TOKEN",
  "SUPER_OUTER_JEV_RECORD", "SUPER_OUTER_JEV_MODEL", "SUPER_OUTER_JEV_ENDPOINT", "SUPER_OUTER_ANSWER_KEYS",
  "SUPER_OUTER_BASELINE_ROOT", "SUPER_OUTER_ENFORCEMENT", "SUPER_OUTER_HOOK_DEADLINE_MS", "NODE_TEST_CONTEXT",
  "NODE_OPTIONS", "NODE_V8_COVERAGE",
];

/**
 * The environment every test run gets: a throwaway home, no keys, Jev off, and
 * no folder variable that points into a profile. The home must sit outside
 * the signed-in user's home: the kit's tests refuse any folder inside it.
 */
export function testEnv(home, base = process.env) {
  const env = { ...base };
  for (const name of [...KEY_VARIABLES, ...PROFILE_VARIABLES]) delete env[name];
  fs.mkdirSync(home, { recursive: true });
  return {
    ...env,
    LC_ALL: "C",
    HOME: home,
    USERPROFILE: home,
    SUPER_OUTER_JEV: "off",
    HARNESS_KIT_SELF_UPDATE: "off",
    GIT_AUTHOR_NAME: "Mutation Runner",
    GIT_AUTHOR_EMAIL: "mutation@example.invalid",
    GIT_COMMITTER_NAME: "Mutation Runner",
    GIT_COMMITTER_EMAIL: "mutation@example.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

let runCounter = 0;

/**
 * Runs one test file in `tree`. Returns { status: pass|fail|timeout|error,
 * failed: [{ id, failure, message }], passed: [ids], seconds }.
 */
export function runTestFile({ tree, file, env, scratch, timeoutMs, coverage = null }) {
  return new Promise((resolve) => {
    runCounter += 1;
    const tmp = path.join(scratch, `t${process.pid}-${runCounter}`);
    fs.mkdirSync(tmp, { recursive: true });
    const childEnv = { ...env, TMPDIR: tmp };
    if (coverage) childEnv.NODE_V8_COVERAGE = coverage;
    const started = process.hrtime.bigint();
    const child = spawn(process.execPath, ["--test", `--test-reporter=${REPORTER}`, "--test-reporter-destination=stdout", file], {
      cwd: tree,
      env: childEnv,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderrTail = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => { if (stdout.length < OUTPUT_LIMIT) stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderrTail = (stderrTail + chunk).slice(-4000); });
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }, timeoutMs);
    const finish = (code) => {
      clearTimeout(timer);
      // Anything the test left running goes with its group.
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      const failed = [];
      const passed = [];
      for (const line of stdout.split("\n")) {
        if (!line.startsWith("{")) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.skip || event.todo) continue;
        const id = `${file}::${event.nesting}::${event.name}`;
        if (event.ok) passed.push(id);
        else if (event.failure !== "subtestsFailed") failed.push({ id, failure: event.failure, message: event.message });
      }
      fs.rmSync(tmp, { recursive: true, force: true });
      let status = "pass";
      if (timedOut) status = "timeout";
      else if (failed.length) status = "fail";
      else if (code !== 0) status = "error";
      resolve({ status, failed, passed, seconds, code, stderr: status === "error" ? stderrTail : "" });
    };
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(1));
  });
}

/** Runs `items` through `worker` with at most `jobs` at once, in order of start. */
export async function pool(items, jobs, worker) {
  const queue = [...items];
  const results = [];
  const runners = Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      results.push(await worker(item));
    }
  });
  await Promise.all(runners);
  return results;
}

const freeBytes = (folder) => {
  try {
    const stat = fs.statfsSync(folder);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return Infinity;
  }
};

const git = (args, cwd) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: OUTPUT_LIMIT });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.error?.message ?? (result.stderr || result.stdout)}`);
  return result.stdout.trim();
};

/** A clone of `repo` at `rev` in `dir`, with `patch` applied when given. */
export function makeTree({ repo, rev, dir, patch = null }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(["clone", "--quiet", "--local", "--no-checkout", repo, dir], path.dirname(dir));
  git(["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", rev], dir);
  // --index, so a file the patch deletes or adds is also gone from or added to what git tracks.
  if (patch) git(["apply", "--index", "--whitespace=nowarn", path.resolve(patch)], dir);
  return dir;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

/** Test-name patterns of the removal candidates, so a kill that needs them is visible. */
export function candidateMatcher(file) {
  if (!file) return () => false;
  const record = readJson(file);
  const list = record.candidates ?? record.removed ?? [];
  const patterns = list.map((entry) => ({
    file: entry.file,
    name: new RegExp(`^${entry.test.split(/\$\{[^}]*\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`),
  }));
  return (id) => {
    const [file, , name] = id.split("::");
    return patterns.some((pattern) => pattern.file === file && pattern.name.test(name));
  };
}

// ---------------------------------------------------------------------------
// The run.
// ---------------------------------------------------------------------------

const log = (text) => process.stdout.write(`[mutation ${new Date().toISOString().slice(11, 19)}] ${text}\n`);

const fileTimeout = (seconds) => Math.round(Math.max(30, seconds * 4 + 20) * 1000);

async function baselineRun({ tree, files, targets, env, scratch, jobs }) {
  const out = {};
  let done = 0;
  await pool(files, jobs, async (file) => {
    const coverage = path.join(scratch, `cov-${file.replaceAll("/", "_")}`);
    fs.rmSync(coverage, { recursive: true, force: true });
    fs.mkdirSync(coverage, { recursive: true });
    const result = await runTestFile({ tree, file, env, scratch, timeoutMs: 600_000, coverage });
    const covered = readCoverage(coverage, targets);
    fs.rmSync(coverage, { recursive: true, force: true });
    out[file] = {
      status: result.status,
      seconds: Math.round(result.seconds * 10) / 10,
      failed: result.failed.map((entry) => entry.id),
      passed: result.passed.length,
      modules: Object.fromEntries(Object.entries(covered).filter(([, entry]) => entry.loaded).map(([module, entry]) => [module, [...entry.ran].sort((a, b) => a - b)])),
    };
    done += 1;
    if (done % 20 === 0 || done === files.length) log(`baseline ${done}/${files.length}`);
  });
  return out;
}

/** The files whose coverage shows they run a site, fastest first. */
const filesForSite = (baseline, module, siteIndex, excludedFiles) => Object.entries(baseline)
  .filter(([file, entry]) => entry.status !== "timeout" && entry.status !== "error" && !excludedFiles.has(file))
  .filter(([, entry]) => entry.modules[module]?.includes(siteIndex))
  .sort((a, b) => a[1].seconds - b[1].seconds || (a[0] < b[0] ? -1 : 1))
  .map(([file]) => file);

const killersOf = (result, excluded) => result.failed.map((entry) => entry.id).filter((id) => !excluded.has(id));

/** The folder for test temp folders and the throwaway home: --temp, else a new one in the system temp folder. */
const tempRoot = (options) => {
  if (options.temp) { fs.mkdirSync(options.temp, { recursive: true }); return fs.mkdtempSync(path.join(path.resolve(options.temp), "run-")); }
  return fs.mkdtempSync(path.join(os.tmpdir(), "super-outer-mutation-"));
};

export async function runMutation(options) {
  const config = readJson(path.join(REF_ROOT, CONFIG_FILE));
  const out = path.resolve(options.out);
  fs.mkdirSync(out, { recursive: true });
  const temp = tempRoot(options);
  const scratch = path.join(temp, "tmp");
  fs.mkdirSync(scratch, { recursive: true });
  const workers = Number(options.workers ?? config.workers ?? 4);
  const jobs = Number(options.jobs ?? config.jobs ?? 6);
  const minutes = Number(options.minutes ?? config.minutes ?? 90);
  const deadline = Date.now() + minutes * 60_000;
  const isCandidate = candidateMatcher(options.candidates);
  const wantedModules = options.modules ? new Set(options.modules.split(",")) : null;
  const modules = config.modules.filter((module) => !wantedModules || wantedModules.has(module.path));
  const home = path.join(temp, "home");
  const env = testEnv(home);

  log(`trees: ${workers + 1} clones of ${options.rev} from ${options.repo}${options.patch ? ` with ${options.patch}` : ""}`);
  const trees = Array.from({ length: workers + 1 }, (_, index) => makeTree({ repo: options.repo, rev: options.rev, dir: path.join(out, "trees", `t${index}`), patch: options.patch }));
  const [baseTree, ...workerTrees] = trees;

  // Sites and the sample, per module present in this tree.
  const plan = [];
  const targets = {};
  for (const module of modules) {
    const rates = referenceRates(module);
    const sites = moduleSites(baseTree, module, rates);
    if (!sites) { log(`${module.path}: not in this tree`); continue; }
    const sampled = sites.sites.filter((site) => site.sampled);
    plan.push({ module, source: sites.source, sampled, total: sites.sites.length, rates });
    targets[module.path] = sampled.map((site) => site.start);
    log(`${module.path}: ${sites.sites.length} sites, ${sampled.length} sampled`);
  }

  // 1. Every suite file once, unchanged, with coverage.
  const only = options.files ? options.files.split(",") : null;
  const files = suiteFiles(baseTree)
    .filter((file) => !(config.skip_files ?? []).includes(file))
    .filter((file) => !only || only.some((part) => file.includes(part)));
  const baselineFile = path.join(out, "baseline.json");
  let baseline;
  if (options.reuseBaseline && fs.existsSync(baselineFile)) baseline = readJson(baselineFile).files;
  else {
    log(`baseline: ${files.length} files, ${jobs} at a time, with coverage`);
    baseline = await baselineRun({ tree: baseTree, files, targets, env, scratch, jobs });
    writeJson(baselineFile, { rev: options.rev, patch: options.patch ?? null, files: baseline });
  }
  const excluded = new Set(Object.values(baseline).flatMap((entry) => entry.failed));
  const brokenFiles = new Set(Object.entries(baseline).filter(([, entry]) => entry.status === "timeout" || entry.status === "error").map(([file]) => file));

  // 2. The sentinel: tests that fail on any change of bytes do not count for that module.
  // A resumed run (--reuse-baseline) reuses what an earlier run found.
  const sentinelFile = path.join(out, "sentinel.json");
  const earlier = options.reuseBaseline && fs.existsSync(path.join(out, "summary.json")) ? readJson(path.join(out, "summary.json")) : null;
  const sentinel = options.reuseBaseline && fs.existsSync(sentinelFile)
    ? readJson(sentinelFile)
    : Object.fromEntries(Object.entries(earlier?.modules ?? {}).map(([module, entry]) => [module, entry.sentinel_tests ?? []]));
  for (const item of plan) {
    const module = item.module.path;
    if (sentinel[module]) continue;
    const covering = Object.entries(baseline).filter(([file, entry]) => entry.modules[module] && !brokenFiles.has(file)).map(([file]) => file);
    const target = path.join(baseTree, module);
    fs.writeFileSync(target, `${item.source}\n// mutation sentinel\n`);
    const results = await pool(covering, jobs, (file) => runTestFile({ tree: baseTree, file, env, scratch, timeoutMs: fileTimeout(baseline[file].seconds) }));
    fs.writeFileSync(target, item.source);
    sentinel[module] = [...new Set(results.flatMap((result) => killersOf(result, excluded)))].sort();
    writeJson(sentinelFile, sentinel);
    log(`${module}: ${covering.length} files load it; ${sentinel[module].length} tests fail on any change of bytes`);
  }

  // 3. The mutants. --recheck runs again, with the timeout confirmed, only the
  // mutants an earlier run in this folder recorded as killed by a timeout, and
  // keeps every other result.
  const resultsFile = path.join(out, options.recheck ? "recheck.jsonl" : "results.jsonl");
  const done = new Map();
  if (options.recheck) {
    if (!earlier) throw new Error("--recheck needs --reuse-baseline and an earlier summary.json in --out");
    for (const record of earlier.mutants) if (record.by !== "timeout") done.set(`${record.module}|${record.key}`, record);
    fs.writeFileSync(resultsFile, "");
  } else if (options.resume && fs.existsSync(resultsFile)) {
    for (const line of fs.readFileSync(resultsFile, "utf8").split("\n")) if (line.trim()) { const record = JSON.parse(line); done.set(`${record.module}|${record.key}`, record); }
  } else fs.writeFileSync(resultsFile, "");
  // Modules take turns, so a run stopped by its time cap has sampled each of them.
  const queue = [];
  for (let at = 0; plan.some((item) => at < item.sampled.length); at += 1) {
    for (const item of plan) if (at < item.sampled.length) queue.push({ item, site: item.sampled[at], index: at });
  }
  const total = queue.length;
  let finished = 0;
  let stoppedFor = null;
  const runOne = async (tree, { item, site, index }) => {
    const module = item.module.path;
    if (done.has(`${module}|${site.key}`)) return done.get(`${module}|${site.key}`);
    const record = { module, key: site.key, op: site.op, line: site.line, text: site.text.slice(0, 160), replacement: site.replacement.slice(0, 80) };
    if (options.recheck) record.rechecked = "an earlier run recorded a timeout";
    const target = path.join(tree, module);
    const mutated = applySite(item.source, site);
    fs.writeFileSync(target, mutated);
    const started = Date.now();
    try {
      const check = spawnSync(process.execPath, ["--check", target], { encoding: "utf8" });
      if (check.status !== 0) return Object.assign(record, { status: "invalid" });
      const moduleExcluded = new Set([...excluded, ...sentinel[module]]);
      const candidates = filesForSite(baseline, module, index, brokenFiles);
      record.files = candidates.length;
      if (!candidates.length) return Object.assign(record, { status: "no-coverage" });
      const candidateOnly = [];
      for (const file of candidates) {
        let result = await runTestFile({ tree, file, env, scratch, timeoutMs: fileTimeout(baseline[file].seconds) });
        // A busy computer can push a file past its limit: a timeout kills the
        // mutant only if the file times out again with three times as long.
        if (result.status === "timeout") result = await runTestFile({ tree, file, env, scratch, timeoutMs: 3 * fileTimeout(baseline[file].seconds) });
        if (result.status === "timeout") return Object.assign(record, { status: "killed", by: "timeout", killers: [file], candidate_killers: candidateOnly });
        if (result.status === "error") return Object.assign(record, { status: "killed", by: "error", killers: [file], candidate_killers: candidateOnly });
        const killers = killersOf(result, moduleExcluded);
        const real = killers.filter((id) => !isCandidate(id));
        candidateOnly.push(...killers.filter((id) => isCandidate(id)));
        if (real.length) return Object.assign(record, { status: "killed", by: "test", killers: real.slice(0, 5), candidate_killers: candidateOnly });
      }
      return Object.assign(record, { status: candidateOnly.length ? "killed-by-candidates-only" : "survived", candidate_killers: candidateOnly });
    } finally {
      fs.writeFileSync(target, item.source);
      record.seconds = Math.round((Date.now() - started) / 100) / 10;
      fs.appendFileSync(resultsFile, `${JSON.stringify(record)}\n`);
      finished += 1;
      if (finished % 10 === 0) log(`mutants ${finished}/${total}`);
    }
  };
  const records = [];
  await Promise.all(workerTrees.map(async (tree) => {
    while (queue.length) {
      if (Date.now() > deadline) { stoppedFor = `the ${minutes}-minute cap`; break; }
      if (freeBytes(out) < MIN_FREE_BYTES) { stoppedFor = "low disk space"; break; }
      records.push(await runOne(tree, queue.shift()));
    }
  }));
  const notRun = queue.map(({ item, site }) => ({ module: item.module.path, key: site.key, op: site.op, line: site.line, status: "not-run" }));

  const summary = summarise({ label: options.label, rev: options.rev, patch: options.patch ?? null, plan, records: [...records, ...notRun], sentinel, excluded: [...excluded].sort(), brokenFiles: [...brokenFiles].sort(), stoppedFor });
  if (options.recheck) {
    summary.rechecked = records.filter((record) => record.rechecked).length;
    fs.copyFileSync(path.join(out, "summary.json"), path.join(out, "summary-before-recheck.json"));
  }
  writeJson(path.join(out, "summary.json"), summary);
  if (!options.keepTrees) fs.rmSync(path.join(out, "trees"), { recursive: true, force: true });
  fs.rmSync(temp, { recursive: true, force: true });
  return summary;
}

/** Killed, survived and the score per module; a candidate-only kill counts as killed here and is listed. */
export function summarise({ label, rev, patch, plan, records, sentinel, excluded, brokenFiles, stoppedFor }) {
  const modules = {};
  for (const item of plan) {
    const mine = records.filter((record) => record.module === item.module.path);
    const count = (status) => mine.filter((record) => record.status === status).length;
    const killed = count("killed") + count("killed-by-candidates-only");
    const valid = killed + count("survived") + count("no-coverage");
    modules[item.module.path] = {
      sites: item.total,
      sampled: item.sampled.length,
      killed,
      killed_by_timeout: mine.filter((record) => record.by === "timeout").length,
      killed_by_candidates_only: count("killed-by-candidates-only"),
      survived: count("survived"),
      no_coverage: count("no-coverage"),
      invalid: count("invalid"),
      not_run: count("not-run"),
      score: valid ? Math.round((killed / valid) * 1000) / 10 : null,
      sentinel_tests: sentinel[item.module.path] ?? [],
    };
  }
  return {
    schema: "super-outer/mutation-run@1",
    label,
    rev,
    patch,
    stopped_for: stoppedFor,
    excluded_tests: excluded,
    broken_files: brokenFiles,
    modules,
    mutants: records.map((record) => ({ ...record })).sort((a, b) => (a.module < b.module ? -1 : a.module > b.module ? 1 : a.line - b.line)),
  };
}

/**
 * The most of a module's mutants that may be left not run (a run stopped by
 * its time cap or by low disk space) before a comparison against it fails.
 */
export const MAX_NOT_RUN_SHARE = 0.05;

/**
 * Every module `before` measured must be measured again: missing from either
 * run, or with more than `maxNotRunShare` of its mutants not run in either,
 * the module cannot be compared and the comparison does not hold.
 */
export function incompleteModules(before, after, { maxNotRunShare = MAX_NOT_RUN_SHARE } = {}) {
  const incomplete = [];
  for (const module of Object.keys(before.modules ?? {})) {
    for (const run of [before, after]) {
      const mine = (run.mutants ?? []).filter((mutant) => mutant.module === module && mutant.status !== "invalid");
      if (!run.modules?.[module] || !mine.length) { incomplete.push({ module, run: run.label, why: "missing" }); continue; }
      const notRun = mine.filter((mutant) => mutant.status === "not-run").length;
      if (notRun / mine.length > maxNotRunShare) incomplete.push({ module, run: run.label, why: "not-run", not_run: notRun, mutants: mine.length });
    }
  }
  return incomplete;
}

/**
 * Matches two runs by module and site key, and counts kills on the sites both
 * took. It holds when `after` kills at least as many on every shared module
 * and every module `before` measured was run in both (incompleteModules).
 */
export function compareRuns(before, after, { maxNotRunShare = MAX_NOT_RUN_SHARE } = {}) {
  const index = (run) => new Map(run.mutants.filter((mutant) => mutant.status !== "invalid" && mutant.status !== "not-run").map((mutant) => [`${mutant.module}|${mutant.key}`, mutant]));
  const a = index(before);
  const b = index(after);
  const killed = (mutant) => mutant.status === "killed" || mutant.status === "killed-by-candidates-only";
  const modules = {};
  for (const [id, old] of a) {
    const now = b.get(id);
    if (!now) continue;
    const entry = (modules[old.module] ??= { shared: 0, before_killed: 0, after_killed: 0, lost: [], gained: [] });
    entry.shared += 1;
    if (killed(old)) entry.before_killed += 1;
    if (killed(now)) entry.after_killed += 1;
    if (killed(old) && !killed(now)) entry.lost.push({ key: old.key, line: now.line, op: old.op, before_by: old.killers ?? old.by });
    if (!killed(old) && killed(now)) entry.gained.push({ key: old.key, line: now.line, op: old.op, after_by: now.killers ?? now.by });
  }
  const all = Object.values(modules);
  const total = { shared: all.reduce((s, m) => s + m.shared, 0), before_killed: all.reduce((s, m) => s + m.before_killed, 0), after_killed: all.reduce((s, m) => s + m.after_killed, 0) };
  const killsHold = all.every((m) => m.after_killed >= m.before_killed);
  const incomplete = incompleteModules(before, after, { maxNotRunShare });
  return { before: before.label, after: after.label, modules, total, kills_hold: killsHold, incomplete, max_not_run_share: maxNotRunShare, holds: killsHold && !incomplete.length };
}

// ---------------------------------------------------------------------------
// Answer-key mutants: Super-outer's own recorded misses, put back one at a time.
// ---------------------------------------------------------------------------

const IMPORT_SPECIFIERS = /(?:^|[\s;}])(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|(?:^|[\s;(])import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const NAMED_FILE = /[\w.-]+\.(?:mjs|md|json)\b/g;

/** The suite files that import, start or read `changed` files, directly or through other modules. */
export function filesReaching(root, changed, { withLevels = false } = {}) {
  const all = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if ([".git", "node_modules", "dist", "coverage"].includes(name)) continue;
      const rel = dir ? `${dir}/${name}` : name;
      const stat = fs.statSync(path.join(root, rel));
      if (stat.isDirectory()) walk(rel);
      else if (/\.(?:mjs|md|json)$/.test(name)) all.push(rel);
    }
  };
  walk("");
  const byBase = new Map();
  for (const file of all) {
    const base = path.posix.basename(file);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(file);
  }
  const inTests = (file) => TEST_FOLDERS.some((folder) => file.startsWith(`${folder}/`));
  const reverse = new Map();
  const edge = (from, to) => {
    if (!reverse.has(to)) reverse.set(to, new Set());
    reverse.get(to).add(from);
  };
  for (const file of all.filter((name) => name.endsWith(".mjs"))) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const match of text.matchAll(IMPORT_SPECIFIERS)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (!spec?.startsWith(".")) continue;
      edge(file, path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
    }
    if (inTests(file)) for (const match of text.matchAll(NAMED_FILE)) for (const target of byBase.get(match[0]) ?? []) if (target !== file) edge(file, target);
  }
  // Breadth first, so each file's level is how many steps it is from a changed file.
  const level = new Map(changed.map((file) => [file, 0]));
  const queue = [...changed];
  while (queue.length) {
    const file = queue.shift();
    for (const from of reverse.get(file) ?? []) if (!level.has(from)) { level.set(from, level.get(file) + 1); queue.push(from); }
  }
  const suite = new Set(suiteFiles(root));
  const reached = [...level.keys()].filter((file) => suite.has(file)).sort();
  return withLevels ? reached.map((file) => ({ file, level: level.get(file) })) : reached;
}

const RUNNER_FILE = "scripts/mutation.mjs";

/**
 * The suite files that test this runner or read the keys file: they import
 * scripts/mutation.mjs or name the keys file. Their check that every key fits
 * the code fails whenever a key is put back, because the key's text is gone,
 * and passes on the comment-only control, so it would look like a catch of
 * every key. A key replay never runs them and never counts them.
 */
export function runnerTests(root, keysFile = KEYS_FILE) {
  const keysName = path.posix.basename(keysFile);
  return suiteFiles(root).filter((file) => {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    if (text.includes(keysName)) return true;
    for (const match of text.matchAll(IMPORT_SPECIFIERS)) {
      const spec = match[1] ?? match[2] ?? match[3];
      if (spec?.startsWith(".") && path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)) === RUNNER_FILE) return true;
    }
    return false;
  });
}

/** Applies a key's first variant whose every edit finds its text exactly once; null when none fits. */
export function applyKey(root, key) {
  for (const [at, variant] of (key.variants ?? []).entries()) {
    const sources = new Map();
    let fits = true;
    for (const edit of variant) {
      const file = path.join(root, edit.file);
      if (!fs.existsSync(file)) { fits = false; break; }
      const source = sources.get(edit.file) ?? fs.readFileSync(file, "utf8");
      const first = source.indexOf(edit.find);
      if (first < 0 || source.indexOf(edit.find, first + 1) >= 0) { fits = false; break; }
      sources.set(edit.file, source.slice(0, first) + edit.replace + source.slice(first + edit.find.length));
    }
    if (!fits) continue;
    const originals = new Map([...sources.keys()].map((file) => [file, fs.readFileSync(path.join(root, file), "utf8")]));
    for (const [file, source] of sources) fs.writeFileSync(path.join(root, file), source);
    return { variant: at, files: [...sources.keys()], restore: () => { for (const [file, source] of originals) fs.writeFileSync(path.join(root, file), source); } };
  }
  return null;
}

const sentinelText = (file, source) => (file.endsWith(".md") ? `${source}<!-- -->\n` : file.endsWith(".json") ? source : `${source}\n// mutation sentinel\n`);

export async function runKeys(options) {
  const keysFile = options.keys ?? KEYS_FILE;
  const keys = readJson(path.resolve(REF_ROOT, keysFile)).keys;
  const only = options.only ? new Set(options.only.split(",")) : null;
  const out = path.resolve(options.out);
  fs.mkdirSync(out, { recursive: true });
  const temp = tempRoot(options);
  const scratch = path.join(temp, "tmp");
  fs.mkdirSync(scratch, { recursive: true });
  const jobs = Number(options.jobs ?? 6);
  const isCandidate = candidateMatcher(options.candidates);
  const home = path.join(temp, "home");
  const env = testEnv(home);
  // One clone carries the miss; the other carries only a comment in the same
  // files, so a test that fails on any change of bytes (a pinned digest) is told apart.
  const tree = makeTree({ repo: options.repo, rev: options.rev, dir: path.join(out, "trees", "keys"), patch: options.patch });
  const sentinelTree = makeTree({ repo: options.repo, rev: options.rev, dir: path.join(out, "trees", "sentinel"), patch: options.patch });
  // --baseline reuses a run's baseline.json (the same commit and patch); otherwise each file runs once unchanged first.
  const known = options.baseline ? new Map(Object.entries(readJson(options.baseline).files)) : new Map();
  const notCounted = new Set(runnerTests(tree, keysFile));
  const records = [];
  for (const key of keys.filter((entry) => !only || only.has(entry.id))) {
    if (freeBytes(out) < MIN_FREE_BYTES) { records.push({ id: key.id, status: "not-run", why: "low disk space" }); continue; }
    const probe = applyKey(tree, key);
    if (!probe) { records.push({ id: key.id, status: "not-applicable", why: "no variant fits this tree" }); log(`${key.id}: no variant fits`); continue; }
    probe.restore();
    const reached = (key.tests === "all" ? suiteFiles(tree).map((file) => ({ file, level: 1 })) : filesReaching(tree, probe.files, { withLevels: true }))
      .filter(({ file }) => !notCounted.has(file));
    const fresh = reached.map(({ file }) => file).filter((file) => !known.has(file));
    for (const [file, result] of await pool(fresh, jobs, async (file) => [file, await runTestFile({ tree, file, env, scratch, timeoutMs: 600_000 })])) {
      known.set(file, { status: result.status, seconds: result.seconds, failed: result.failed.map((entry) => entry.id) });
    }
    const excluded = new Set(reached.flatMap(({ file }) => known.get(file).failed));
    // The files that held the fix's own regression test first, then the
    // nearest: a test that imports or names the changed file is the likeliest catcher.
    const first = new Set(key.first ?? []);
    const usable = reached
      .filter(({ file }) => ["pass", "fail"].includes(known.get(file).status))
      .sort((a, b) => Number(first.has(b.file)) - Number(first.has(a.file)) || a.level - b.level || known.get(a.file).seconds - known.get(b.file).seconds || (a.file < b.file ? -1 : 1))
      .map(({ file }) => file);

    const applied = applyKey(tree, key);
    const originals = applied.files.map((file) => [file, fs.readFileSync(path.join(sentinelTree, file), "utf8")]);
    for (const [file, source] of originals) fs.writeFileSync(path.join(sentinelTree, file), sentinelText(file, source));
    const started = Date.now();
    const caughtBy = [];
    const candidateCatchers = [];
    const sentinelTests = [];
    let timeouts = 0;
    let ran = 0;
    try {
      await pool(usable, jobs, async (file) => {
        // A key is proved once a test outside the candidates catches it; --all-catchers runs every file.
        if (caughtBy.length && !options.allCatchers) return;
        ran += 1;
        const limit = fileTimeout(known.get(file).seconds);
        const result = await runTestFile({ tree, file, env, scratch, timeoutMs: limit });
        if (result.status === "timeout") { timeouts += 1; return; }
        const ids = killersOf(result, excluded);
        if (!ids.length) return;
        const control = await runTestFile({ tree: sentinelTree, file, env, scratch, timeoutMs: limit });
        const onAnyChange = new Set(killersOf(control, excluded));
        for (const id of ids) {
          if (onAnyChange.has(id)) sentinelTests.push(id);
          else (isCandidate(id) ? candidateCatchers : caughtBy).push(id);
        }
      });
    } finally {
      applied.restore();
      for (const [file, source] of originals) fs.writeFileSync(path.join(sentinelTree, file), source);
    }
    const status = caughtBy.length ? "caught" : candidateCatchers.length ? "caught-by-candidates-only" : "missed";
    records.push({ id: key.id, status, variant: applied.variant, files: usable.length, files_run: ran, caught_by: caughtBy.sort(), candidate_catchers: candidateCatchers.sort(), sentinel_tests: sentinelTests.sort(), timeouts, seconds: Math.round((Date.now() - started) / 100) / 10 });
    log(`${key.id}: ${status} after ${ran} of ${usable.length} files${caughtBy.length ? `; first: ${caughtBy[0]}` : ""}`);
  }
  const summary = { schema: "super-outer/answer-key-mutants-run@1", label: options.label, rev: options.rev, patch: options.patch ?? null, runner_tests_not_counted: [...notCounted].sort(), keys: records };
  writeJson(path.join(out, "keys-summary.json"), summary);
  if (!options.keepTrees) fs.rmSync(path.join(out, "trees"), { recursive: true, force: true });
  fs.rmSync(temp, { recursive: true, force: true });
  return summary;
}

// ---------------------------------------------------------------------------
// Command line.
// ---------------------------------------------------------------------------

const parseArgs = (argv) => {
  const options = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { options._.push(arg); continue; }
    const [name, inline] = arg.slice(2).split("=", 2);
    const camel = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const flags = new Set(["json", "resume", "keepTrees", "reuseBaseline", "allCatchers", "recheck"]);
    if (flags.has(camel)) options[camel] = true;
    else options[camel] = inline ?? argv[(i += 1)];
  }
  return options;
};

async function main(argv) {
  const options = parseArgs(argv);
  const [command, ...rest] = options._;
  options.repo = path.resolve(options.repo ?? REF_ROOT);
  options.rev = options.rev ?? "HEAD";
  options.out = options.out ?? path.join(os.tmpdir(), `super-outer-mutation-${options.label ?? "run"}`);
  if (command === "run") {
    const summary = await runMutation(options);
    for (const [module, entry] of Object.entries(summary.modules)) {
      process.stdout.write(`${module}: ${entry.killed} killed (${entry.killed_by_timeout} by timeout), ${entry.survived} survived, ${entry.no_coverage} not run by any test, ${entry.invalid} invalid, ${entry.not_run} not run; score ${entry.score}%\n`);
    }
    if (summary.stopped_for) process.stdout.write(`Stopped early: ${summary.stopped_for}.\n`);
    process.stdout.write(`Summary: ${path.join(path.resolve(options.out), "summary.json")}\n`);
    return 0;
  }
  if (command === "keys") {
    const summary = await runKeys(options);
    const missed = summary.keys.filter((key) => key.status !== "caught" && key.status !== "not-applicable");
    process.stdout.write(`${summary.keys.filter((key) => key.status === "caught").length} of ${summary.keys.length} keys caught.\n`);
    return missed.length ? 1 : 0;
  }
  if (command === "compare") {
    const [beforeFile, afterFile] = rest;
    if (!beforeFile || !afterFile) { process.stderr.write("compare needs two summary.json files\n"); return 2; }
    const before = readJson(beforeFile);
    const after = readJson(afterFile);
    const result = compareRuns(before, after);
    if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      for (const [module, entry] of Object.entries(result.modules)) process.stdout.write(`${module}: ${entry.shared} shared mutants; ${result.before} killed ${entry.before_killed}, ${result.after} killed ${entry.after_killed}; lost ${entry.lost.length}, gained ${entry.gained.length}\n`);
      const share = `${Math.round(result.max_not_run_share * 100)}%`;
      for (const entry of result.incomplete) {
        process.stdout.write(entry.why === "missing"
          ? `${entry.module}: not measured in ${entry.run}\n`
          : `${entry.module}: ${entry.not_run} of ${entry.mutants} mutants not run in ${entry.run}, more than the ${share} allowed\n`);
      }
      for (const run of [result.before, result.after]) {
        const summary = run === result.before ? before : after;
        if (summary.stopped_for) process.stdout.write(`${run} stopped early: ${summary.stopped_for}.\n`);
      }
      const reasons = [];
      if (!result.kills_hold) reasons.push(`${result.after} kills fewer than ${result.before} on a shared module`);
      if (result.incomplete.length) reasons.push(`a module ${result.before} measured is missing or mostly not run`);
      process.stdout.write(result.holds
        ? `Holds: ${result.after} kills at least as many as ${result.before} on every shared module, and every module ${result.before} measured was run (at most ${share} of its mutants not run).\n`
        : `Does not hold: ${reasons.join("; ")}.\n`);
    }
    return result.holds ? 0 : 1;
  }
  if (command === "sites") {
    const config = readJson(path.join(REF_ROOT, CONFIG_FILE));
    const module = config.modules.find((entry) => entry.path === rest[0]);
    if (!module) { process.stderr.write(`not a configured module: ${rest[0]}\n`); return 2; }
    const sites = moduleSites(options.repo, module, referenceRates(module));
    for (const site of sites.sites) process.stdout.write(`${site.sampled ? "*" : " "} ${String(site.line).padStart(5)} ${site.op.padEnd(17)} ${site.text.slice(0, 100)}\n`);
    process.stdout.write(`${sites.sites.length} sites, ${sites.sites.filter((site) => site.sampled).length} sampled\n`);
    return 0;
  }
  process.stderr.write("usage: node scripts/mutation.mjs run|keys|compare|sites (see the header of scripts/mutation.mjs)\n");
  return 2;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
}
