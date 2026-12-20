import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from "./helpers/temp-dir.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skillDir = join(root, 'skills/clean-up-mac');
const script = join(skillDir, 'scripts/mac_clean_up.py');
const python = existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';

const NOW = 1_800_000_000;
const DAY = 86_400;
const ago = (days) => NOW - days * DAY;

const gitEnv = (when) => ({
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_AUTHOR_DATE: `@${when} +0000`, GIT_COMMITTER_DATE: `@${when} +0000`, GIT_CONFIG_NOSYSTEM: '1', HOME: '/nonexistent',
});
const git = (cwd, args, when = NOW) => execFileSync('git', ['-c', 'init.defaultBranch=main', ...args], { cwd, env: { ...process.env, ...gitEnv(when) }, stdio: 'pipe' }).toString().trim();
const touch = (path, days, body = 'x') => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); utimesSync(path, ago(days), ago(days)); };
const age = (path, days) => utimesSync(path, ago(days), ago(days));

function commitRepo(dir, days, files) {
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-q']);
  for (const [name, body] of Object.entries(files)) touch(join(dir, name), days, body);
  git(dir, ['add', '-A'], ago(days));
  git(dir, ['commit', '-qm', 'start'], ago(days));
  age(join(dir, '.git/index'), days);
}

function buildHome() {
  const home = realpathSync(tempDir('mac-clean-up-'));
  const dev = join(home, 'dev');

  // quiet project: idle 45 days, has node_modules
  commitRepo(join(dev, 'quiet-app'), 45, { 'package.json': '{}', 'index.js': 'x' });
  touch(join(dev, 'quiet-app/node_modules/pkg/index.js'), 45, 'x'.repeat(2048));

  // sleeping project: idle 120 days, local-only branch, untracked .env
  const sleepy = join(dev, 'sleepy');
  commitRepo(sleepy, 120, { 'README.md': 'sleepy', 'package.json': '{}' });
  git(sleepy, ['checkout', '-qb', 'feature-x'], ago(120));
  touch(join(sleepy, 'feature.txt'), 120, 'feature');
  git(sleepy, ['add', '-A'], ago(120));
  git(sleepy, ['commit', '-qm', 'feature'], ago(120));
  git(sleepy, ['checkout', '-q', 'main'], ago(120));
  touch(join(sleepy, '.env'), 120, 'SECRET=1');
  age(join(sleepy, '.git/index'), 120);

  // active project with worktrees and branches
  const active = join(dev, 'active');
  commitRepo(active, 0, { 'app.js': 'x', '.gitignore': '.env\n', 'docs/explainer-tracked.html': '<html></html>' });
  age(join(active, 'docs/explainer-tracked.html'), 60);
  git(active, ['branch', 'merged-one'], NOW);
  // an unmerged branch whose commits are already on the remote
  const remote = join(home, 'remotes/active.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git(active, ['checkout', '-qb', 'pushed-only'], ago(50));
  git(active, ['commit', '-q', '--allow-empty', '-m', 'pushed work'], ago(50));
  git(active, ['remote', 'add', 'origin', remote]);
  git(active, ['push', '-q', 'origin', 'pushed-only']);
  git(active, ['checkout', '-q', 'main']);
  for (const [name, days] of [['wt-clean', 10], ['wt-dirty', 10], ['wt-busy', 10]]) {
    git(active, ['branch', name], ago(days));
    git(active, ['worktree', 'add', '-q', join(dev, name), name], ago(days));
    git(join(dev, name), ['commit', '-q', '--allow-empty', '-m', `${name} work`], ago(days));
    age(join(active, '.git/worktrees', name, 'index'), days);
  }
  touch(join(dev, 'wt-dirty/app.js'), 10, 'changed');
  writeFileSync(join(dev, 'wt-clean/.env'), 'TOKEN=abc');
  age(join(active, '.git/worktrees/wt-dirty/index'), 10);

  // a sleeping project with an active project inside it
  commitRepo(join(dev, 'outer-old'), 120, { 'notes.md': 'old' });
  commitRepo(join(dev, 'outer-old/inner-active'), 1, { 'main.py': 'x' });
  // a quiet project that a tool server starts from
  commitRepo(join(dev, 'served app'), 45, { 'package.json': '{}', 'server.js': 'x' });
  touch(join(dev, 'served app/node_modules/dep/index.js'), 45, 'x');
  touch(join(home, '.codex/config.toml'), 1, `[projects."${join(dev, 'sleepy')}"]\ntrust_level = "trusted"\n\n[mcp_servers.served]\ncommand = "node"\nargs = ["${join(dev, 'served app/server.js')}"]\n`);
  // Claude Code lists every opened project; only its tool-server sections count
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [join(dev, 'quiet-app')]: { allowedTools: [] } }, mcpServers: {} }));
  // a Codex visualization holding a document, and one without
  touch(join(home, '.codex/visualizations/2026/08/01/thread-a/report/index.html'), 70, '<html></html>');
  touch(join(home, '.codex/visualizations/2026/08/01/thread-a/report/plan.docx'), 70, 'doc');
  touch(join(home, '.codex/visualizations/2026/08/02/thread-b/mock/index.html'), 70, '<html></html>');

  // The scanner includes the thread directory's own modification time.
  // Give it the same fixture clock as the files it holds.
  age(join(home, '.codex/visualizations/2026/08/01/thread-a'), 70);
  age(join(home, '.codex/visualizations/2026/08/02/thread-b'), 70);

  // Codex marketplace roots live under .tmp but are not temporary
  touch(join(home, '.codex/.tmp/marketplaces/shva/.agents/plugins/marketplace.json'), 30, '{}');

  // explainers, screenshots, protected folder
  touch(join(home, '.agent/diagrams/old.html'), 40, '<html>old</html>');
  touch(join(home, '.agent/diagrams/new.html'), 2, '<html>new</html>');
  touch(join(home, 'Documents/Keep/old-explainer.html'), 200, '<html>keep</html>');
  touch(join(home, 'Desktop/Screenshot 2026-01-01 at 10.00.00.png'), 20, 'png');
  touch(join(home, 'Desktop/Screenshot fresh.png'), 2, 'png');

  // cloud folder exists in the fake home
  mkdirSync(join(home, 'Library/Mobile Documents/com~apple~CloudDocs'), { recursive: true });

  // fake process table, working folders and last-opened dates
  const fake = join(home, '.fixture');
  mkdirSync(fake);
  writeFileSync(join(fake, 'ps.json'), JSON.stringify([
    { pid: 999991, ppid: 1, seconds: 30 * 3600, rss: 500e6, command: '/usr/local/bin/node /x/next-server (v16)' },
    { pid: 999992, ppid: 1, seconds: 5 * 3600, rss: 80e6, command: '/usr/local/bin/node /h/.claude/plugins/cache/x/mcp-server.js' },
    { pid: 999993, ppid: 4242, seconds: 30 * 3600, rss: 300e6, command: 'node /y/node_modules/.bin/vite dev' },
    { pid: 999994, ppid: 4242, seconds: 3600, rss: 50e6, command: 'node /z/mcp-server.js' },
    { pid: 999995, ppid: 4242, seconds: 5, rss: 20e6, command: `/usr/bin/python3 /x/mac_clean_up.py archive ${join(dev, 'sleepy')}` },
  ]));
  writeFileSync(join(fake, 'cwds.json'), JSON.stringify([join(dev, 'wt-busy')]));
  writeFileSync(join(fake, 'lastused.json'), JSON.stringify({ [join(home, '.agent/diagrams/old.html')]: ago(40) }));
  return { home, dev, fake };
}

