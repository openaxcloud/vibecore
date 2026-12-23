"""Exercise the exact Bash block from the deployment workflow, offline."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
BUILD = "00000000-0000-4000-8000-000000000001"
OTHER = "00000000-0000-4000-8000-000000000002"
WORKFLOW = (ROOT / ".github/workflows/deploy-main.yml").read_text()
BLOCK = WORKFLOW[WORKFLOW.index('          WEB_BUILD_ID="$('):WORKFLOW.index(
    '          echo "::endgroup::"', WORKFLOW.index('          WEB_BUILD_ID="$('))]
guard_start = WORKFLOW.index('          for pair in "runtime:')
GUARD = WORKFLOW[guard_start:WORKFLOW.index("          done", guard_start) + len("          done")]
for tier in ("runtime", "web", "wsagent", "admin"):
    GUARD = GUARD.replace("${{ steps.tiers.outputs." + tier + " }}", "true" if tier == "web" else "false")
FAKE = r'''#!/usr/bin/env python3
import json, os, sys
a=sys.argv[1:]
with open(os.environ["CALLS"], "a") as f: f.write(json.dumps(a)+"\n")
mode=os.environ["MODE"]
bid=os.environ["BUILD"]
if a[:2]==["builds","submit"]:
    print("PRIVATE_MARKER",file=sys.stderr)
    if mode in ("conflict", "success-conflict"):
        print("unrelated output"); print(os.environ["OTHER"])
        print(f"Created [https://cloudbuild.googleapis.com/v1/projects/test/locations/local/builds/{bid}].",file=sys.stderr)
        sys.exit(0 if mode=="success-conflict" else 37)
    if mode=="success-empty":
        sys.exit(0)
    if mode=="success":
        print(bid); sys.exit(0)
    if mode=="noisy":
        print("unrelated output"); print(bid)
    if mode not in ("missing","noisy","error-only"):
        print(f"Created [https://cloudbuild.googleapis.com/v1/projects/test/locations/local/builds/{bid}].",file=sys.stderr)
    if mode=="error-only":
        print('ERROR: (gcloud.builds.submit) build '+bid+' completed with status "INTERNAL_ERROR"',file=sys.stderr)
    if mode=="ambiguous":
        print('ERROR: (gcloud.builds.submit) build '+os.environ["OTHER"]+' completed with status "FAILURE"',file=sys.stderr)
    sys.exit(37)
assert a[:3]==["builds","describe",bid] and "--project=test" in a and "--region=local" in a
if mode=="denied":
    print("PRIVATE_MARKER",file=sys.stderr); sys.exit(13)
print(json.dumps(dict(id=bid,status="INTERNAL_ERROR",createTime="2026-01-01T00:00:00Z",
    startTime="2026-01-01T00:00:01Z",finishTime="2026-01-01T00:29:25Z",
    steps=[dict(id="build-web",status="FAILURE",timing=dict(startTime="2026-01-01T00:00:02Z",endTime="2026-01-01T00:29:24Z")),
           dict(id="PRIVATE_MARKER",status="PRIVATE_MARKER")])))
'''


class WebBuild(unittest.TestCase):
    def check(self, mode, expected, calls, broken_summary=False, accepted=True):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            exe = d / "gcloud"
            exe.write_text(FAKE)
            exe.chmod(0o700)
            summary = d / "summary"
            envfile = d / "env"
            result = subprocess.run(["bash", "-eu", "-o", "pipefail", "-c", BLOCK], cwd=ROOT,
                env=dict(PATH=tmp + ":" + os.defpath, BUILD=BUILD, OTHER=OTHER, CALLS=str(d / "calls"),
                         MODE=mode, GCP_PROJECT_ID="test", GAR_LOCATION="local", DEPS_TAG="deps",
                         SHORT_SHA="1234567890", GITHUB_ENV=str(envfile),
                         GITHUB_STEP_SUMMARY=str(d if broken_summary else summary)),
                capture_output=True, text=True)
            self.assertEqual(result.returncode, expected, result.stderr)
            args = [json.loads(x) for x in (d / "calls").read_text().splitlines()]
            self.assertEqual([a[1] for a in args], calls)
            self.assertIn("--timeout=1800s", args[0])
            self.assertNotIn("--async", args[0])
            self.assertIn("--config=infra/cloudbuild/single-web.yaml", args[0])
            self.assertEqual(envfile.read_text() if envfile.exists() else "",
                             "WEB_BUILD_ID=" + (BUILD if accepted else "") + "\n" if expected == 0 else "")
            if expected == 0:
                guard = subprocess.run(["bash", "-eu", "-c", GUARD], capture_output=True, text=True,
                    env=dict(WEB_BUILD_ID=envfile.read_text().strip().split("=", 1)[1]))
                self.assertEqual(guard.returncode, 0 if accepted else 1)
            body = summary.read_text() if summary.exists() else ""
            self.assertNotIn("PRIVATE_MARKER", body + result.stdout + result.stderr)
            return body

    def test_success(self):
        self.assertEqual(self.check("success", 0, ["submit"]), "")

    def test_conflicting_noisy_stdout(self):
        self.assertIn("ID unavailable", self.check("conflict", 37, ["submit"]))

    def test_success_requires_traceable_identity(self):
        for mode in ("success-conflict", "success-empty"):
            with self.subTest(mode=mode):
                self.check(mode, 0, ["submit"], accepted=False)

    def test_failure(self):
        body = self.check("failure", 37, ["submit","describe"])
        for field in (BUILD, "INTERNAL_ERROR", "1765.0 s", "build-web: FAILURE, 1762.0 s"):
            self.assertIn(field, body)

    def test_scoped_lookup_from_final_sdk_error(self):
        self.assertIn(BUILD, self.check("error-only", 37, ["submit","describe"]))

    def test_denied(self):
        self.assertIn("metadata unavailable", self.check("denied", 37, ["submit","describe"]))

    def test_uncertain_identity(self):
        for mode in ("missing", "ambiguous", "noisy"):
            self.assertIn("ID unavailable", self.check(mode, 37, ["submit"]))

    def test_summary_failure(self):
        self.check("failure", 37, ["submit","describe"], broken_summary=True)


if __name__ == "__main__":
    unittest.main()
