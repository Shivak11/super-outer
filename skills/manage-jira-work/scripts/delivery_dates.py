"""Plan Jira delivery-date edits from a trusted collector's verified event packet.

Reads JSON from stdin and writes a plan to stdout. Does not access any service.
See ../references/delivery-dates.md for source verification and the packet contract.

The Jira site, its projects, issue types and the four field IDs come from a
private profile, never from this file: --profile PATH, else the file named by
SUPER_OUTER_JIRA_DELIVERY_PROFILE, else
~/.local/share/super-outer/private/jira-delivery-profile.json. Without a valid
profile the planner refuses every packet.
"""

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit


DEFAULT_PROFILE = Path.home() / ".local/share/super-outer/private/jira-delivery-profile.json"
FULL_READER = "atlassian.getJiraIssue/full"
MILESTONES = ("first_staging", "sent_back", "production", "regression_reopened")
# Set from the profile by configure(); empty until then, so nothing matches.
SITE = None
PROJECTS = ()
ISSUE_TYPES = ()
FIELDS = {}
KINDS = {
    "first_staging": "staging_rollout",
    "sent_back": "staging_review_return",
    "production": "production_rollout",
    "regression_reopened": "same_scope_regression_reopen",
}


def configure(profile):
    """Load the site, projects, issue types and field IDs from a profile dict."""
    global SITE, PROJECTS, ISSUE_TYPES, FIELDS
    if not isinstance(profile, dict):
        raise ValueError("the profile must be a JSON object")
    site = profile.get("site")
    if not isinstance(site, str) or not re.fullmatch(r"[a-z0-9-]+(?:[.][a-z0-9-]+)+", site):
        raise ValueError("the profile needs the Jira site as a host name, such as example.atlassian.net")
    projects = profile.get("projects")
    if (not isinstance(projects, list) or not projects
            or any(not isinstance(key, str) or not re.fullmatch(r"[A-Z][A-Z0-9_]{0,9}", key) for key in projects)):
        raise ValueError("the profile needs one or more Jira project keys, such as ABC")
    types = profile.get("issue_types", ["Task", "Bug", "Story"])
    if not isinstance(types, list) or not types or any(not isinstance(t, str) or not t.strip() for t in types):
        raise ValueError("the profile's issue_types must be a list of names")
    fields = profile.get("fields")
    if (not isinstance(fields, dict) or set(fields) != set(MILESTONES)
            or any(not isinstance(v, str) or not re.fullmatch(r"customfield_[0-9]+", v) for v in fields.values())
            or len(set(fields.values())) != len(MILESTONES)):
        raise ValueError("the profile needs four different customfield IDs, one for each of: " + ", ".join(MILESTONES))
    SITE, PROJECTS, ISSUE_TYPES = site, tuple(projects), tuple(types)
    FIELDS = {name: fields[name] for name in MILESTONES}


def load_profile(argv, environ=os.environ):
    """Return (remaining argv, profile dict) or exit with a plain reason."""
    args = list(argv)
    path = None
    if "--profile" in args:
        at = args.index("--profile")
        if at + 1 >= len(args):
            sys.exit("Usage: delivery_dates.py [--profile PATH] [--verify-readback] < packet.json")
        path = Path(args[at + 1]).expanduser()
        del args[at:at + 2]
    elif environ.get("SUPER_OUTER_JIRA_DELIVERY_PROFILE"):
        path = Path(environ["SUPER_OUTER_JIRA_DELIVERY_PROFILE"]).expanduser()
    else:
        path = DEFAULT_PROFILE
    if not path.is_file():
        sys.exit(f"No delivery-date profile at {path}. Write one with the Jira site, project keys, issue types and the four field IDs; see references/delivery-dates.md.")
    try:
        profile = json.loads(path.read_text())
        configure(profile)
    except (ValueError, OSError) as error:
        sys.exit(f"Invalid delivery-date profile at {path}: {error}")
    return args, profile


def issue_in_scope(key):
    match = re.fullmatch(r"([A-Z][A-Z0-9_]*)-[1-9][0-9]*", key) if isinstance(key, str) else None
    return match is not None and match.group(1) in PROJECTS


