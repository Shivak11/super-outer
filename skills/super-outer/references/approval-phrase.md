# Asking for the approval phrase

Only an extremely critical action needs the phrase: going live, publishing,
deleting or exposing data, moving money, changing access or secrets. A plain
"put it live" from the owner is such an action. It must never end at a phrase
that cannot work, so ask for it this way.

## 1. Record the exact scope

Run, with the words of the action you are about to take:

```sh
super-outer task approve --action deploy --destination production --environment production
```

When the safety hook stopped the action, its message names this command with
the words filled in, and with `--id` of the open task when there is one; the
hook lets the command itself run, since it only records the scope. It writes a task record with `mode` `CRITICAL` and the
action's scope: `allowed_actions` (what the command does, such as `deploy` or
`publish-package`), `allowed_destinations` (where it goes, such as
`production`), `environment`, and `allowed_paths` (`.` unless you name paths).
It prints the phrase, with a token of eight capital letters and digits, and
what to say. Add `--id <task>` to widen an open task instead of starting one.

Run it in the repository the action runs in. When the session started in
another folder, put one plain `cd` at the front of both commands, for example
`cd /path/to/repo && super-outer task approve ...` and later
`cd /path/to/repo/worker && npx wrangler deploy`. The hook judges a command in
the folder that `cd` names; a command that changes folder twice, or in a way it
cannot follow, is refused.

Without the command, write those fields into
`.engineering/super-outer/current-task.json` yourself and choose a token of 6
to 16 capital letters or digits.

## 2. Show the confirmation, then the phrase on its own line

Show the owner one short plain confirmation: what changes, the repository and
branch, where it goes, who could be affected, how it is checked and how it is
undone. End that reply with the phrase alone on its own line, exactly as
printed, for example:

APPROVE SUPER-OUTER K7Q2M9XA

Capitals only, and nothing else on that line: no backticks, quotes, bold or
list marker. A phrase written any other way binds nothing, and the hook says so
at once; ask again written this way.

## 3. The owner types it back

The owner types the phrase as the whole of the next message. The action can
then run once, within 15 minutes, in the same session and on the same branch.
Any other message first, a changed scope or a second action needs a new phrase.
A general yes never replaces it.
