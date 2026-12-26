"""Offline workflow contract. Run with Python 3 and PyYAML."""
import unittest
from pathlib import Path

import yaml


class TerraformPermissions(unittest.TestCase):
    def test_separate_validation_and_plan(self):
        path = Path(__file__).resolve().parents[2] / ".github/workflows/terraform.yml"
        workflow = yaml.load(path.read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        self.assertEqual(set(workflow["jobs"]), {"validate", "terraform"})
        pr, plan = (workflow["jobs"][key] for key in ("validate", "terraform"))
        self.assertEqual(pr["if"], "github.event_name == 'pull_request'")
        self.assertEqual(pr.get("permissions", workflow["permissions"]), {"contents": "read"})
        self.assertEqual(plan["if"], "github.event_name == 'push' || github.event_name == 'workflow_dispatch'")
        self.assertEqual(plan["permissions"], {"contents": "read", "id-token": "write"})
        for job in (pr, plan):
            self.assertEqual(job["strategy"]["matrix"]["env"], ["staging", "prod"])
            self.assertEqual(job["defaults"]["run"]["working-directory"], "infra/terraform/envs/${{ matrix.env }}")
        fixture = "python3 ../../ci/test_workspace_capacity.py"
        for job in (pr, plan):
            offline, = [step for step in job["steps"] if step.get("run") == fixture]
            self.assertEqual(offline["if"], "matrix.env == 'prod'")
        self.assertEqual([s["run"] for s in pr["steps"] if "run" in s], [
            fixture, "terraform fmt -check -recursive ../..", "terraform init -backend=false", "terraform validate"
        ])
        self.assertEqual([s["uses"].split("@")[0] for s in pr["steps"] if "uses" in s],
                         ["actions/checkout", "hashicorp/setup-terraform"])
        self.assertNotIn("secrets.", str(pr))
        steps = plan["steps"]
        auth, = [s for s in steps if s.get("uses", "").startswith("google-github-actions/auth@")]
        self.assertIn("GCP_WORKLOAD_IDENTITY_PROVIDER", auth["with"]["workload_identity_provider"])
        self.assertIn("GCP_TERRAFORM_SERVICE_ACCOUNT", auth["with"]["service_account"])
        commands = [s.get("run") for s in steps]
        self.assertLess(steps.index(auth), commands.index("terraform init -backend=true"))
        self.assertLess(commands.index("terraform validate"), commands.index("terraform plan -input=false -out=tfplan"))
        self.assertTrue(steps[-1]["uses"].startswith("actions/upload-artifact@"))


if __name__ == "__main__":
    unittest.main()
