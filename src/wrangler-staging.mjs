// Recover the scope of one direct Wrangler call so the normal critical-action
// gate can ask the owner. Never declare the deployment safe or grant approval.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

// Wrangler reads these before and after CLI parsing. Clear them in the child
// process itself. The explicit empty dotenv input prevents a file reintroducing them.
const environment = "CLOUDFLARE_ENV= WRANGLER_CI_GENERATE_PREVIEW_ALIAS=false " +
  "CLOUDFLARE_API_BASE_URL=https://api.cloudflare.com/client/v4 ";
const directDeploy = /^WRANGLER_CI_OVERRIDE_NAME=([a-z0-9][a-z0-9-]*-staging) \.\/node_modules\/\.bin\/wrangler deploy --config ([a-zA-Z0-9_.-]+\.jsonc?) --name \1 --env-file \/dev\/null$/u;
const sole = (items, value) => Array.isArray(items) && items.length === 1 && items[0] === value;

const localFields = new Set(["$schema", "name", "account_id", "main", "compatibility_date", "compatibility_flags",
  "workers_dev", "preview_urls", "routes", "keep_vars", "vars", "limits", "observability", "assets",
  "services", "durable_objects", "migrations"]);
const onlyKeys = (object, allowed) => object && typeof object === "object" && !Array.isArray(object) &&
  Object.keys(object).every(key => allowed.has(key));
const hasKeysOnly = (object, keys) => onlyKeys(object, new Set(keys));
const identifier = text => typeof text === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(text);

function isolatedBindings(config) {
  if (!onlyKeys(config, localFields)) return false;
  if (config.assets && !hasKeysOnly(config.assets, ["directory", "binding", "run_worker_first"])) return false;
  if (config.observability && !hasKeysOnly(config.observability, ["enabled"])) return false;
  if (config.limits && !hasKeysOnly(config.limits, ["cpu_ms"])) return false;
  if (config.services !== undefined && !(Array.isArray(config.services) && config.services.every(service =>
    hasKeysOnly(service, ["binding", "service", "entrypoint"]) && identifier(service.binding) &&
    typeof service.service === "string" && /^[a-z0-9][a-z0-9-]*-staging$/u.test(service.service) &&
    (service.entrypoint === undefined || identifier(service.entrypoint))))) return false;
  const objects = config.durable_objects;
  if (objects !== undefined && !(hasKeysOnly(objects, ["bindings"]) && Array.isArray(objects.bindings) &&
      objects.bindings.every(binding => hasKeysOnly(binding, ["name", "class_name"]) &&
        identifier(binding.name) && identifier(binding.class_name)))) return false;
  const classes = new Set(objects?.bindings.map(binding => binding.class_name));
  return config.migrations === undefined || (Array.isArray(config.migrations) && config.migrations.every(migration =>
    hasKeysOnly(migration, ["tag", "new_sqlite_classes"]) && typeof migration.tag === "string" &&
    Array.isArray(migration.new_sqlite_classes) && migration.new_sqlite_classes.every(name => classes.has(name))));
}

// Only the reviewed checkout may supply the entrypoint or files for upload.
function localInput(dir, relative, directory) {
  if (typeof relative !== "string" || path.isAbsolute(relative)) return false;
  const filename = path.resolve(dir, relative);
  const scoped = path.relative(dir, filename);
  if (!scoped || scoped.split(path.sep).some(part => part.startsWith(".") || part === "node_modules") ||
      fs.realpathSync(filename) !== filename) return false;
  if (!directory) return fs.lstatSync(filename).isFile();
  if (!fs.lstatSync(filename).isDirectory()) return false;
  const pending = [filename];
  let visited = 0;
  while (pending.length) {
    for (const entry of fs.readdirSync(pending.pop(), { withFileTypes: true })) {
      if (++visited > 20000 || (!entry.isDirectory() && !entry.isFile())) return false;
      if (entry.isDirectory()) pending.push(path.join(entry.parentPath, entry.name));
    }
  }
  return true;
}

function committedJson(repo, filename, limit) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.size > limit) throw new Error("Expected a bounded regular file");
  const bytes = fs.readFileSync(filename);
  const committed = spawnSync("git", ["-C", repo, "show", "HEAD:" + path.relative(repo, filename)],
    { timeout: 1500, maxBuffer: limit });
  if (committed.status !== 0 || !bytes.equals(committed.stdout)) throw new Error("Expected committed input");
  return JSON.parse(bytes);
}

export function stagingWorkerRequest(command, directory, root, task) {
  if (task?.mode !== "CRITICAL" || task.environment !== "staging" ||
      !sole(task.allowed_actions, "deploy-staging")) return null;
  if (!command.startsWith(environment)) return null;
  const invocation = command.slice(environment.length);
  const match = directDeploy.exec(invocation);
  if (!match || match[0] !== invocation || !path.isAbsolute(directory)) return null;
  const [, name, file] = match;
  try {
    const repo = fs.realpathSync(root);
    const filename = path.resolve(fs.realpathSync(directory), file);
    const relative = path.relative(repo, filename);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !sole(task.allowed_paths, relative) ||
        fs.realpathSync(filename) !== filename) return null;
    const dir = path.dirname(filename);
    if (fs.realpathSync(path.join(dir, "node_modules/.bin/wrangler")) !==
        path.join(dir, "node_modules/wrangler/bin/wrangler.js")) return null;
    const lock = committedJson(repo, path.join(dir, "package-lock.json"), 2 * 1024 * 1024);
    const cli = JSON.parse(fs.readFileSync(path.join(dir, "node_modules/wrangler/package.json"), "utf8"));
    if (cli.name !== "wrangler" || cli.version !== "4.156.0" ||
        lock.packages?.["node_modules/wrangler"]?.version !== cli.version) return null;
    const config = committedJson(repo, filename, 128 * 1024);
    if (!localInput(dir, config.main, false) || (config.assets && !localInput(dir, config.assets.directory, true)) ||
        config.name !== name || typeof config.account_id !== "string" || !/^[0-9a-f]{32}$/u.test(config.account_id) ||
        config.workers_dev !== true || !Array.isArray(config.routes) || config.routes.length ||
        !isolatedBindings(config)) return null;
    const destination = "cloudflare:" + config.account_id + ":" + name;
    if (!sole(task.allowed_destinations, destination)) return null;
    return { mutating: true, unknown: false, action: "deploy-staging", paths: [relative],
      destinations: [destination], environment: "staging", criticalReason: "a named Cloudflare staging Worker deployment" };
  } catch {
    return null;
  }
}
