# Connecting to Langfuse and labelling real failures

## Contents

- Connecting to the product's Langfuse project
- When the owner pastes a key into the chat
- Pulling the sample
- Mapping the trace fields
- Labelling with the owner
- When labelling pauses
- No traces yet: the simulated user

## Connecting to the product's Langfuse project

Langfuse keys belong to one project, and judges score traces only inside the
project they run in, so the evals go in the project that holds the product's
traces.

1. Read the code for a Langfuse address and key settings (`LANGFUSE_HOST`,
   `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, an OpenTelemetry exporter pointed
   at Langfuse). If the product already traces to a project, use that project.
   If not, the owner creates a new project for this product in Langfuse, and you
   offer to add tracing to the app as an ordinary code change shown first.
   Until traces arrive, work from simulated runs.
2. Tell the owner where the keys are: in Langfuse, open the project, then
   Settings, then API Keys, then create a key and copy it. Langfuse shows the
   secret key only once. The owner says "copied".
3. Run `node scripts/connect-langfuse.mjs`, adding `--host <address>` when the
   code names one, and `--profile <name>` to choose the profile name. The script
   reads the clipboard itself, never prints a key, and exits with a plain
   message:
   - **No keys found**: ask the owner to copy them again.
   - **Only one key**: the script keeps that key in memory only, never on disk,
     and waits up to three minutes while the owner copies the other key from
     the same project. Before you start it, tell the owner that if they copied
     only one key, they should copy the other one within three minutes. Give
     the command a time limit of at least four minutes. If the time runs out,
     the key is dropped; ask the owner to copy both keys and run it again.
   - **An address that is not Langfuse's cloud**: show the owner the address it
     printed. Only after they confirm it in the chat, run again with
     `--confirm-host <address>`. Never confirm an address on their behalf.
   - **A profile of that name already holds another project**: ask the owner
     whether to choose another name or replace it (`--replace`).
4. Record the profile name, project name and project id in the plan file. Every
   later script gets `--profile` and `--expect-project` from there.

## When the owner pastes a key into the chat

Save nothing from the chat. Tell the owner the key is now in the conversation
record, and that they should create a new key in Langfuse and delete the old
one, then copy the new keys and say "copied".

## Pulling the sample

Run:

```text
node scripts/sample-traces.mjs --profile <name> --expect-project <id> \
  --out .engineering/super-outer/evals/sample-1.json --cap 100 --days 14
```

It prints the project it is reading, pulls at most five times the cap, newest
first, spreads the kept sample across features and days, and masks emails,
phone numbers and tokens. Every user, session, conversation, customer and
account id is replaced by a pseudonym, which stays the same for every batch
pulled into the same folder, so one person's traces still group together and
two people never share one. Pass
`--feature-from metadata.<key>` when the feature is recorded in metadata, and
`--fields` to send only the fields this step needs. Add the sample files and the
`.eval-design-salt` file beside them to the repository's ignore list; they hold
masked user text and the salt the pseudonyms are made from, and never belong in
a commit.

## Mapping the trace fields

Before labelling, open three traces from the sample and show the owner which
field holds the user's words, the product's reply, the feature, the user, the
conversation and any outcome signal (came back, retried, asked for a person).
Traces in OpenTelemetry shape or with custom metadata are mapped the same way.
When the scoreboard number is not in the traces, record where it lives instead;
the dashboard shows that gap.

## Labelling with the owner

1. Show one trace at a time: what the user asked, what the product did, and what
   happened next.
2. The owner marks it pass or fail and writes what went wrong in their own words.
   One trace can carry several reasons.
3. After each batch of about 20, group the reasons into failure types and show
   the counts. The owner can rename, split or merge types; when a type changes,
   re-mark the earlier traces it touches.
4. Pull another batch with a new `--out` file. Pass the last sample file with
   `--continue` and every earlier sample file with `--exclude`, for example
   `--out sample-3.json --continue sample-2.json --exclude sample-1.json`.
   `--continue` starts reading where that sample stopped, and `--exclude` skips
   every trace already sampled, so a new batch never repeats a trace. Stop when
   a new batch adds no new failure type. Each sample file records why reading
   stopped in `stopped_because`. A batch marked `budget-exhausted` ran out of
   requests before it was full, so it may be short or empty while more traces
   remain; it does not count as a batch that adds no new failure type. Pull the
   next batch with `--continue` from it. Only `no-more-traces` means the time
   window has nothing left to read.
5. Write each label as one line in the labels file:
   `{"id": "...", "failure_type": "...", "label": "fail", "user": "...", "conversation": "...", "note": "..."}`,
   where `label` is "fail" when that failure type is present and "pass" when it
   is not. Copy `user` from the trace's `userId` and `conversation` from its
   `sessionId` in the sample, so the split keeps each user and each
   conversation on one side.

Evals grade the system. A label records what the product did, never a judgement
of the person using it.

## When labelling pauses

Record in the plan file the batch, the last trace labelled, the failure types so
far and their counts. The next run continues from there.

## No traces yet: the simulated user

For a feature with no traces, write down first, for each journey: the simulated
user's goal, what they know, how they talk, and when they stop. Run the journey
in a disposable copy of the product (a scratch database or a test account) that
is reset between runs, with a second model playing the user. Label the resulting
conversations the same way. Mark every case made this way as made up.

Version one checks transcripts and spoken replies as text. Accents, background
noise, interruptions, when the system decides the speaker has stopped, and
response delay need audio input; list those tests as still needed. Version one
also has no runner that starts an agent in a clean environment and checks the
final state of the database or files; tell the owner when a feature needs one.
