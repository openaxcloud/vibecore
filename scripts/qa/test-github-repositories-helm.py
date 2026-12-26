"""Offline test with Helm and PyYAML. No live secrets or cluster required."""
import json
import subprocess
import unittest
from pathlib import Path

import yaml

CHART = Path(__file__).resolve().parents[2] / "infra/helm/platform"
PAIR = {"clientIdSecretName": "qa-gh-id", "clientSecretSecretName": "qa-gh-secret"}
PREFIX = "INTEGRATION_GITHUB_"


def render(config=None, *, reject=False, chart=CHART):
    values = {} if config is None else {"githubRepositories": config}
    run = subprocess.run(
        ["helm", "template", "vibecore", ".", "-n", "vibecore", "-f", "values-prod.yaml", "-f", "-"],
        cwd=chart, input=json.dumps(values), text=True, capture_output=True, check=False,
    )
    if reject:
        if not run.returncode or "githubRepositories" not in run.stderr:
            raise AssertionError("Expected rejection by githubRepositories validation")
        return
    if run.returncode:
        raise AssertionError(run.stderr[:300])
    docs = {}
    for doc in yaml.safe_load_all(run.stdout):
        if not doc:
            continue
        # The existing gateway and screenshotter templates generate random keys.
        if doc["kind"] == "Secret":
            if PREFIX in str(doc) or any(ref in str(doc) for ref in PAIR.values()):
                raise AssertionError("Connector Secret generated")
            for field in ("data", "stringData"):
                if field in doc:
                    doc[field] = sorted(doc[field])
        docs[(doc["kind"], doc["metadata"]["name"])] = doc
    return docs


class RepositoryOAuth(unittest.TestCase):
    def test_off_on_off(self):
        off = render()
        self.assertFalse(PREFIX in str(off))
        self.assertEqual(off, render({**PAIR, "enabled": False}))
        on = render({**PAIR, "enabled": True})
        api = on["Deployment", "vibecore-vibecore-platform-api"]
        container = next(c for c in api["spec"]["template"]["spec"]["containers"] if c["name"] == "api")
        env = container["env"]
        found = [e for e in env if e["name"].startswith(PREFIX)]
        self.assertEqual(len(found), 4)
        by_name = {e["name"][len(PREFIX):]: e for e in found}
        for var, name, key in (("CLIENT_ID", "qa-gh-id", "client-id"),
                               ("CLIENT_SECRET", "qa-gh-secret", "client-secret")):
            self.assertEqual(by_name[var]["valueFrom"], {
                "secretKeyRef": {"name": name, "key": key, "optional": False}})
            self.assertNotIn("value", by_name[var])
        self.assertEqual(by_name["SCOPES"]["value"], "repo")
        self.assertEqual(by_name["REDIRECT_URI"]["value"],
                         "https://app.e-code.ai/integrations/oauth/github/callback")
        container["env"] = [e for e in env if e not in found]
        self.assertTrue(on == off, "Unexpected change outside the four API env entries")
        self.assertTrue(render({"enabled": False}) == off)

    def test_invalid_pairs(self):
        for enabled in (True, False):
            for field, name in PAIR.items():
                with self.subTest(field=field, enabled=enabled):
                    render({"enabled": enabled, field: name}, reject=True)
        for invalid in ({}, {"clientIdSecretName": "qa-gh-secret", "clientSecretSecretName": "qa-gh-secret"},
                        {**PAIR, "clientIdSecretName": "vibecore-platform-secrets"},
                        {**PAIR, "clientSecretSecretName": "invalid name"},
                        {**PAIR, "clientSecret": "forbidden-inline-field"},
                        {**PAIR, "enabled": "false"}):
            with self.subTest(config=invalid):
                render({"enabled": True, **invalid}, reject=True)


if __name__ == "__main__":
    unittest.main()
