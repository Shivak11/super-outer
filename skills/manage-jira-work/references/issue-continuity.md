# Existing issues, reopening and delivery tracking

Owner policy, 3 December 2026: code-delivery tickets close only after the required production merges. Staging is intermediate. Developers merge their reviewed PRs to staging; a lead, named in the owner's private workspace note (see [local routing](local-routing.md)), handles production. This supersedes the earlier staging-as-Done definition. A production merge is not proof of a successful production deployment; report those separately.

Apply this procedure before creating a ticket and whenever the owner asks to log a recurrence, supplementary work, or check delivery. A status question is read-only. For automatic date population or historical backfill, follow [delivery dates](delivery-dates.md). Date reconciliation alone never reopens a ticket. Instructions here run when the skill is invoked; they do not install a watcher, schedule, webhook, or coding-agent trigger.

## 1. Find the original work

- Extract explicit Jira keys, old keys, PR URLs, product, repository, symptom and the outcome the user expects. Follow Jira redirects after moves and use the current key.
- Search open AND closed issues. Start with explicit keys and PR references, then distinctive terms and product/repository variants. Include every project [local routing](local-routing.md) lists, and the capture project, when relevant; repository names alone do not decide project ownership. Search other visible projects when evidence points there.
- Inspect candidate descriptions, acceptance criteria, parents, issue links, remote links, recent comments and status history. When available, inspect the PR's actual purpose and changed behavior through authenticated GitHub access. A mention of a key is a candidate link, not proof of scope.
- Page relevant search results and label any remaining coverage gap. Do not treat a failed, truncated or permission-limited search as no match. Archived projects cannot be silently unarchived or mutated; report the historical match and route a continuation only with the owner's disposition.
- Match the agreed outcome and defect, not merely wording. A matching feature name, assignee, repository or nearby date alone is insufficient.

## 2. Choose one outcome

| Evidence | Action when the owner asked to record or act on the work |
|---|---|
| One clear same-issue match, still open | Reuse it; append only new facts and links. Do not create another ticket. |
| One clear same-issue match, resolved/Done | Reopen the same issue through its valid workflow; explain the recurrence and link the follow-up PR. |
| Same original outcome is incomplete, but marked Done | Reopen it; keep the original commitment and completion history. |
| New requirement outside the original agreed outcome | Create a separate ticket and use a verified relationship link to the original when relevant. |
| Several plausible matches or unclear original scope | Show at most three candidate links and ask one concise question before creating or reopening. |
| No match after a successful relevant search | Create through the caller's normal capture or specified-work flow. |
| Only production promotion, an incidental mention, or unrelated maintenance | Do not reopen on that evidence alone. |

Do not ask the owner to remember a key before searching. A clear authorised recurrence requires no second confirmation. If a status-only request exposes a problem, report it and the recommended action without making a mutation. Do not manufacture linked work, claim misconduct or infer intent from PR volume.

## 3. Make the update safely

1. Read current status and available transitions immediately before mutation. Use a transition whose target is an appropriate active, non-Done status. Never invent a Reopened status or hard-code a transition ID. Projects differ: one may have In Local Development and In Testing where another has only In Progress. Recheck them at execution time.
2. Preserve assignee, reporter, original due date, description, hierarchy, attachments and unrelated labels. Do not automatically reassign or reset dates. Reopening must leave the issue unresolved. Use the project's supported workflow behavior; if resolution stays set, discover the permitted correction or report partial failure rather than claiming a complete reopening.
3. Add `delivery-tracked` to coding work touched by this procedure. Add `delivery-reopened` only after a verified reopening; keep it as historical evidence. Use `delivery-awaiting-production` only when staging delivery is verified and production merge is still outstanding. Add `delivery-needs-review` for an unresolved delivery-evidence problem. Merge labels without replacing unrelated values; remove only this procedure's obsolete active-state labels after verification.
4. Retain an audit comment for each real reopening: timestamp, prior/current status, same-scope reason, source request/PR link, and evidence. Use a stable source event identifier or compare prior comments to avoid duplicates. Do not count retries as new reopenings. If no stable event ID exists, preserve the source and inspect the existing history rather than inventing an ID.
5. Maintain one comment headed `Delivery tracking — current` as the readable index. Edit only the comment this procedure owns, identified by its stored comment ID or an unambiguous author/marker match. Do not overwrite a person's lookalike comment. Re-read before updating, merge newer information, and retain dated history in separate audit comments and Jira's changelog. Use a version/conditional-update guard when the actual tool supports it. A re-read alone is not an atomic concurrency guarantee: if it is unavailable and concurrent edits are evident, prefer an append-only update or stop the conflicting index edit; do not claim lost-update prevention. Verify the resulting comment and report any conflict.
6. Add verified native issue links for separate related issues, and native remote links for PR URLs where supported. Discover the link types and deduplicate URLs. Comments are a fallback when a link operation is unavailable; state that limitation.
7. Verify current status, unresolved/resolved state, labels, comment and links after mutation. If only part succeeded, report each part and retry only the missing part after re-reading. Never recreate an issue because the create response was uncertain: search for the attempted write first.

