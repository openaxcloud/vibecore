"""Local Docker regression for the E2E setup. Requires PyYAML and the Compose images."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import urllib.request

import yaml


root = Path(__file__).resolve().parents[2]
action = yaml.safe_load((root / ".github/actions/preparer-pile-e2e/action.yml").read_text())
jobs = yaml.safe_load((root / ".github/workflows/e2e.yml").read_text())["jobs"]
start = next(s["run"] for s in action["runs"]["steps"] if s.get("name") == "Start local dependencies")
cleanup = [next(s["run"] for s in jobs[j]["steps"] if s.get("name") == "Remove local dependencies")
           for j in ("e2e", "canari-ios")]
assert cleanup[0] == cleanup[1]

audit = yaml.safe_load((root / ".github/workflows/i18n-live-audit.yml").read_text())["jobs"]["live-audit"]
assert next(step["run"] for step in audit["steps"] if step.get("name") == "Remove local dependencies") == cleanup[0]
assert set(audit["strategy"]["matrix"]["project"]) == {"desktop-1440", "desktop-1024", "tablet-768", "mobile-390"}
assert next(step["run"] for step in audit["steps"] if step.get("name") == "Start local dependencies").strip() == start.strip()
assert not {"POSTGRES_PORT", "REDIS_PORT", "DATABASE_URL", "REDIS_URL"}.intersection(audit["env"])

with tempfile.TemporaryDirectory() as tmp, socket.socket() as sentinel:
    sentinel.bind(("127.0.0.1", 55432))
    sentinel.listen()
    script = Path(".github/scripts/start-local-e2e-dependencies.sh")
    (Path(tmp) / script.parent).mkdir(parents=True)
    shutil.copy(root / script, Path(tmp) / script)
    shutil.copy(root / "docker-compose.dev.yml", tmp)
    env_file = Path(tmp, "github-env")
    env = dict(os.environ, GITHUB_ENV=str(env_file))
    try:
        subprocess.run(["bash", "-eo", "pipefail", "-c", start], cwd=tmp, env=env, check=True)
        ports = dict(line.split("=", 1) for line in env_file.read_text().splitlines())
        assert ports["DATABASE_URL"] == f'postgresql://vibecore:vibecore@127.0.0.1:{ports["POSTGRES_PORT"]}/vibecore'
        assert ports["REDIS_URL"] == f'redis://127.0.0.1:{ports["REDIS_PORT"]}'
        for name in ("POSTGRES_PORT", "REDIS_PORT", "SMTP_PORT", "MAILPIT_UI_PORT"):
            assert int(ports[name]) != 55432
        with socket.create_connection(("127.0.0.1", int(ports["REDIS_PORT"])), timeout=5) as redis:
            redis.sendall(b"*1\r\n$4\r\nPING\r\n")
            assert redis.makefile("rb").readline() == b"+PONG\r\n"
        with socket.create_connection(("127.0.0.1", int(ports["SMTP_PORT"])), timeout=5) as smtp:
            assert smtp.recv(128).startswith(b"220")
        with urllib.request.urlopen(f'http://127.0.0.1:{ports["MAILPIT_UI_PORT"]}/api/v1/info', timeout=5) as ui:
            assert ui.status == 200
        subprocess.run(["docker", "run", "--rm", "--network", "host", "pgvector/pgvector:pg16",
                        "psql", ports["DATABASE_URL"], "-Atc", "SELECT 1"], check=True)
    finally:
        if env_file.exists():
            project = dict(line.split("=", 1) for line in env_file.read_text().splitlines())["E2E_COMPOSE_PROJECT"]
            subprocess.run(["bash", "-ec", cleanup[0]], env=dict(env, E2E_COMPOSE_PROJECT=project), cwd=tmp, check=True)
            for resource in ("container", "volume", "network"):
                args = ["docker", resource, "ls", "-q"]
                if resource == "container":
                    args.append("--all")
                assert not subprocess.check_output(args + ["--filter", f"label=com.docker.compose.project={project}"]).strip()
    with socket.create_connection(sentinel.getsockname(), timeout=5):
        pass
