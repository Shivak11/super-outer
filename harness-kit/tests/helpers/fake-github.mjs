/**
 * An in-memory GitHub for the kit's install, self-update and git-compare
 * tests (builder B2). No network: a "world" holds one repository's commits
 * (files kept in memory), branches, CI runs and their jobs, and answers the
 * `gh api` routes the kit reads with the same shapes GitHub returns:
 *
 *   repos/<o>/<r>/commits/<ref>                          { sha, parents }
 *   repos/<o>/<r>/commits?sha=<branch>&per_page=N        [ { sha, parents } ]   (newest first by date, N <= 100)
 *   repos/<o>/<r>/actions/runs?head_sha=<sha>&per_page=  { total_count, workflow_runs }
 *   repos/<o>/<r>/actions/runs/<id>                      run
 *   repos/<o>/<r>/actions/runs/<id>/attempts/<n>/jobs?   { total_count, jobs }
 *   repos/<o>/<r>/compare/<base>...<head>                { status, ahead_by, behind_by }   (404 for an unknown sha)
 *   repos/<o>/<r>/git/trees/<sha>?recursive=1            { sha, truncated, tree: [ { path, mode, type, sha } ] }
 *   repos/<o>/<r>/contents/<path>?ref=<sha>              { content (base64), encoding }
 *
 * Errors are the KitErrors createGitHub throws: github-not-found,
 * github-unreachable (world.offline = true). Commit shas are derived from
 * content, so two worlds built the same way agree (used by the crash child).
 * Every file here is invented test content.
 */
import crypto from "node:crypto";

import { KitError, gitBlobSha1 } from "../../lib/util.mjs";

const FIXED = Date.parse("2026-12-11T00:00:00Z");

/** In-memory plugin files: host manifests, skills, optional hooks and extras, under `root` ("." for the repo root). */
export function pluginFiles({ name, version, skills = ["one"], root = ".", hooks = null, extra = {}, codexManifest = ".codex-plugin/plugin.json" }) {
  const at = (relative) => (root === "." ? relative : `${root}/${relative}`);
  const files = {};
  const manifest = `${JSON.stringify({ name, version, description: `${name} test plugin` }, null, 2)}\n`;
  files[at(".claude-plugin/plugin.json")] = manifest;
  files[at(codexManifest)] = manifest;
  for (const skill of skills) files[at(`skills/${skill}/SKILL.md`)] = `---\nname: ${skill}\ndescription: Test skill ${skill} at ${version}.\n---\n\nInvented body.\n`;
  if (hooks) files[at("hooks/hooks.json")] = `${JSON.stringify(hooks, null, 2)}\n`;
  for (const [relative, content] of Object.entries(extra)) files[at(relative)] = content;
  return files;
}

const DEFAULT_JOBS = Object.freeze(["Required", "Release (macos-latest)", "Release (ubuntu-latest)"]);

/**
 * createFakeWorld({ repo, branch, workflowPath, requiredJobs })
 *   .commit({ files, parent, parents, message, branch, move = true }) -> sha
 *   .passCI(sha, options) / .failCI(sha, jobName, conclusion) -> run
 *   .addRun(sha, { path, event, repository, head_repository, status, attempt, jobs: [{ name, conclusion, run_attempt, status }] })
 *   .moveBranch(branch, sha); .github() -> GitHub; .calls (routes asked)
 *   .offline = true makes every call throw github-unreachable
 */
