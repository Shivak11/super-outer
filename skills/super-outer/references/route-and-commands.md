# The route and the command layer

How a request reaches Super-outer, which text is the request, and how to use
the local command layer. [SKILL.md](../SKILL.md) points here from "Begin with
evidence" and "Select peer specialists".

## Contents
- Host text
- Requests that are not software
- The command layer

## Host text

The hook routes only the words a person typed. Host text in a prompt
(reminders, task notices, CI events, command output, messages from other
sessions) is not the user's request, so a turn of only such text arrives with
no route and usually continues the routed request. Never pass host text to
`super-outer route`; if such a turn hands you new work, describe it in your
own words and route that. A short mid-task message arrives as part of its
task, with no new question allowance or approach stage.

## Requests that are not software

Super-outer owns building, testing or running software; super-design what
people look at, super-writer prose for readers, and shva thinking, teaching and
learning. A request whose object is a piece of writing, a visual that is not a
product screen, teaching, a decision or Mac housekeeping, and that names no
repository, code, deploy, API, database or product screen to build, gets no
route (signal `not-software`). The hook says one line naming the skill that
owns it (signal `owner:<plugin:skill>`, or `owner:<plugin>` when the plugin's
own skill list decides), if that plugin is installed: open that skill and leave
the work to it. Mac housekeeping names no owner. A protected action inside
such a request still routes.
The reading fails closed: anything else the request asks, such as "and fix
it", "then roll back the deploy", a backfill, going live, or behaviour that
runs by itself ("goes out every Monday", "updates after every quiz"), keeps
the route. When software work comes with such a part (signal
`also-not-software:<kind>`), Super-outer covers the software part only. A
request for a moved-in skill names it (signal `skill:<name>`); the four that
are not a build follow their own steps rather than the main procedure, unless
the same request also asks for a release, a data migration, a live change or
new behaviour (signal `skill-and-more:<reason>`): then the main procedure leads
and the moved-in skill covers its part.

## The command layer

Use the local command layer when available, but keep its structured output
internal:

- pass JSON on stdin or with `--input <file>`; keep task text out of arguments.
  For example:
  ```sh
  super-outer route --stdin <<'JSON'
  {"description":"Review our Android gallery","typed":"review our android gallery"}
  JSON
  ```
  Put the owner's own request in `typed`, word for word, and nothing else: no
  summary, file path, product name or host text. Only `typed` is sent to Jev.
  The `description` may be your own description of the task and is never sent.
  Leave `typed` out when the owner typed no request, as for a turn of host
  text; the route then comes from the word lists alone and carries the signal
  `jev:not-asked`. When Jev is on and `typed` is given, this command adds Jev's
  reading to the route as `jev:*` signals, as the hook does
  ([Jev in the route](jev-routing.md)).
- create, refresh, and validate the repository profile before relying on it;
- create and validate the durable task record for material work;
- enable repository enforcement before FULL or CRITICAL delivery;
- build and verify packages, installations, and rollback through their named
  commands.
