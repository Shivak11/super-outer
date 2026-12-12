"""Exercise the shipped command, including timezone equivalence and replay.

The site, projects and field IDs are invented. The real ones live only in the
owner's private profile, which these tests never read.
"""
import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[2] / "skills/manage-jira-work/scripts/delivery_dates.py"
SITE = "example.atlassian.net"
KEY = "ABC-1"
LINK = f"https://{SITE}/browse/{KEY}"
STAGE, RETURN, PROD, REGRESS = (f"customfield_{i}" for i in range(10001, 10005))
PROFILE = {"site": SITE, "projects": ["ABC", "DEF"], "issue_types": ["Task", "Bug", "Story"],
           "fields": {"first_staging": STAGE, "sent_back": RETURN, "production": PROD, "regression_reopened": REGRESS}}
_profile_dir = tempfile.TemporaryDirectory()
PROFILE_PATH = Path(_profile_dir.name) / "profile.json"
PROFILE_PATH.write_text(json.dumps(PROFILE))
# The default profile path sits under HOME; point HOME at an empty folder so a
# real profile on this machine is never read.
ENV = {**os.environ, "HOME": _profile_dir.name, "SUPER_OUTER_JIRA_DELIVERY_PROFILE": str(PROFILE_PATH)}


def collect(*milestones):
    return {"site": SITE, "issue": KEY, "issue_type": "Bug",
            "as_of": "2026-12-04T18:00:00Z",
            "current": dict.fromkeys((STAGE, RETURN, PROD, REGRESS)),
            "milestones": {name: {"coverage_complete": True, "events": events}
                           for name, events in milestones}}


def deploy(stage, number, hour):
    return {"id": f"release:{number}", "issue": KEY,
            "kind": "staging_rollout" if stage == "staging" else "production_rollout",
            "proof": [LINK], "scope_verified": True, "coexistence_verified": True,
            "required_components": ["app", "backend"],
            "deployments": [{"component": component, "environment": stage, "result": "success",
                             "revision": f"{number:040x}", "revision_includes_change": True,
                             "url": f"https://github.com/example/{component}/actions/runs/{number}",
                             "at": f"2026-12-02T{hour+i:02}:00:00Z"}
                            for i, component in enumerate(["app", "backend"])]}


def decision(kind, number, hour):
    return {"id": f"jira:{number}", "issue": KEY, "kind": kind, "proof": [LINK],
            "decision_verified": True, "change_verified": True,
            "at": f"2026-12-03T{hour:02}:00:00Z"}


def invoke(packet, success=True):
    result = subprocess.run([sys.executable, str(SCRIPT)], input=json.dumps(packet),
                            capture_output=True, text=True, check=success, env=ENV)
    return json.loads(result.stdout) if success else result.returncode


