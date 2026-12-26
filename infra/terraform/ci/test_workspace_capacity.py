"""Offline only. No Terraform executable, state, provider or cloud credentials."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
GUARD = HERE / "workspace_capacity.py"
FLOW = HERE.parents[2] / ".github/workflows/terraform.yml"
MODULE = "module.platform.module.gke_workspaces."
TARGET = "vibecore-prod-workspaces"
APP = "vibecore-prod-app"


def pool(cluster=TARGET, action="create"):
    attrs = {"cluster": cluster, "name": "sandbox-gvisor", "node_count": 3,
             "node_locations": ["europe-west9-a", "europe-west9-b", "europe-west9-c"],
             "autoscaling": [{"min_node_count": 3, "max_node_count": 50}],
             "node_config": [{"machine_type": "e2-standard-8"}]}
    before = None if action == "create" else dict(attrs)
    return {"mode": "managed", "type": "google_container_node_pool",
            "address": MODULE + "google_container_node_pool.sandbox",
            "change": {"actions": [action], "before": before, "after": attrs, "after_unknown": {}}}


def plan(*changes):
    return {"format_version": "1.2", "terraform_version": "1.9.8", "complete": True,
            "errored": False, "resource_changes": list(changes)}


class Guard(unittest.TestCase):
    def check_plan(self, value, allowed=False):
        raw = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.assertTrue(GUARD.is_file(), "production plan guard missing")
        p = subprocess.run([sys.executable, str(GUARD)], input=raw, capture_output=True, timeout=5)
        self.assertEqual(p.returncode, 0 if allowed else 1, p.stderr)
        self.assertNotIn(b"PRIVATE", p.stdout + p.stderr)

    def test_regional_recreation(self):
        change = pool()
        attrs = change["change"]["after"]
        self.assertEqual(len(attrs["node_locations"]) * attrs["autoscaling"][0]["min_node_count"], 9)
        self.check_plan(plan(change))

    def test_increase_replace_delete_and_unknown(self):
        for actions in [["update"], ["delete", "create"], ["create", "delete"], ["delete"], ["future"]]:
            c = pool(action="update")
            c["change"]["before"]["node_count"] = 1
            c["change"]["actions"] = actions
            self.check_plan(plan(c))

    def test_app_and_no_change(self):
        c = pool(APP)
        c["address"] = "module.platform.module.gke_app.google_container_node_pool.system"
        self.check_plan(plan(c), True)
        self.check_plan(plan(), True)
        self.check_plan(plan(pool(action="no-op")), True)
        self.check_plan(plan(c, pool()))
        c["change"]["after"]["cluster"] = "projects/vibecore-495216/locations/europe-west9/clusters/" + APP
        self.check_plan(plan(c), True)

    def test_renamed_pool_and_unknown_cluster(self):
        for target in [TARGET, "projects/vibecore-495216/locations/europe-west9/clusters/" + TARGET, None]:
            c = pool(target)
            c["address"] = "module.renamed.google_container_node_pool.new"
            self.check_plan(plan(c))
        c = pool(APP)
        c["address"] = "module.renamed.google_container_node_pool.new"
        c["change"]["after_unknown"] = {"cluster": True}
        self.check_plan(plan(c))

    def test_inline_cluster_and_protection(self):
        attrs = {"name": TARGET, "deletion_protection": True}
        c = {"mode": "managed", "type": "google_container_cluster",
             "address": MODULE + "google_container_cluster.workspaces",
             "change": {"actions": ["no-op"], "before": attrs, "after": attrs}}
        self.check_plan(plan(c), True)
        c["change"]["actions"] = ["update"]
        c["change"]["after"] = dict(attrs, deletion_protection=False)
        self.check_plan(plan(c))
        c["change"]["after"] = dict(attrs, node_pool=[{}])
        self.check_plan(plan(c))

    def test_untrusted_input(self):
        for v in [b'{"PRIVATE":', b'', {}, [], dict(plan(), format_version="9.0"),
                  dict(plan(), complete=False), dict(plan(), errored=True),
                  dict(plan(), deferred_changes=[{}]), dict(plan(), resource_changes=None),
                  plan({"address": "PRIVATE"}), plan(dict(pool(), change={})),
                  dict(plan(), resource_drift=[dict(pool(), change=None)])]:
            self.check_plan(v)

    def test_noop_must_be_known(self):
        c = pool(action="no-op")
        c["change"]["after_unknown"] = {"node_count": True}
        self.check_plan(plan(c))
        c["change"]["after_unknown"] = {}
        c["change"]["after"]["node_count"] = 12
        self.check_plan(plan(c))

    def test_historical_drift_alone_is_not_a_proposed_change(self):
        deleted = pool(action="delete")
        deleted["change"]["after"] = None
        self.check_plan(dict(plan(), resource_drift=[deleted]), True)
        self.check_plan(dict(plan(pool()), resource_drift=[deleted]))

    def test_failed_producer_cannot_publish_valid_prefix(self):
        flow = FLOW.read_text()
        pipe = "terraform show -json tfplan | python3 ../../ci/workspace_capacity.py"
        self.assertIn("set -euo pipefail\n          " + pipe, flow)
        # Run only this literal pipeline. The local shell function passes the
        # fixture to stdin and simulates the producer exit, with no Terraform.
        script = """set -euo pipefail
terraform() { cat; return "$producer"; }
""" + pipe.replace("../../ci/", "./")
        for case, status, allowed in [(plan(), 0, True), (plan(), 17, False), (plan(pool()), 0, False)]:
            proc = subprocess.run(["bash", "-c", script], input=json.dumps(case).encode(),
                                  env={"PATH": "/usr/bin:/bin", "producer": str(status)},
                                  cwd=HERE, capture_output=True, timeout=5)
            self.assertEqual(proc.returncode == 0, allowed)
            self.assertNotIn(b"resource_changes", proc.stdout + proc.stderr)

    def test_unknown_identity_or_untrusted_payload(self):
        for identity in ("", "unknown", "${unresolved}", "PRIVATE/other", "vibecore-prod-workspaces/extra"):
            c = pool(identity)
            c["address"] = "module.other.google_container_node_pool.test"
            self.check_plan(plan(c))
        self.check_plan(b'{"format_version":"1.2","format_version":"1.2","terraform_version":"1.9.8","complete":true,"errored":false,"resource_changes":[]}')

    def test_guard_before_upload(self):
        flow = FLOW.read_text()
        start = flow.index("run: terraform plan -input=false -out=tfplan")
        stop = flow.index("uses: actions/upload-artifact@", start)
        guard = flow[start:stop]
        self.assertIn("terraform_wrapper: false", flow[:start])
        self.assertIn("matrix.env == 'prod'", guard)
        self.assertIn("set -euo pipefail", guard)
        self.assertIn("terraform show -json tfplan | python3 ../../ci/workspace_capacity.py", guard)
        self.assertNotIn("continue-on-error", guard)
        self.assertNotIn("terraform apply", flow)
        module = (HERE.parent / "modules/gke-workspaces/main.tf").read_text()
        self.assertRegex(module, r"deletion_protection\s*=\s*true")


if __name__ == "__main__":
    unittest.main()
