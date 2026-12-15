# Harness kit

One shared kit for the four plugins (Super-outer, shva, super-writer, super-design): a doctor that tells the truth, install from GitHub only after CI passed, self-update, a review ledger, delta reviews, broken-environment reports, a routing trigger test, a copy check and lean CI. The folder is byte-identical in every plugin; each plugin's own values live in `kit.config.json` beside it.

Status: being built (kit 1.0.8). The design, the module contracts and the planted-fault tests are in [DESIGN.md](DESIGN.md).

## Commands

All through one CLI, `node harness-kit/bin/kit.mjs <command>` (DESIGN.md §12): `doctor`, `install`, `self-update`, `ledger`, `delta`, `report-env`, `trigger-test`, `check-copy`, `manifest`, `ci-plan`, `host-versions` (the host pins, and `--tool <name>` for an extra tool such as a browser library), `taste` (record, harvest, report, status, import, cycle: the owner's verdicts per plugin and situation, DESIGN.md §17). `--json` gives machine output; `--home <dir>` points every host at a throwaway home.

Exit codes for every command: 0 ok, 1 failed, 2 usage, 3 installed and waiting for the owner's Codex `/hooks` review, 4 no host found.

## Files

- `VERSION`: the kit's version. `manifest.json`: the sha256 of every kit file, written upstream and checked in every copy.
- `lib/`: one module per part, pure functions with injectable probes. `schemas/`: the JSON contracts. `moves.json`: the skill move manifest.
- `tests/`: the kit's own tests. Run them with `node --test harness-kit/tests/*.test.mjs`; they use temporary homes and fakes only, never the real home or the network.

Local state lives outside every repo, under `~/.local/share/<plugin>/` and `~/.local/share/harness-kit/`. A plugin's taste store is local too unless the machine config names a folder for it; its optional encrypted backup is off unless that person sets up their own bucket and key.