class DeliveryDates(unittest.TestCase):
    def test_all_four_with_out_of_order_duplicates_replay_and_equivalent_offsets(self):
        first = deploy("staging", 10, 10)
        second = deploy("staging", 20, 12)
        production = [deploy("production", 30, 15), deploy("production", 31, 16)]
        returned = decision("staging_review_return", 41, 10)
        regression = decision("same_scope_regression_reopen", 51, 18)
        packet = collect(("first_staging", [second, first, first]), ("production", production),
                         ("sent_back", [returned]), ("regression_reopened", [regression]))
        result = invoke(packet)
        self.assertEqual(result["held"], {})
        self.assertEqual(result["fields"], {
            STAGE: "2026-12-02T11:00:00.000+0000", RETURN: "2026-12-03T10:00:00.000+0000",
            PROD: "2026-12-02T17:00:00.000+0000", REGRESS: "2026-12-03T18:00:00.000+0000"})
        self.assertEqual(result["audit"][STAGE]["event_ids"], ["release:10"])
        packet["current"].update(result["fields"])
        packet["current"][STAGE] = "2026-12-02T16:30:00+05:30"
        replay = invoke(packet)
        self.assertEqual((replay["fields"], replay["held"]), ({}, {}))

    def test_backfill_earlier_first_and_later_last_requires_current_value_in_history(self):
        packet = collect(("first_staging", [deploy("staging", 10, 10), deploy("staging", 20, 12)]),
                         ("production", [deploy("production", 30, 15), deploy("production", 31, 16)]))
        packet["current"].update({STAGE: "2026-12-02T13:00:00Z", PROD: "2026-12-02T16:00:00Z"})
        data = invoke(packet)
        self.assertEqual(data["fields"][STAGE], "2026-12-02T11:00:00.000+0000")
        self.assertEqual(data["fields"][PROD], "2026-12-02T17:00:00.000+0000")
        packet["current"][STAGE] = "2026-12-02T12:30:00Z"
        self.assertIn(STAGE, invoke(packet)["held"])
        self.assertNotIn(STAGE, invoke(packet)["fields"])

    def test_ineligible_deployments_hold_only_the_affected_milestone(self):
        for change in (
                lambda e: e.update(coexistence_verified=False), lambda e: e.update(scope_verified=False),
                lambda e: e["deployments"].pop(), lambda e: e["deployments"][0].update(result="failure"),
                lambda e: e["deployments"][0].update(environment="app-version-gate"),
                lambda e: e["deployments"][0].update(revision_includes_change=False),
                lambda e: e["deployments"][0].update(revision="staging"),
                lambda e: e["deployments"][0].pop("revision"),
                lambda e: e["deployments"][0].update(at="2026-12-02T14:00"),
                lambda e: e["deployments"][0].update(at="2026-12-05T00:00:00Z"),
                lambda e: e["deployments"][0].update(url="https://github.com.invalid.example/deploy"),
                lambda e: e.update(issue="PA-2")):
            with self.subTest(change=change):
                event = deploy("production", 11, 10)
                change(event)
                packet = collect(("production", [event]), ("sent_back", [decision("staging_review_return", 1, 5)]))
                self.assertEqual(set(invoke(packet)["fields"]), {RETURN})
                self.assertIn(PROD, invoke(packet)["held"])

    def test_incomplete_history_unclassified_return_and_missing_reopen(self):
        first = decision("staging_review_return", 2, 5)
        first["decision_verified"] = False
        reopened = decision("same_scope_regression_reopen", 3, 6)
        reopened["change_verified"] = False
        packet = collect(("sent_back", [first]), ("regression_reopened", [reopened]),
                         ("production", [deploy("production", 2, 10)]))
        packet["milestones"]["production"]["coverage_complete"] = False
        self.assertEqual(set(invoke(packet)["held"]), {RETURN, REGRESS, PROD})
        self.assertEqual(invoke(packet)["fields"], {})

    def test_minute_readback_and_later_release(self):
        first = deploy("production", 98, 12)
        for row in first["deployments"]:
            row["at"] = "2026-11-02T13:28:14.996+0000"
        packet = collect(("production", [first]))
        reader = "atlassian.getJiraIssue/full"
        observed = "2026-11-02T18:58:00.000+0530"
        receipt = {"site": SITE, "issue": KEY, "field": PROD, "reader": reader,
                   "projection": "minute", "write_id": "run:write", "readback_id": "run:read",
                   "expected": first["deployments"][0]["at"], "observed": observed,
                   "event_ids": [first["id"]]}
        check = subprocess.run([sys.executable, str(SCRIPT), "--verify-readback"],
                               input=json.dumps(receipt), text=True, capture_output=True, check=True, env=ENV)
        self.assertEqual(json.loads(check.stdout)["match"], "minute")
        packet["current"][PROD] = observed
        self.assertIn(PROD, invoke(packet)["held"])
        packet.update(reader=reader, readbacks={PROD: receipt})
        result = invoke(packet)
        self.assertEqual((result["fields"], result["held"], result["ledger_only"]), ({}, {}, {}))
        for change in ({"reader": "other"}, {"field": STAGE}, {"issue": "DEF-1"},
                       {"site": "elsewhere.example"}, {"projection": "exact"},
                       {"event_ids": ["other"]}, {"expected": "2026-11-02T13:28:12.000Z"},
                       {"readback_id": ""}, {"write_id": ""}):
            bad = {**packet, "readbacks": {PROD: {**receipt, **change}}}
            self.assertIn(PROD, invoke(bad)["held"], change)
        different = {**packet, "current": {PROD: "2026-11-02T18:59:00.000+0530"}}
        self.assertIn(PROD, invoke(different)["held"])
        second = deploy("production", 99, 12)
        for row in second["deployments"]:
            row["at"] = "2026-11-02T13:28:48.001Z"
        packet["milestones"]["production"]["events"].append(second)
        result = invoke(packet)
        self.assertEqual(result["fields"], {})
        self.assertEqual(result["ledger_only"][PROD]["expected"], "2026-11-02T13:28:48.001+0000")
        self.assertEqual(result["ledger_only"][PROD]["event_ids"], [second["id"]])
        third = deploy("production", 100, 13)
        packet["milestones"]["production"]["events"].append(third)
        result = invoke(packet)
        self.assertEqual(result["fields"], {PROD: "2026-12-02T14:00:00.000+0000"})
        self.assertEqual(result["before"], {PROD: observed})

    def test_attested_prior_live_prerequisite_and_native_configuration_release(self):
        event = deploy("staging", 98, 10)
        prior = event["deployments"][0]
        prior.pop("revision")
        prior.pop("at")
        prior.update(timing="already_live", verified_live_by="2026-12-02T09:00:00Z",
                     present_at_completion_verified=True, present_at_completion_url=LINK,
                     provider_release={"provider": "DB", "resource": "staging-branch", "id": "20261202080000",
                                       "immutable_id_verified": True, "ownership_url": LINK, "receipt_url": LINK})
        packet = collect(("first_staging", [event]))
        self.assertEqual(invoke(packet)["fields"][STAGE], "2026-12-02T11:00:00.000+0000")
        for change in ({"present_at_completion_verified": False}, {"verified_live_by": "2026-12-03T10:00:00Z"},
                       {"at": "2026-12-02T08:00:00Z"}):
            bad = copy.deepcopy(packet)
            bad["milestones"]["first_staging"]["events"][0]["deployments"][0].update(**change)
            self.assertIn(STAGE, invoke(bad)["held"])
        event["required_components"] = ["app"]
        event["deployments"] = [prior]
        self.assertIn(STAGE, invoke(packet)["held"])
        prior.update(timing="rollout", at="2026-12-02T09:10:00Z", configuration_change=True,
                     configuration_evidence_url=LINK)
        self.assertIn(STAGE, invoke(packet)["fields"])
        prior.pop("provider_release")
        prior["revision"] = "ab" * 20
        self.assertIn(STAGE, invoke(packet)["held"])

    def test_configured_external_rollout_proof(self):
        event = deploy("production", 11, 10)
        event["deployments"][0]["url"] = "https://releases.example.org/rollouts/abc"
        packet = collect(("production", [event]))
        self.assertIn(PROD, invoke(packet)["held"])
        packet["deployment_providers"] = [{
            "host": "releases.example.org", "configuration_url": "https://github.com/example/app/blob/abc/deploy.yml"}]
        self.assertIn(PROD, invoke(packet)["fields"])

    def test_conflicting_id_or_wrong_site_work_type(self):
        event = deploy("staging", 11, 10)
        changed = copy.deepcopy(event)
        changed["deployments"][1]["at"] = "2026-12-03T10:10:00Z"
        packet = collect(("first_staging", [event, changed]))
        self.assertIn(STAGE, invoke(packet)["held"])
        changed["deployments"][1]["at"] = event["deployments"][1]["at"]
        changed["deployments"][1]["revision"] = "ba" * 20
        self.assertIn(STAGE, invoke(packet)["held"])
        for key, bad in (("site", "elsewhere.atlassian.net"), ("issue_type", "Epic"), ("issue", "INBOX-1")):
            self.assertNotEqual(invoke({**packet, key: bad}, False), 0)


