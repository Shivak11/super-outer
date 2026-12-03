import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// OUTER 2.1 (2 August 2026) made five moments mandatory for anything a change
// creates or saves: delete, cancel halfway, sign out, switch accounts, offline.
// Version 3 shortened the block to one line and version 4 spread that line over
// the playbooks, and the rule that a delete reaches every copy was lost. These
// checks pin the main lines of the rule in the always-read list and in the files
// an agent reads when work touches saved data. They do not show that an agent
// acts on the rule; only a behaviour run can show that.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(path.join(root, relative), "utf8").replace(/\s+/g, " ");

test("the always-read list in the main skill file names the lifecycle", () => {
  const text = read("skills/super-outer/SKILL.md");
  assert.match(text, /- \*\*Lifecycle\.\*\* For anything a change creates or saves, settle delete, cancel, sign-out, account switch and offline/);
  assert.match(text, /working-method\.md#settle-the-life-of-what-a-change-creates/);
  assert.match(text, /ship delete with the write/);
});

test("the working method names the five moments and the two rules", () => {
  const text = read("skills/super-outer/references/working-method.md");
  assert.match(text, /## Settle the life of what a change creates/);
  assert.match(text, /\(#settle-the-life-of-what-a-change-creates\)/);
  assert.match(text, /whether or not the request mentioned them/);
  for (const moment of [/The person deletes it/, /cancel halfway/, /They sign out/, /They switch accounts/, /offline when they create it or undo it/]) {
    assert.match(text, moment);
  }
  assert.match(text, /It reaches everything the write touched/);
  assert.match(text, /going back a screen is not a delete/);
  assert.match(text, /Name which account owns the data and who may see it afterwards/);
  assert.match(text, /never build the list of what could go wrong from visible states alone/);
  assert.match(text, /delete, refresh, and the item is still gone/);
  assert.match(text, /in-memory store, caches, saved storage, drafts, and writes queued while offline/);
  assert.match(text, /Ship the delete path with the write path/);
  assert.match(text, /Every saved store names the account it belongs to/);
  assert.match(text, /Apply the two rules without asking/);
  assert.match(text, /what the product does while offline, are the owner's choices/);
});

test("the app-side playbooks clear every copy on delete and scope saved state by account", () => {
  const lifecycle = read("skills/super-outer/modules/frontend-client/subplaybooks/networking-and-lifecycle.md");
  assert.match(lifecycle, /Treat a delete as complete only when every client copy that can rebuild the record is cleared/);
  assert.match(lifecycle, /queued offline writes/);
  assert.match(lifecycle, /deletion of saved items/);
  assert.match(lifecycle, /clear each account's copies or scope them to that account, and never drop unsent writes silently/);
  assert.match(lifecycle, /account switch, sign-out,/);
  assert.match(lifecycle, /delete followed by refresh, relaunch, and a second device/);
  const state = read("skills/super-outer/modules/frontend-client/subplaybooks/state-and-rendering.md");
  assert.match(state, /Give every saved store an account scope/);
  const entry = read("skills/super-outer/modules/frontend-client.md");
  assert.match(entry, /deleted items rebuilt from a local copy/);
  assert.match(entry, /caching, offline, deletion, cancellation/);
});

test("the data module ships the delete path with the write path", () => {
  const text = read("skills/super-outer/modules/data-migrations.md");
  assert.match(text, /Ship the delete path with the write path/);
  assert.match(text, /list every place a write lands, including indexes, files, caches, and client copies/);
  assert.match(text, /prove a delete reaches each/);
  assert.match(text, /complete deletion/);
  assert.match(text, /deleted records that reappear/);
});

test("the edge-case list ranks a deleted item that comes back", () => {
  const text = read("skills/edge-cases/references/families.md");
  assert.match(text, /Something the person deleted that comes back, rebuilt from a copy the app kept/);
  assert.match(text, /One account's saved data still on the device when the next person signs in/);
  assert.match(text, /a delete that clears every saved copy/);
  assert.match(text, /scoped by account at sign-out/);
});