def instant(value):
    if not isinstance(value, str) or "T" not in value:
        raise ValueError("expected an ISO date and time with a timezone")
    with_offset = re.sub(r"([+-][0-9]{2})([0-9]{2})$", r"\1:\2", value)
    dt = datetime.fromisoformat(with_offset.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        raise ValueError("timezone missing")
    if dt.microsecond % 1000:
        raise ValueError("timestamp exceeds Jira millisecond precision")
    return dt.astimezone(timezone.utc)


def jira_time(dt):
    return dt.isoformat(timespec="milliseconds").replace("+00:00", "+0000")


def bind_readback(row):
    """Validate a trusted writer's read-after-write record before reusing it."""
    key = row["issue"]
    if (SITE is None or row["site"] != SITE or not issue_in_scope(key)
            or row["field"] not in FIELDS.values()):
        raise ValueError("readback outside allowed scope")
    if not all(isinstance(row[k], str) and row[k].strip() for k in ("write_id", "readback_id", "reader")):
        raise ValueError("readback has no confirmed write, read or reader identity")
    ids = row["event_ids"]
    if not isinstance(ids, list) or not ids or any(not isinstance(i, str) or not i.strip() for i in ids):
        raise ValueError("missing winning source event IDs on readback")
    expected, observed = instant(row["expected"]), instant(row["observed"])
    if observed == expected:
        return "exact"
    if (row.get("projection") == "minute" and row["reader"] == FULL_READER
            and observed == expected.replace(second=0, microsecond=0)):
        return "minute"
    raise ValueError("readback and expected time differ outside the verified projection")


def source_url(value, provider_hosts=()):
    parts = urlsplit(value)
    if (parts.scheme != "https" or parts.netloc not in
            {SITE, "github.com", "api.github.com", *provider_hosts} or parts.path in ("", "/")):
        raise ValueError("expected an allowlisted evidence permalink")
    return value


def read_event(issue, milestone, event, provider_hosts):
    if event["issue"] != issue or event["kind"] != KINDS[milestone]:
        raise ValueError("event issue or milestone does not match")
    if not isinstance(event["id"], str) or not event["id"].strip():
        raise ValueError("missing stable source event ID")
    proof = {source_url(url) for url in event["proof"]}
    if not proof:
        raise ValueError("missing event evidence")
    if milestone in {"sent_back", "regression_reopened"}:
        if event["decision_verified"] is not True:
            raise ValueError("missing explicit return or same-scope regression evidence")
        if event["change_verified"] is not True:
            raise ValueError("missing original issue transition or recorded staging return")
        return instant(event["at"]), proof, {}

    required = event["required_components"]
    if (not isinstance(required, list) or not required or
            any(not isinstance(name, str) or not name.strip() for name in required)
            or len(set(required)) != len(required)):
        raise ValueError("required deployment scope missing or ambiguous")
    if event["scope_verified"] is not True or event["coexistence_verified"] is not True:
        raise ValueError("missing verified component scope or overlapping live revisions")
    deployments = event["deployments"]
    components = [row["component"] for row in deployments]
    if len(components) != len(required) or set(components) != set(required):
        raise ValueError("one verified deployment is needed per required component")
    moments = []
    prior_live_bounds = []
    revisions = {}
    environment = "staging" if milestone == "first_staging" else "production"
    for row in deployments:
        if (row["environment"] != environment or row["result"] != "success"
                or row["revision_includes_change"] is not True):
            raise ValueError("wrong environment, unsuccessful rollout, or missing shipped change")
        identity = {}
        if "revision" in row:
            revision = row["revision"]
            if not isinstance(revision, str) or not re.fullmatch(
                    r"(?:[0-9a-fA-F]{40}|(?:sha256:)?[0-9a-fA-F]{64})", revision):
                raise ValueError("invalid shipped revision or content digest")
            identity["revision"] = revision.lower()
        if "provider_release" in row:
            release = row["provider_release"]
            if (release["immutable_id_verified"] is not True or
                    not all(isinstance(release[k], str) and release[k].strip()
                            for k in ("provider", "resource", "id"))):
                raise ValueError("missing verified provider, resource or immutable release ID")
            proof.add(source_url(release["ownership_url"], provider_hosts))
            proof.add(source_url(release["receipt_url"], provider_hosts))
            identity["provider_release"] = {k: release[k] for k in ("provider", "resource", "id")}
        if not identity:
            raise ValueError("missing immutable provider release, shipped revision or content digest")
        if row.get("configuration_change"):
            if "provider_release" not in identity:
                raise ValueError("configuration release needs its own provider deployment ID")
            proof.add(source_url(row["configuration_evidence_url"], provider_hosts))
        revisions[row["component"]] = identity
        proof.add(source_url(row["url"], provider_hosts))
        if row.get("timing") == "already_live":
            if "at" in row or row["present_at_completion_verified"] is not True:
                raise ValueError("already-live prerequisites need continuity evidence, not an invented rollout time")
            proof.add(source_url(row["present_at_completion_url"], provider_hosts))
            prior_live_bounds.append(instant(row["verified_live_by"]))
        elif row.get("timing", "rollout") == "rollout":
            moments.append(instant(row["at"]))
        else:
            raise ValueError("unknown deployment timing basis")
    if not moments:
        raise ValueError("at least one actual rollout completion time is required")
    completed = max(moments)
    if any(bound > completed for bound in prior_live_bounds):
        raise ValueError("a prerequisite is only known live after the proposed completion")
    return completed, proof, revisions


def plan(packet):
    key = packet["issue"]
    if (SITE is None or packet["site"] != SITE or not issue_in_scope(key)
            or packet["issue_type"] not in ISSUE_TYPES):
        raise ValueError("outside the verified Jira site, project or work type")
    as_of = instant(packet["as_of"])
    provider_hosts = set()
    for provider in packet.get("deployment_providers", []):
        host = provider["host"]
        if not re.fullmatch(r"[a-z0-9-]+(?:[.][a-z0-9-]+)+", host):
            raise ValueError("invalid deployment provider hostname")
        source_url(provider["configuration_url"])
        provider_hosts.add(host)
    output = {"issue": key, "fields": {}, "before": {}, "audit": {}, "ledger_only": {}, "held": {}}
    for name, field in FIELDS.items():
        if name not in packet["milestones"]:
            continue
        group = packet["milestones"][name]
        try:
            if group["coverage_complete"] is not True:
                raise ValueError("source history is incomplete for this milestone")
            before = packet["current"][field]
            prior = instant(before) if before is not None else None
            events = {}
            for event in group["events"]:
                verified = read_event(key, name, event, provider_hosts)
                when = verified[0]
                if when > as_of:
                    raise ValueError("event postdates the source cut-off")
                if event["id"] in events and events[event["id"]] != verified:
                    raise ValueError("conflicting records share an event ID")
                events[event["id"]] = verified
            if not events:
                continue
            choose = min if name == "first_staging" else max
            times = [entry[0] for entry in events.values()]
            selected = choose(times)
            receipt = packet.get("readbacks", {}).get(field)
            visible = prior
            projected = False
            if receipt is not None:
                if (receipt["issue"] != key or receipt["field"] != field
                        or receipt["reader"] != packet["reader"]):
                    raise ValueError("receipt belongs to a different issue, field or reader")
                projected = bind_readback(receipt) == "minute"
                if visible != instant(receipt["observed"]):
                    raise ValueError("current field differs from the verified readback")
                prior = instant(receipt["expected"])
                if any(i not in events or events[i][0] != prior for i in receipt["event_ids"]):
                    raise ValueError("receipt does not match its original verified source events")
            if selected == prior:
                continue
            if prior is not None and prior not in times:
                raise ValueError("existing Jira value lacks matching source evidence")
            winners = sorted(i for i, entry in events.items() if entry[0] == selected)
            audit = {
                "event_ids": winners,
                "proof": sorted(set().union(*(events[i][1] for i in winners))),
            }
            if events[winners[0]][2]:
                audit["shipped_revisions"] = {i: events[i][2] for i in winners}
            if projected and selected.replace(second=0, microsecond=0) == visible:
                output["ledger_only"][field] = {
                    **audit, "expected": jira_time(selected), "observed": before,
                    "readback_id": receipt["readback_id"],
                }
                continue
            output["before"][field] = before
            output["fields"][field] = jira_time(selected)
            output["audit"][field] = audit
        except (ValueError, TypeError, KeyError, OverflowError) as error:
            output["held"][field] = str(error)
    return output


if __name__ == "__main__":
    rest, _ = load_profile(sys.argv[1:])
    try:
        data = json.load(sys.stdin)
        if rest == ["--verify-readback"]:
            print(json.dumps({"match": bind_readback(data), "receipt": data}, indent=2))
        elif not rest:
            print(json.dumps(plan(data), indent=2))
        else:
            sys.exit("Usage: delivery_dates.py [--profile PATH] [--verify-readback] < packet.json")
    except (ValueError, TypeError, KeyError, OverflowError) as error:
        sys.exit(f"Invalid delivery evidence packet: {error}")
