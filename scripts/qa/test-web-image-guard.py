"""Exercise the release entry point with a local Docker double and the actual Node CLI."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
DRIVER = ROOT / "scripts/verify-web-image.sh"
SOURCE = Path("scripts/verifier-mode-runtime-bundle.mjs")
DOCKER = r'''#!/usr/bin/env bash
set -eu
guard=/tmp/verifier-mode-runtime-bundle.mjs
id=sha256:$(printf '%064d' 1)
case "$1" in
  image) [[ "$*" == 'image inspect --format {{.Id}} fixture:web' ]]; echo "$id" ;;
  create) [[ "$*" == "create --network none --entrypoint node $id $guard /app/build/client" ]]; echo owned ;;
  cp)
    if [[ "$2" == "owned:$guard" ]]; then
      cp "$LAB/verifier-mode-runtime-bundle.mjs" "$3"
      if [[ "$MODE" == corrupt ]]; then echo '#' >> "$3"; fi
    else
      [[ "$2" == */guard.mjs && "$3" == "owned:$guard" ]]
      # docker cp creates a root-owned file. USER node needs other-read permission.
      python3 -c 'import os, sys; sys.exit(0 if os.stat(sys.argv[1]).st_mode & 0o004 else "EACCES: guard unreadable by USER node")' "$2"
      cp -p "$2" "$LAB/verifier-mode-runtime-bundle.mjs"
    fi ;;
  start)
    [[ "$*" == 'start -a owned' ]]; touch "$LAB/started"
    if [[ "$MODE" == silent ]]; then exit 0; fi
    code=0
    node "$LAB/verifier-mode-runtime-bundle.mjs" "$LAB/build/client" || code=$?
    echo "$code" > "$LAB/code"
    if [[ "$MODE" == client-error ]]; then exit 42; fi ;;
  inspect)
    [[ "$*" == 'inspect --format {{.State.Status}} {{.State.ExitCode}} owned' ]]
    if [[ "$MODE" == running ]]; then echo 'running 0'; else echo "exited $(cat "$LAB/code")"; fi ;;
  rm) [[ "$*" == 'rm -fv owned' ]]; touch "$LAB/cleaned" ;;
  *) exit 99 ;;
esac
'''


class WebImageGuard(unittest.TestCase):
    def test_release_entry(self):
        for mode, expected in [
            ("good", 0), ("wrong", 1), ("empty", 1), ("missing", 1),
            ("corrupt", 1), ("silent", 1), ("running", 1), ("client-error", 42),
            ("missing-source", 1),
        ]:
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory:
                lab = Path(directory)
                (lab / SOURCE).parent.mkdir()
                if mode != "missing-source":
                    (lab / SOURCE).write_bytes((ROOT / SOURCE).read_bytes())
                    (lab / SOURCE).chmod(0o600)  # staging umask 077
                client = lab / "build/client"
                if mode != "missing":
                    client.mkdir(parents=True)
                    if mode != "empty":
                        (client / "test.js").write_text(
                            'return"webcontainer"' if mode == "wrong" else 'VITE_RUNTIME_MODE:"remote-kubernetes"'
                        )
                (lab / "code").write_text("0")
                (lab / "docker").write_text(DOCKER)
                (lab / "docker").chmod(0o755)
                result = subprocess.run(
                    ["bash", str(DRIVER), "fixture:web"], cwd=lab, capture_output=True, text=True,
                    env={**os.environ, "PATH": directory + ":" + os.environ["PATH"], "LAB": directory, "MODE": mode},
                )
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertEqual((lab / "cleaned").exists(), mode != "missing-source")
                self.assertEqual((lab / "started").exists(), mode not in ("missing-source", "corrupt"))
                if mode != "missing-source":
                    self.assertEqual((lab / SOURCE).stat().st_mode & 0o777, 0o600)
                if mode == "good":
                    self.assertIn("✅ bundle en mode remote-kubernetes", result.stdout)
                if mode in ("wrong", "empty"):
                    self.assertIn("BUNDLE REFUSÉ", result.stderr)


if __name__ == "__main__":
    unittest.main()