## 4. Close only on production-merge evidence

For coding work, record the complete set of required repositories and changes. Determine each production target from repository-owned configuration and the lead's workflow; never assume `main`, the default branch or a branch named `production` is the production target.

Close only when every required change is verified as merged into its actual production target, with applicable review/lead controls satisfied and no unresolved same-scope blocker. Verify the original agreed outcome, not just the currently visible PR list. A partial staging PR or one production merge in a multi-repository task cannot close the whole item. Record PR URL, repository, target, merged commit, merger and merge timestamp. If access, target mapping or required scope is unknown, keep it open and state the missing evidence.

Use the project's actual Done/closed transition; do not create a new workflow state or change permissions through this skill. In projects where Done is the terminal status, Done now represents production merge. Keep staging work in a suitable nonterminal status and use the tracking label/comment to show Awaiting production. Do not bulk reinterpret historical tickets without a separate authorised audit.

Preserve the original due date, first staging delivery, each reopened interval, previous completion events and latest production merge. A revised forecast is separate from the original commitment. Count a ticket once as an outcome; show rework cycles separately. A reopened issue is not currently complete. Recheck current issue state and required scope before any close, so an old merge event cannot close a newer rework cycle.

For non-code work, use its explicit acceptance criteria; do not impose a fictitious production merge. Epic completion follows its required children and its own agreed outcome.

## 5. Show one record the owner can read

Use this compact table in `Delivery tracking — current` and the response. Use unknown or not applicable when evidence is absent, never infer dates or reviewers.

| Field | Value |
|---|---|
| Original issue | Current key + URL; old key if moved |
| Current state | Jira status plus plain delivery state |
| Original outcome | One sentence and acceptance reference |
| Related work | Same-issue PRs; separate linked issues and why |
| Reopened | Current cycle/reason; prior cycles from verified history |
| Staging | Required changes, deployment links and timestamps |
| Production | Required targets, merged/pending PRs and timestamps |
| Dates | Original due date; revised forecast if recorded; completion history |
| Next action | Named existing owner/reviewer/lead if known; missing evidence |

For “show delivery follow-up”, search tracked coding issues across the relevant projects, including Done issues marked for review. Show one row per original issue, grouped as Needs more work, Awaiting production, Needs review, and Closed in production. Retrieve related PRs and history as needed; do not count labels as proof. Show the inspection time and coverage gaps. No unattended refresh or Slack posting is implied.

When the owner's private workspace note names a saved delivery follow-up filter, it provides a broader review queue: open work, work updated in the last 30 days, and review flags across the workspace's projects. Use it as an entry point, not proof that its historical Done items meet today's production rule. Other accounts may not have access to a private filter; use the JQL through their authorised Jira access rather than changing sharing.

Live Jira search for open attention, with the projects from [local routing](local-routing.md): `project in (<projects>) AND (labels = delivery-needs-review OR (labels in (delivery-tracked, delivery-reopened, delivery-awaiting-production) AND statusCategory != Done)) ORDER BY updated DESC`.

This view covers only tickets actually processed/tagged. Empty results do not establish that older work is clean. Historical coverage must be audited before claiming a complete delivery dashboard.

## Decision checks before release of this skill

Walk through open duplicate, closed recurrence, ambiguous match, new enhancement, moved key, archived project, inaccessible search, uncertain create, partial reopening, partial multi-repository production merge, staging-only merge, non-code work, stale event and read-only question. No scenario should create a duplicate from failed lookup, close from staging alone, erase history, change protected authority or launch an agent.
