# Doctor test fixtures

Invented content only. Plugin `demo`, its skills and every other plugin name here are made up.

- `kit.config.json`: a schema-valid kit config for `demo` (alpha and beta required, gamma optional). Tests change copies of it.
- `moves.json`: a small move list in the shape of `harness-kit/moves.json`.
- `world.mjs`: builds a throwaway home with Claude Code and Codex host files (DESIGN.md §3.4.1 formats) and fake probes.
- `*-plugin-list*.fixture.json`, `claude-start.fixture.jsonl`: host output recorded by builder B1 on 11 Dec 2026 on the mini, in a throwaway home (`HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` all under a scratch folder), with an invented plugin `demo` 1.2.3 (skill `hello`) installed from a local directory marketplace `demo-market`. Paths are replaced by `<HOME>` (the throwaway home) and `<MARKET>` (the marketplace folder).
  - `claude plugin list --json` (Claude Code 2.1.345): an array; the directory-marketplace plugin carries `installPath` (a cache copy) and `readFromFolder` (where it runs from); builtin plugins are listed with version `unknown`.
  - `codex plugin list --json` (Codex 0.169.0): `{ installed: [...], available: [] }`; no install path is printed, so the loaded folder is `<CODEX_HOME>/plugins/cache/<marketplaceName>/<name>/<version>`. The `-disabled` file is the same after setting `enabled = false` in config.toml.
  - `claude -p ... --output-format stream-json --verbose --strict-mcp-config --max-turns 1 --tools "" --no-session-persistence` with an invalid `ANTHROPIC_API_KEY`: the init event (trimmed to the keys doctor reads) lists the plugin with `path` = the marketplace folder and the skill as `demo:hello`; the run ended with `api_error_status: 401` and `total_cost_usd: 0`.