class Profile(unittest.TestCase):
    """The site, projects and fields come only from a private profile."""

    def run_with(self, env, *args):
        packet = collect(("first_staging", [deploy("staging", 11, 10)]))
        return subprocess.run([sys.executable, str(SCRIPT), *args], input=json.dumps(packet),
                              capture_output=True, text=True, env=env)

    def test_no_profile_refuses_every_packet(self):
        env = {k: v for k, v in ENV.items() if k != "SUPER_OUTER_JIRA_DELIVERY_PROFILE"}
        result = self.run_with(env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No delivery-date profile", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_profile_flag_wins_and_an_invalid_profile_refuses(self):
        env = {k: v for k, v in ENV.items() if k != "SUPER_OUTER_JIRA_DELIVERY_PROFILE"}
        self.assertIn(STAGE, json.loads(self.run_with(env, "--profile", str(PROFILE_PATH)).stdout)["fields"])
        for broken in ({**PROFILE, "site": "not a host"}, {**PROFILE, "projects": []},
                       {**PROFILE, "fields": {**PROFILE["fields"], "production": STAGE}},
                       {k: v for k, v in PROFILE.items() if k != "fields"}):
            path = Path(_profile_dir.name) / "broken.json"
            path.write_text(json.dumps(broken))
            result = self.run_with(env, "--profile", str(path))
            self.assertNotEqual(result.returncode, 0, broken)
            self.assertIn("Invalid delivery-date profile", result.stderr)

    def test_a_project_outside_the_profile_is_refused(self):
        packet = collect(("first_staging", [deploy("staging", 11, 10)]))
        self.assertNotEqual(invoke({**packet, "issue": "XYZ-1"}, False), 0)


if __name__ == "__main__":
    unittest.main()