export function createFakeWorld({ repo = "Owner/example", branch = "main", workflowPath = ".github/workflows/ci.yml", requiredJobs = DEFAULT_JOBS } = {}) {
  const commits = new Map();
  const order = [];
  const branches = new Map();
  const runs = [];
  let nextRunId = 48_000_000_000;
  let nextRunNumber = 1;
  let tick = 0;

  const world = {
    repo, branch, workflowPath, requiredJobs, commits, branches, runs, calls: [], offline: false, failRoutes: [],

    commit({ files, parent, parents, message = "change", branch: onBranch = branch, move = true }) {
      const parentList = parents ?? (parent === null ? [] : [parent ?? branches.get(onBranch)].filter(Boolean));
      const normalized = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => [key, Buffer.isBuffer(value) ? value : Buffer.from(String(value))]));
      const body = JSON.stringify({ parents: parentList, message, files: Object.fromEntries(Object.entries(normalized).map(([key, value]) => [key, value.toString("base64")])) });
      const sha = crypto.createHash("sha1").update(body).digest("hex");
      if (!commits.has(sha)) {
        commits.set(sha, { sha, parents: parentList, message, files: normalized, at: FIXED + (tick += 60_000) });
        order.push(sha);
      }
      if (move) branches.set(onBranch, sha);
      return sha;
    },

    moveBranch(name, sha) { branches.set(name, sha); },

    addRun(sha, {
      path = `${workflowPath}@refs/heads/${branch}`, event = "push", repository = repo, head_repository = repository,
      status = "completed", attempt = 1, jobs = requiredJobs.map((name) => ({ name, conclusion: "success" })), run_number,
    } = {}) {
      const id = nextRunId++;
      const run = {
        id, head_sha: sha, path, event, status, run_attempt: attempt, run_number: run_number ?? nextRunNumber++,
        created_at: new Date(FIXED + (tick += 60_000)).toISOString(), html_url: `https://github.com/${repo}/actions/runs/${id}`,
        repository: { full_name: repository }, head_repository: { full_name: head_repository },
        jobs: jobs.map((job, index) => ({
          name: job.name, status: job.status ?? "completed", conclusion: job.conclusion ?? null, run_attempt: job.run_attempt ?? attempt,
          started_at: new Date(FIXED + index * 60_000).toISOString(), completed_at: new Date(FIXED + index * 60_000 + 90_000).toISOString(),
          labels: [job.os ?? (String(job.name).includes("macos") ? "macos-latest" : "ubuntu-latest")],
        })),
      };
      runs.push(run);
      return run;
    },

    passCI(sha, options = {}) { return world.addRun(sha, options); },

    failCI(sha, jobName = requiredJobs[0], conclusion = "failure", options = {}) {
      return world.addRun(sha, { ...options, jobs: requiredJobs.map((name) => ({ name, conclusion: name === jobName ? conclusion : "success" })) });
    },

    isAncestor(ancestor, descendant) {
      const seen = new Set();
      const stack = [descendant];
      while (stack.length) {
        const current = stack.pop();
        if (current === ancestor) return true;
        if (seen.has(current)) continue;
        seen.add(current);
        for (const parent of commits.get(current)?.parents ?? []) stack.push(parent);
      }
      return false;
    },

    /** The repo files of a commit: { path: Buffer }. */
    filesOf(sha) {
      const commit = commits.get(sha);
      if (!commit) throw new Error(`fake world has no commit ${sha}`);
      return commit.files;
    },

    github() {
      const answer = (route) => {
        world.calls.push(route);
        if (world.offline) throw new KitError("github-unreachable", "GitHub did not answer (fake offline).");
        for (const pattern of world.failRoutes) if (pattern.test(route)) throw new KitError("github-unreachable", `GitHub did not answer for ${route} (fake).`);
        const url = new URL(`https://fake.invalid/${route.replace(/^\/+/, "")}`);
        const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
        const query = url.searchParams;
        const notFound = () => { throw new KitError("github-not-found", `GitHub has nothing at ${route}: HTTP 404 (fake)`); };
        if (parts[0] !== "repos" || `${parts[1]}/${parts[2]}` !== repo) return notFound();
        const rest = parts.slice(3);
        const resolve = (ref) => (commits.has(ref) ? ref : branches.get(ref) ?? null);
        if (rest[0] === "commits" && rest.length === 1) {
          const start = resolve(query.get("sha") ?? branch);
          if (!start) return notFound();
          // GitHub lists newest first by date (merged branches' commits mixed in) and never more than 100 a page.
          const limit = Math.min(100, Number(query.get("per_page") ?? 30));
          const list = [];
          const seen = new Set();
          const queue = [start];
          while (queue.length && list.length < limit) {
            queue.sort((a, b) => commits.get(b).at - commits.get(a).at);
            const sha = queue.shift();
            if (seen.has(sha)) continue;
            seen.add(sha);
            const commit = commits.get(sha);
            list.push({ sha, parents: commit.parents.map((parent) => ({ sha: parent })), commit: { message: commit.message } });
            queue.push(...commit.parents);
          }
          return list;
        }
        if (rest[0] === "commits" && rest.length >= 2) {
          const sha = resolve(rest.slice(1).join("/"));
          if (!sha) return notFound();
          return { sha, parents: commits.get(sha).parents.map((parent) => ({ sha: parent })) };
        }
        if (rest[0] === "actions" && rest[1] === "runs" && rest.length === 2) {
          const sha = query.get("head_sha");
          const list = runs.filter((run) => run.head_sha === sha).map(({ jobs, ...run }) => run);
          return { total_count: list.length, workflow_runs: list };
        }
        if (rest[0] === "actions" && rest[1] === "runs" && rest.length === 3) {
          const run = runs.find((candidate) => String(candidate.id) === rest[2]);
          if (!run) return notFound();
          const { jobs, ...plain } = run;
          return plain;
        }
        if (rest[0] === "actions" && rest[1] === "runs" && rest[3] === "attempts" && rest[5] === "jobs") {
          const run = runs.find((candidate) => String(candidate.id) === rest[2]);
          if (!run) return notFound();
          return { total_count: run.jobs.length, jobs: run.jobs };
        }
        if (rest[0] === "compare") {
          const [baseRef, headRef] = rest.slice(1).join("/").split("...");
          const base = resolve(baseRef);
          const head = resolve(headRef);
          if (!base || !head) return notFound();
          if (base === head) return { status: "identical", ahead_by: 0, behind_by: 0 };
          if (world.isAncestor(base, head)) return { status: "ahead", ahead_by: 1, behind_by: 0 };
          if (world.isAncestor(head, base)) return { status: "behind", ahead_by: 0, behind_by: 1 };
          return { status: "diverged", ahead_by: 1, behind_by: 1 };
        }
        if (rest[0] === "git" && rest[1] === "trees") {
          const sha = resolve(rest[2]);
          if (!sha) return notFound();
          const tree = Object.entries(commits.get(sha).files).map(([p, bytes]) => ({ path: p, mode: "100644", type: "blob", sha: gitBlobSha1(bytes) }));
          return { sha, truncated: false, tree };
        }
        if (rest[0] === "contents") {
          const sha = resolve(query.get("ref") ?? branch);
          const file = sha ? commits.get(sha).files[rest.slice(1).join("/")] : undefined;
          if (!file) return notFound();
          return { encoding: "base64", content: file.toString("base64") };
        }
        return notFound();
      };
      return {
        async get(route) { return structuredClone(answer(route)); },
        async getBinary(route) { return Buffer.from(JSON.stringify(answer(route))); },
      };
    },
  };
  return world;
}