function cli(fx, args) {
  const env = {
    ...process.env, ...gitEnv(NOW), HOME: fx.home, MAC_CLEAN_UP_NOW: String(NOW), MAC_CLEAN_UP_TOOLS: '',
    MAC_CLEAN_UP_PS_JSON: join(fx.fake, 'ps.json'), MAC_CLEAN_UP_CWDS_JSON: join(fx.fake, 'cwds.json'),
    MAC_CLEAN_UP_LASTUSED_JSON: join(fx.fake, 'lastused.json'),
  };
  const out = execFileSync(python, [script, '--home', fx.home, '--json', ...args], { env, stdio: 'pipe' }).toString();
  return JSON.parse(out);
}
const scanItems = (fx) => JSON.parse(readFileSync(join(fx.home, '.mac-clean-up/scan.json'), 'utf8')).items;
const find = (items, pred) => items.filter(pred);

test('scan finds each kind of clutter and leaves protected, tracked and busy things out', () => {
  const fx = buildHome();
  try {
    cli(fx, ['scan', '--depth', 'deep']);
    const items = scanItems(fx);
    const at = (p) => items.filter((i) => i.path.startsWith(p));
    assert.equal(find(at(join(fx.dev, 'quiet-app/node_modules')), (i) => i.action === 'delete_path' && i.tier === 'auto').length, 1);
    assert.equal(find(items, (i) => i.action === 'archive_project' && i.path === join(fx.dev, 'sleepy') && i.tier === 'ask').length, 1);
    assert.equal(find(items, (i) => i.action === 'remove_worktree' && i.path === join(fx.dev, 'wt-clean') && i.tier === 'auto').length, 1);
    assert.equal(find(items, (i) => i.action === 'stash_and_remove_worktree' && i.path === join(fx.dev, 'wt-dirty') && i.tier === 'ask').length, 1);
    assert.equal(find(items, (i) => i.path === join(fx.dev, 'wt-busy') && i.tier === 'info').length, 1, 'busy worktree is listed only');
    assert.equal(find(items, (i) => i.action === 'delete_branch' && i.meta.branch === 'merged-one' && i.tier === 'auto').length, 1);
    assert.equal(find(items, (i) => i.action === 'delete_branch' && i.meta.branch === 'feature-x' && i.tier === 'ask').length, 1);
    assert.equal(find(items, (i) => i.action === 'delete_branch' && i.meta.branch === 'pushed-only' && i.tier === 'auto').length, 1, 'branch already on the remote');
    assert.equal(find(items, (i) => i.path.endsWith('.agent/diagrams/old.html')).length, 1);
    assert.equal(find(items, (i) => i.path.endsWith('.agent/diagrams/new.html')).length, 0);
    assert.equal(find(items, (i) => i.path.includes('Documents/Keep')).length, 0, 'keep folder is protected');
    assert.equal(find(items, (i) => i.path.endsWith('explainer-tracked.html')).length, 0, 'git-tracked pages are never listed');
    assert.equal(find(items, (i) => i.path.includes('Screenshot 2026-01-01')).length, 1);
    assert.equal(find(items, (i) => i.path.includes('Screenshot fresh')).length, 0);
    assert.equal(find(items, (i) => i.path === join(fx.dev, 'outer-old') && i.tier === 'info').length, 1, 'nested project is not offered for archiving');
    assert.equal(find(items, (i) => i.path === join(fx.dev, 'served app/node_modules') && i.tier === 'info').length, 1, 'packages a tool server uses stay, even with a space in the path');
    assert.equal(find(items, (i) => i.path.endsWith('thread-a') && i.tier === 'ask').length, 1, 'visualization with a document needs a yes');
    assert.equal(find(items, (i) => i.path.endsWith('thread-b') && i.tier === 'auto').length, 1);
    assert.equal(find(items, (i) => i.path.includes('.codex/.tmp/marketplaces')).length, 0, 'Codex marketplace roots are never listed');
    const mem = find(items, (i) => i.category === 'memory');
    assert.deepEqual(mem.map((i) => [i.meta.pid, i.tier]).sort(), [[999991, 'auto'], [999992, 'auto'], [999993, 'ask']]);
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('a folder macOS will not let it read is skipped and reported, and the scan continues', () => {
  const fx = buildHome();
  const locked = join(fx.home, 'Desktop');
  try {
    execFileSync('chmod', ['000', locked]);
    cli(fx, ['scan', '--depth', 'deep']);
    const scan = JSON.parse(readFileSync(join(fx.home, '.mac-clean-up/scan.json'), 'utf8'));
    assert.ok(scan.unreadable.some((u) => u.includes('Desktop')), 'the locked folder is reported');
    assert.ok(scan.items.some((i) => i.path.endsWith('.agent/diagrams/old.html')), 'the rest of the scan still ran');
  } finally { execFileSync('chmod', ['755', locked]); rmSync(fx.home, { recursive: true, force: true }); }
});

test('options give a size and a time for every depth', () => {
  const fx = buildHome();
  try {
    const res = cli(fx, ['scan', '--depth', 'deep']);
    const labels = res.options.depths.map((d) => d.label);
    assert.deepEqual(labels, ['Free up memory', 'Quick tidy', 'Standard clean', 'Deep clean']);
    for (const d of res.options.depths) {
      assert.match(d.time, /^about \d/);
      assert.match(d.frees_disk, /\d/);
    }
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('a standard plan removes only the automatic items and logs a restore step for each', () => {
  const fx = buildHome();
  try {
    cli(fx, ['scan', '--depth', 'deep']);
    const plan = cli(fx, ['plan', '--depth', 'standard']);
    const groups = Object.fromEntries(plan.needs_your_yes.map((g) => [g.category, g]));
    assert.ok(groups.worktrees.count >= 1 && groups.worktrees.largest.length <= 5 && groups.worktrees.all_ids.length === groups.worktrees.count);
    const result = cli(fx, ['apply', plan.plan]);
    assert.deepEqual(result.failed, []);
    assert.ok(!existsSync(join(fx.dev, 'quiet-app/node_modules')));
    assert.ok(existsSync(join(fx.dev, 'quiet-app/index.js')), 'code stays');
    assert.ok(!existsSync(join(fx.dev, 'wt-clean')));
    const kept = readdirSync(join(fx.home, '.mac-clean-up/worktree-files'));
    assert.equal(kept.length, 1, 'ignored files of the removed worktree are saved');
    assert.match(execFileSync('tar', ['-tzf', join(fx.home, '.mac-clean-up/worktree-files', kept[0])]).toString(), /\.env/);
    assert.ok(existsSync(join(fx.dev, 'wt-dirty/app.js')), 'unsaved work waits for a yes');
    assert.ok(existsSync(join(fx.dev, 'wt-busy')), 'busy worktree stays');
    assert.ok(existsSync(join(fx.dev, 'sleepy/.env')), 'sleeping project waits for a yes');
    assert.ok(!existsSync(join(fx.home, '.agent/diagrams/old.html')));
    assert.ok(existsSync(join(fx.home, '.agent/diagrams/new.html')));
    assert.ok(existsSync(join(fx.home, 'Documents/Keep/old-explainer.html')));
    assert.ok(readdirSync(join(fx.home, '.Trash')).some((f) => f.startsWith('Screenshot 2026-01-01')), 'screenshots go to the Bin');
    assert.equal(git(join(fx.dev, 'active'), ['branch', '--list', 'merged-one']), '');
    assert.notEqual(git(join(fx.dev, 'sleepy'), ['branch', '--list', 'feature-x']), '', 'local-only branch waits for a yes');
    const ledger = readFileSync(join(fx.home, '.mac-clean-up/ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(ledger.length >= 5);
    assert.ok(ledger.every((e) => e.restore || e.error));
    const branchEntry = ledger.find((e) => e.action === 'delete_branch');
    assert.match(branchEntry.restore, /branch merged-one [0-9a-f]{40}/);
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('the guard refuses paths outside the home folder and protected paths, even in a tampered plan', () => {
  const fx = buildHome();
  const outside = realpathSync(tempDir('mac-clean-up-outside-'));
  try {
    writeFileSync(join(outside, 'precious.txt'), 'keep me');
    const plan = join(fx.home, '.mac-clean-up/plans/tampered.json');
    mkdirSync(dirname(plan), { recursive: true });
    const it = (path) => ({ id: path.slice(-10), category: 'explainers', tier: 'auto', action: 'delete_path', path, size: 1, why: 'x', meta: {}, approved: true });
    writeFileSync(plan, JSON.stringify({ home: fx.home, items: [it(join(outside, 'precious.txt')), it(join(fx.home, 'Documents/Keep')), it(fx.home)] }));
    const result = cli(fx, ['apply', plan]);
    assert.equal(result.failed.length, 3);
    assert.ok(existsSync(join(outside, 'precious.txt')));
    assert.ok(existsSync(join(fx.home, 'Documents/Keep/old-explainer.html')));
  } finally { rmSync(fx.home, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test('projects on another drive, reached through a home shortcut, are cleaned only inside the extra root', () => {
  const fx = buildHome();
  const drive = realpathSync(tempDir('mac-clean-up-drive-'));
  try {
    const projects = join(drive, 'Projects');
    commitRepo(join(projects, 'far-quiet'), 45, { 'package.json': '{}', 'index.js': 'x' });
    touch(join(projects, 'far-quiet/node_modules/pkg/index.js'), 45, 'x'.repeat(2048));
    commitRepo(join(projects, 'far-busy'), 45, { 'package.json': '{}', 'index.js': 'x' });
    touch(join(projects, 'far-busy/node_modules/pkg/index.js'), 45, 'x'.repeat(2048));
    writeFileSync(join(drive, 'other.txt'), 'keep me');
    execFileSync('ln', ['-s', projects, join(fx.home, 'Drive Projects')]);
    mkdirSync(join(fx.home, '.mac-clean-up'), { recursive: true });
    writeFileSync(join(fx.home, '.mac-clean-up/config.json'), JSON.stringify({ project_roots: ['Drive Projects'], extra_roots: [projects] }));
    // the session sees the real drive path, the scan walks the shortcut
    writeFileSync(join(fx.fake, 'cwds.json'), JSON.stringify([join(projects, 'far-busy/node_modules/pkg')]));
    cli(fx, ['scan', '--depth', 'deep']);
    const result = cli(fx, ['apply', cli(fx, ['plan', '--depth', 'standard']).plan]);
    assert.deepEqual(result.failed, []);
    assert.ok(!existsSync(join(projects, 'far-quiet/node_modules')), 'rebuildable folder on the drive goes');
    assert.ok(existsSync(join(projects, 'far-quiet/index.js')), 'code stays');
    assert.ok(existsSync(join(projects, 'far-busy/node_modules')), 'a folder a process runs in, seen at its real path, counts as busy');
    const plan = join(fx.home, '.mac-clean-up/plans/tampered-drive.json');
    const it = (path) => ({ id: path.slice(-10), category: 'explainers', tier: 'auto', action: 'delete_path', path, size: 1, why: 'x', meta: {}, approved: true });
    writeFileSync(plan, JSON.stringify({ home: fx.home, items: [it(projects), it(join(drive, 'other.txt'))] }));
    assert.equal(cli(fx, ['apply', plan]).failed.length, 2, 'the extra root itself and the rest of the drive are refused');
    assert.ok(existsSync(join(drive, 'other.txt')));
  } finally { rmSync(fx.home, { recursive: true, force: true }); rmSync(drive, { recursive: true, force: true }); }
});

test('archive then revive brings a sleeping project back with every branch and its .env', () => {
  const fx = buildHome();
  try {
    const res = cli(fx, ['archive', join(fx.dev, 'sleepy')]);
    assert.ok(!existsSync(join(fx.dev, 'sleepy')));
    assert.ok(existsSync(join(res.archive, 'history.bundle')));
    assert.match(readFileSync(join(fx.home, '.mac-clean-up/archive-index.md'), 'utf8'), /sleepy/);
    const back = cli(fx, ['revive', 'sleepy']);
    assert.equal(back.restored_to, join(fx.dev, 'sleepy'));
    assert.equal(readFileSync(join(fx.dev, 'sleepy/.env'), 'utf8'), 'SECRET=1');
    assert.notEqual(git(join(fx.dev, 'sleepy'), ['branch', '--list', 'feature-x']), '');
    assert.equal(back.install, 'npm install');
    assert.deepEqual(cli(fx, ['index']), []);
    assert.throws(() => cli(fx, ['archive', join(fx.dev, 'outer-old')]), 'archive refuses a project with another inside it');
    assert.ok(existsSync(join(fx.dev, 'outer-old/inner-active/main.py')));
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('the monthly checklist runs only ticked lines, and unsaved work is stashed first', () => {
  const fx = buildHome();
  try {
    cli(fx, ['scan', '--depth', 'deep']);
    const plan = cli(fx, ['plan', '--depth', 'deep']);
    const { checklist } = cli(fx, ['checklist', plan.plan]);
    let text = readFileSync(checklist, 'utf8');
    assert.match(text, /- \[ \] .*wt-dirty/);
    text = text.replace(/- \[ \] (.*wt-dirty.*)/, '- [x] $1');
    writeFileSync(checklist, text);
    const result = cli(fx, ['apply', '--checklist']);
    assert.equal(result.done, 1);
    assert.ok(!existsSync(join(fx.dev, 'wt-dirty')));
    assert.match(git(join(fx.dev, 'active'), ['stash', 'list']), /mac-clean-up/);
    assert.ok(existsSync(join(fx.dev, 'sleepy')), 'unticked lines stay');
    assert.equal(cli(fx, ['apply', '--checklist']).reason, 'already applied');
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('a checklist older than ten days is not applied', () => {
  const fx = buildHome();
  try {
    cli(fx, ['scan', '--depth', 'deep']);
    const plan = cli(fx, ['plan', '--depth', 'deep']);
    const { checklist } = cli(fx, ['checklist', plan.plan]);
    writeFileSync(checklist, readFileSync(checklist, 'utf8').replace(/- \[ \] (.*wt-dirty.*)/, '- [x] $1'));
    const late = execFileSync(python, [script, '--home', fx.home, '--json', 'apply', '--checklist'], {
      env: { ...process.env, HOME: fx.home, MAC_CLEAN_UP_NOW: String(NOW + 11 * DAY), MAC_CLEAN_UP_TOOLS: '', MAC_CLEAN_UP_PS_JSON: join(fx.fake, 'ps.json'), MAC_CLEAN_UP_CWDS_JSON: join(fx.fake, 'cwds.json') },
    }).toString();
    assert.match(JSON.parse(late).reason, /more than 10 days old/);
    assert.ok(existsSync(join(fx.dev, 'wt-dirty')));
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('the schedule installs three jobs, runs the clean-up daily at 13:45 and replaces the old jobs', () => {
  const fx = buildHome();
  try {
    const agents = join(fx.home, 'Library/LaunchAgents');
    touch(join(agents, 'com.shva.mac-clean-up.memory.plist'), 1, '<plist/>');
    touch(join(agents, 'com.shva.mac-clean-up.monthly.plist'), 1, '<plist/>');
    const res = cli(fx, ['schedule', 'install']);
    assert.equal(res.installed.length, 3);
    assert.ok(!existsSync(join(agents, 'com.shva.mac-clean-up.memory.plist')), 'old memory job removed');
    assert.ok(!existsSync(join(agents, 'com.shva.mac-clean-up.monthly.plist')), 'old monthly job removed');
    assert.equal(res.script, join(fx.home, '.mac-clean-up/bin/mac_clean_up.py'));
    assert.equal(res.report_only, true, 'a first install is report-only');
    const daily = readFileSync(join(agents, 'com.shva.mac-clean-up.daily.plist'), 'utf8');
    assert.match(daily, /<key>Hour<\/key><integer>13<\/integer><key>Minute<\/key><integer>45<\/integer>/);
    assert.ok(daily.includes('/.mac-clean-up/bin/mac_clean_up.py'));
    assert.ok(!daily.includes('plugins/cache'), 'never points at the plugin install folder');
    assert.match(daily, /<key>PATH<\/key><string>[^<]*\/opt\/homebrew\/bin/, 'jobs can find Homebrew and other tools');
    const weekly = readFileSync(join(agents, 'com.shva.mac-clean-up.weekly.plist'), 'utf8');
    assert.match(weekly, /<key>Weekday<\/key><integer>6<\/integer><key>Hour<\/key><integer>13<\/integer><key>Minute<\/key><integer>55<\/integer>/);
    const run1 = cli(fx, ['run-scheduled', 'daily']);
    assert.equal(run1.result.report_only, true);
    assert.ok(existsSync(join(fx.dev, 'quiet-app/node_modules')), 'report-only run deletes nothing');
    assert.equal(cli(fx, ['schedule', 'go-live']).report_only, false);
    assert.equal(cli(fx, ['schedule', 'install']).report_only, false, 'reinstalling keeps the user choice');
    assert.equal(cli(fx, ['schedule', 'report-only']).report_only, true);
    assert.equal(cli(fx, ['run-scheduled', 'memory']).job, 'memory', 'an old job name still runs until reinstall');
    assert.equal(cli(fx, ['schedule', 'remove']).removed.length, 3);
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('go-live for some categories deletes only those and reports the rest', () => {
  const fx = buildHome();
  try {
    cli(fx, ['schedule', 'install']);
    const live = cli(fx, ['schedule', 'go-live', '--categories', 'rebuildable']);
    assert.deepEqual(live.live_categories, ['rebuildable']);
    assert.equal(live.report_only, true);
    const res = cli(fx, ['run-scheduled', 'daily']).result;
    assert.ok(!existsSync(join(fx.dev, 'quiet-app/node_modules')), 'the live category ran');
    assert.ok(existsSync(join(fx.home, 'Desktop/Screenshot 2026-01-01 at 10.00.00.png')), 'other categories only report');
    assert.ok(res.details.some((d) => d.would), 'report-only items are listed as would');
    assert.throws(() => cli(fx, ['schedule', 'go-live', '--categories', 'nonsense']));
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('a plan cannot be applied twice, and a reused process number is not stopped', () => {
  const fx = buildHome();
  try {
    const plan = cli(fx, ['plan', '--depth', 'memory', '--rescan']).plan;
    const ps = JSON.parse(readFileSync(join(fx.fake, 'ps.json'), 'utf8'));
    ps.find((r) => r.pid === 999992).command = '/usr/local/bin/node /somewhere/else/jest-worker.js';
    writeFileSync(join(fx.fake, 'ps.json'), JSON.stringify(ps));
    const first = cli(fx, ['apply', plan]);
    assert.equal(Object.keys(first)[0], 'done', 'summary keys come first');
    assert.ok(first.failed.some((f) => f.path === 'pid 999992' && /changed since the scan/.test(f.error)));
    const second = cli(fx, ['apply', plan]);
    assert.match(second.refused, /already applied/);
    assert.equal(second.done, 0);
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('explainer pages inside backup, preservation and log folders are left alone', () => {
  const fx = buildHome();
  try {
    touch(join(fx.dev, 'notes-x/logs/reconcile-preservation-1/wiki-expertise-explainer.html'), 60, '<html></html>');
    touch(join(fx.dev, 'notes-x/wiki-repair-backup/old-explainer.html'), 60, '<html></html>');
    touch(join(fx.dev, 'notes-x/docs/old-explainer.html'), 60, '<html></html>');
    cli(fx, ['scan', '--depth', 'standard']);
    const ex = find(scanItems(fx), (i) => i.category === 'explainers').map((i) => i.path);
    assert.ok(ex.includes(join(fx.dev, 'notes-x/docs/old-explainer.html')), ex.join('\n'));
    assert.ok(!ex.some((p) => /preservation|backup/.test(p)), ex.join('\n'));
    const plan = cli(fx, ['plan', '--depth', 'standard']).plan;
    const id = find(JSON.parse(readFileSync(plan, 'utf8')).items, (i) => i.category === 'explainers')[0].id;
    cli(fx, ['approve', plan, '--reject', id]);
    assert.equal(JSON.parse(readFileSync(plan, 'utf8')).items.find((i) => i.id === id).approved, false, 'reject takes an automatic item out');
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('a branch GitHub keeps under a pull request is safe, and a local-only branch is bundled before it goes', () => {
  const fx = buildHome();
  try {
    const sleepy = join(fx.dev, 'sleepy');
    const sha = git(sleepy, ['rev-parse', 'feature-x']);
    cli(fx, ['scan', '--depth', 'standard']);
    const before = find(scanItems(fx), (i) => i.category === 'branches' && i.path.endsWith('#feature-x'))[0];
    assert.equal(before.tier, 'ask');
    assert.equal(before.meta.local_only, true);
    const plan = cli(fx, ['plan', '--depth', 'standard']).plan;
    cli(fx, ['approve', plan, '--ids', before.id]);
    const res = cli(fx, ['apply', plan]);
    const done = res.details.find((d) => d.id === before.id);
    assert.ok(done && existsSync(done.bundle), 'bundle saved');
    assert.match(done.restore, /fetch/);
    assert.equal(execFileSync('git', ['-C', sleepy, 'branch', '--list', 'feature-x']).toString().trim(), '');
    git(sleepy, ['branch', 'feature-x', sha]);
    const prs = join(fx.fake, 'prs.json');
    writeFileSync(prs, JSON.stringify({ [sleepy]: [{ number: 7, headRefOid: sha, state: 'MERGED' }] }));
    execFileSync(python, [script, '--home', fx.home, '--json', 'scan', '--depth', 'standard'], {
      env: { ...process.env, ...gitEnv(NOW), HOME: fx.home, MAC_CLEAN_UP_NOW: String(NOW + 1), MAC_CLEAN_UP_TOOLS: '',
        MAC_CLEAN_UP_PS_JSON: join(fx.fake, 'ps.json'), MAC_CLEAN_UP_CWDS_JSON: join(fx.fake, 'cwds.json'),
        MAC_CLEAN_UP_LASTUSED_JSON: join(fx.fake, 'lastused.json'), MAC_CLEAN_UP_PR_JSON: prs }, stdio: 'pipe' });
    const after = find(scanItems(fx), (i) => i.category === 'branches' && i.path.endsWith('#feature-x'))[0];
    assert.equal(after.tier, 'auto');
    assert.match(after.why, /pull request #7/);
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('old Codex chats are archived through Codex, except chats an automation runs in', () => {
  const fx = buildHome();
  try {
    const ids = ['01a00000-0000-7000-8000-000000000001', '01a00000-0000-7000-8000-000000000002', '01a00000-0000-7000-8000-000000000003'];
    const day = join(fx.home, '.codex/sessions/2026/01/01');
    touch(join(day, `rollout-2026-01-01T00-00-00-${ids[0]}.jsonl`), 30, '{}');
    touch(join(day, `rollout-2026-01-01T00-00-01-${ids[1]}.jsonl`), 2, '{}');
    touch(join(day, `rollout-2026-01-01T00-00-02-${ids[2]}.jsonl`), 30, '{}');
    touch(join(fx.home, '.codex/automations/nightly/automation.toml'), 1, `target_thread_id = "${ids[2]}"\n`);
    touch(join(fx.home, '.codex/session_index.jsonl'), 1, JSON.stringify({ id: ids[0], thread_name: 'Old chat' }) + '\n');
    touch(join(fx.home, '.claude/projects/-Users-x--claude-double-shot-latte/old.jsonl'), 10, '{}');
    touch(join(fx.home, '.claude/projects/-Users-x--claude-double-shot-latte/new.jsonl'), 1, '{}');
    const env = { ...process.env, ...gitEnv(NOW), HOME: fx.home, MAC_CLEAN_UP_NOW: String(NOW), MAC_CLEAN_UP_TOOLS: 'codex',
      MAC_CLEAN_UP_PS_JSON: join(fx.fake, 'ps.json'), MAC_CLEAN_UP_CWDS_JSON: join(fx.fake, 'cwds.json'), MAC_CLEAN_UP_LASTUSED_JSON: join(fx.fake, 'lastused.json') };
    const run = (args) => JSON.parse(execFileSync(python, [script, '--home', fx.home, '--json', ...args], { env, stdio: 'pipe' }).toString());
    run(['scan', '--depth', 'quick']);
    const threads = find(scanItems(fx), (i) => i.category === 'threads');
    assert.equal(threads.length, 1);
    assert.deepEqual(threads[0].meta.command, ['codex', 'archive', ids[0]]);
    assert.match(threads[0].why, /Old chat/);
    assert.equal(find(scanItems(fx), (i) => i.category === 'agent-logs').length, 1);
    const plan = run(['plan', '--depth', 'quick']).plan;
    const res = run(['apply', plan]);
    assert.ok(res.details.some((d) => d.restore === `codex unarchive ${ids[0]}`));
    assert.ok(!existsSync(join(fx.home, '.claude/projects/-Users-x--claude-double-shot-latte/old.jsonl')));
    assert.ok(existsSync(join(fx.home, '.claude/projects/-Users-x--claude-double-shot-latte/new.jsonl')));
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('the memory report counts tool server copies per app and flags long-open sessions', () => {
  const fx = buildHome();
  try {
    const sess = '/Users/x/Library/Application Support/Claude/claude-code/2.1/abc/claude.app/Contents/MacOS/claude --output-format stream-json';
    writeFileSync(join(fx.fake, 'ps.json'), JSON.stringify([
      { pid: 5000, ppid: 1, seconds: 3 * DAY, rss: 600e6, command: '/Applications/Claude.app/Contents/MacOS/Claude' },
      { pid: 5001, ppid: 5000, seconds: 20 * 3600, rss: 400e6, command: sess },
      { pid: 5002, ppid: 5001, seconds: 20 * 3600, rss: 75e6, command: 'npm exec @bitwarden/mcp-server' },
      { pid: 5003, ppid: 5001, seconds: 20 * 3600, rss: 55e6, command: 'node /h/.npm-global/bin/mcp-remote https://voicenotes.example.dev/mcp --silent' },
      { pid: 5004, ppid: 5000, seconds: 19 * 3600, rss: 400e6, command: sess },
      { pid: 5005, ppid: 5004, seconds: 19 * 3600, rss: 75e6, command: 'npm exec @bitwarden/mcp-server' },
      { pid: 5006, ppid: 5000, seconds: 13 * 3600, rss: 400e6, command: sess },
    ]));
    const res = cli(fx, ['scan', '--depth', 'memory']);
    const bw = res.health.tool_servers.find((g) => g.server === '@bitwarden/mcp-server');
    assert.equal(bw.app, 'Claude Code sessions');
    assert.equal(bw.copies, 2);
    assert.ok(res.health.tool_servers.some((g) => g.server === 'mcp-remote voicenotes.example.dev'));
    assert.equal(res.health.claude_sessions_open_long, 3);
  } finally { rmSync(fx.home, { recursive: true, force: true }); }
});

test('every reference the skill names ships beside it, and the script it runs is the one tested here', () => {
  const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  assert.equal(skill.match(/^name: (.+)$/m)[1], skillDir.split('/').at(-1), 'the folder name is the command name');
  for (const ref of skill.matchAll(/references\/[\w./-]+\.md/g)) assert.ok(existsSync(join(skillDir, ref[0])), `${ref[0]} exists`);
  assert.ok(skill.includes('skills/clean-up-mac/scripts/mac_clean_up.py'), 'SKILL.md runs the bundled script from the plugin root');
});

test('the permission rule setup.md suggests allows the command SKILL.md runs', () => {
  const skill = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const setup = readFileSync(join(skillDir, 'references/setup.md'), 'utf8');
  const command = skill.match(/^\/usr\/bin\/python3 .*mac_clean_up\.py.*$/m)?.[0];
  assert.ok(command, 'SKILL.md names the command it runs');
  const rules = [...setup.matchAll(/"Bash\(([^"]+)\)"/g)].map((match) => match[1]);
  assert.ok(rules.length > 0, 'setup.md suggests a permission rule');
  // A Bash rule's * matches any run of characters, anywhere in the command.
  const asPattern = (rule) => new RegExp(`^${rule.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  const allowed = (line) => rules.some((rule) => asPattern(rule).test(line));
  const run = command.replace('<command>', 'apply --plan plan.json');
  for (const pluginRoot of ['${CLAUDE_PLUGIN_ROOT}', '/home/test/.claude/plugins/cache/super-outer/super-outer/7.0.0']) {
    const line = run.replace('${CLAUDE_PLUGIN_ROOT}', pluginRoot);
    assert.ok(allowed(line), `a suggested rule allows: ${line}`);
  }
  assert.ok(allowed(`/usr/bin/python3 ${join(skillDir, 'scripts/mac_clean_up.py')} --json scan`), 'the script beside SKILL.md is allowed when CLAUDE_PLUGIN_ROOT is not set');
  assert.ok(!allowed('/usr/bin/python3 /home/test/other/scripts/mac_clean_up.py --json scan'), 'a script of the same name elsewhere is not allowed');
});
