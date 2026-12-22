# Grading the checks on past misses

Each check keeps its place only where it catches real problems. The answer
keys are the owner's real misses: the commit before each fix (or, for writing
and design, the artifact he judged), a one-sentence key, the check class that
should have caught it, and what a finding must mention to count. The controls are clean merged changes, where a good review
raises nothing important. Both stay on the owner's machine, by default in
`~/.local/share/super-outer/answer-keys/` (`keys.json`, `controls.json`). They
quote private repositories: never copy a key, a control or a replay into a
repository, a brief that leaves the machine, or a ledger line.

## Replay a check on a key

1. Make a throwaway clone of the key's repository at its `before_commit`.
   Never check out in the owner's own working copies.
2. Run the check as it would have run on the change that introduced the miss:
   the breaker, the cabinet, `/code-review`, a journey walk. Give it the
   change, never the key.
3. Save what it found as a replay record in `<keys folder>/replays/`, one
   JSON file per replay or one per line in a `.jsonl` file:

```json
{
  "schema": "super-outer/answer-key-replay@1",
  "case": "<key or control id>",
  "check": "breaker",
  "runner": "codex",
  "model": "<model id>",
  "at": "<ISO time>",
  "findings": [
    { "title": "<one line>", "detail": "<optional>", "severity": "important", "stage": "final", "real": true }
  ]
}
```

Name the check in lower case with hyphens: `breaker`, `cabinet`,
`code-review`, `journey-walk`, `host-proof`. Spaces become hyphens and a
leading slash is dropped, so "journey walk" and "/code-review" grade the same.
Each finding needs a title and a severity (`important`, `nit` or
`pre-existing`); a record without them is reported and left out of the grade.
`stage` is how far the finding got: `raw` (found, then dropped or refuted),
`verified` (passed verification, missing from the report) or `final` (in the
report). `real: false` marks a finding the verifier refuted. A finding may
carry `matches`, the ids of the keys it names, judged by a fresh agent that
reads the key's `must_mention` beside the finding; without it, the finding
counts when it carries most of the words of one must-mention phrase.

Replay controls the same way.

## Keys for writing and design

A plugin's reviewer of a draft or a set of screens is graded the same way. Its
keys come from the owner's recorded verdicts in the taste stores (`kit taste
report --plugin <id> --json`), which name the work that was shown:

- A key is a rejection or correction whose showing recorded an artifact path.
  It carries `artifact` (the file or folder the owner judged, copied into
  `<keys folder>/artifacts/<case id>/` so it survives the project moving on),
  `key` (one sentence of what was wrong, from the owner's words) and
  `must_mention` (the short phrases a finding must carry to count). It has no
  repository or `before_commit`.
- A control is an approval of the same kind, with its `artifact`.
- A verdict whose showing recorded no artifact cannot be replayed. Leave it
  out and count it, because that count shows how much recording is missing.

Name the checks after the plugin's reviewer: `writer-review` for super-writer's
reviewer, `design-sweep` for super-design's sweep reviewer, `learner-review`
for shva's reviewers. To replay one, give a fresh agent the reviewer's own
procedure from the installed plugin, the artifact and the job as it stood then
(product, audience, purpose, surface), never the verdict, the key or any other
file in the keys folder. It writes one replay record. Then a second fresh agent
reads each finding beside the key's `must_mention` and sets `matches`, because
the owner's words rarely share the reviewer's vocabulary ("too many cards" and
"the page holds four competing calls to action" name one fault).

## Grade

```text
super-outer review grade [--keys <dir>] [--replays <dir or file>] [--check <name>]
```

For each check it reports recall at three stages (raw, after verification,
final report), recall by the tier of the change that introduced each key, and
where each missed key was lost: never found, refuted at verification, or
dropped or reported as a Nit. On the controls it reports each important
finding in the final report as over-flagging, and more than five Nits as over
the cap. Keys no check has replayed are listed as waiting. It reads only and
writes nothing.

After about four weeks of replays and ledger lines, move checks between tiers
(plan §5): a check that finds nothing real for a class of change leaves that
tier, and one that would have caught a key at a lower tier moves down. Every
new miss the owner finds adds one key, kept with the others.
