"""Offline regression for root-owned source copied into non-root images."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

STAGE = Path(__file__).resolve().parents[1] / "ci/stage-build-source.sh"


class SourceModes(unittest.TestCase):
    def test_non_root_image_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            repo = root / "fixture"
            repo.mkdir()

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=repo, text=True).strip()

            git("init", "-q")
            config = "packages/database/prisma.config.ts"
            audits = (
                "user-area-tertiary-2026-10-25",
                "user-area-secondary-2026-10-25",
                "ui-coverage-2026-10-26",
            )
            captures = [f"docs/bugs/{audit}/desktop/after.png" for audit in audits]
            keep = {config, ".gcloudignore", "run", "LICENSE", "infra/cloudbuild/runtime-tier.yaml",
                    ".github/workflows/security.yaml", "public/after.png", "docs/bugs/other/after.png",
                    *(f"docs/bugs/{audit}/README.md" for audit in audits)}
            for name in (*keep, *captures, "nested/.env", "local.pem", "gha-creds-test.json"):
                f = repo / name
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_text("fixture")
            (repo / "run").chmod(0o755)
            git("add", "-f", ".")
            git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
            (repo / config).write_text("unstaged")
            env_file = root / "env"
            bad = subprocess.run(["bash", str(STAGE), "0" * 40], cwd=repo,
                                 env={**os.environ, "RUNNER_TEMP": tmp, "GITHUB_ENV": str(env_file)})
            self.assertNotEqual(bad.returncode, 0)
            self.assertFalse(env_file.exists())
            subprocess.run(["bash", str(STAGE), git("rev-parse", "HEAD")], cwd=repo, check=True,
                           env={**os.environ, "RUNNER_TEMP": tmp, "GITHUB_ENV": str(env_file)}, umask=0o077)
            dest = Path(env_file.read_text().strip().split("=", 1)[1])
            self.assertEqual(dest.stat().st_mode & 0o777, 0o700)
            self.assertEqual({str(f.relative_to(dest)) for f in dest.rglob("*") if f.is_file()},
                             keep)
            for capture in captures:
                self.assertEqual(git("show", f"HEAD:{capture}"), "fixture")
            self.assertEqual((dest / config).read_text(), "fixture")
            for name, mode in [(config, 0o644), ("run", 0o755), ("packages", 0o755),
                               ("packages/database", 0o755)]:
                self.assertEqual(oct((dest / name).stat().st_mode & 0o777), oct(mode), name)


if __name__ == "__main__":
    unittest.main()
