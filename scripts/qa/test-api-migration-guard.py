"""Run the actual guard with Docker, UID and Prisma doubles, real sh, Node and sha256sum."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
DOCKER = r'''#!/bin/sh
set -eu
image=sha256:$(printf "%064d" 1)
if [ "$1" = image ]; then echo "$image"; exit; fi
case "$*" in
  "run --rm -i --pull=never --network none --user 1000:1000 --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,mode=1777 --entrypoint sh $image -ec "*) ;;
  *) exit 92 ;;
esac
[ "$MODE" != silent ] || exit 0
for arg do script=$arg; done
cd runtime
exec sh -ec "$script"
'''


class Guard(unittest.TestCase):
    def test_image(self):
        for mode in ("good", "config", "schema", "migration", "cli", "invalid", "silent", "no-verdict", "root",
                     "extra", "missing", "file-link", "dir-link", "root-link", "hidden", "unexpected",
                     "both-invalid", "fifo", "source-link", "renamed"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                src = root / "packages/database"
                db = root / "runtime/node_modules/@vibecore/database"
                for f in ("prisma.config.ts", "prisma/schema.prisma", "prisma/migrations/migration_lock.toml",
                          "prisma/migrations/001/migration.sql"):
                    for base in (src, db):
                        (base / f).parent.mkdir(parents=True, exist_ok=True)
                        (base / f).write_text("fixture")
                (db / "package.json").write_text("{}")
                cli = db / "node_modules/prisma/build/index.js"
                cli.parent.mkdir(parents=True)
                cli.write_text("""
require('fs').writeFileSync('cli-called', 'yes');
if (process.argv.slice(2).join(' ') !== 'validate --config ./prisma.config.ts' ||
    process.env.DATABASE_URL !== 'postgresql://localhost:1/offline_validation') process.exit(88);
if (process.env.MODE !== 'no-verdict') console.log('The schema is valid');
if (process.env.MODE === 'invalid') process.exit(1);
""")
                migrations = db / "prisma/migrations"
                folder = migrations / "001"
                sql = folder / "migration.sql"
                if mode == "extra":
                    (migrations / "999_fixture").mkdir()
                    (migrations / "999_fixture/migration.sql").write_text("fixture")
                if mode == "missing":
                    sql.unlink()
                if mode in ("file-link", "dir-link", "root-link", "source-link"):
                    target = {"file-link": sql, "dir-link": folder, "root-link": migrations,
                              "source-link": src / "prisma/migrations/001/migration.sql"}[mode]
                    target.rename(root / "same-bytes")
                    target.symlink_to(root / "same-bytes")
                if mode == "hidden":
                    (migrations / ".hidden").mkdir()
                if mode == "unexpected":
                    (folder / "untracked.sql").write_text("fixture")
                if mode == "both-invalid":
                    for base in (db, src):
                        (base / "prisma/migrations/001").rename(base / "prisma/migrations/invalid name")
                if mode == "fifo":
                    os.mkfifo(folder / "extra")
                if mode == "renamed":
                    folder.rename(migrations / "002")
                if mode == "config":
                    (db / "prisma.config.ts").unlink()
                if mode == "migration":
                    (db / "prisma/migrations/001/migration.sql").write_text("corrupt")
                if mode == "schema":
                    (db / "prisma/schema.prisma").unlink()
                if mode == "cli":
                    cli.unlink()
                for name, data in [("docker", DOCKER), ("id", "#!/bin/sh\necho " + ("0" if mode == "root" else "1000"))]:
                    (root / name).write_text(data)
                    (root / name).chmod(0o755)
                result = subprocess.run(["bash", ROOT / "scripts/verify-api-migrations.sh", "fixture:api"],
                                        cwd=root, timeout=15, capture_output=True, text=True,
                                        env={"PATH": tmp + ":" + os.environ["PATH"], "MODE": mode})
                self.assertEqual(result.returncode == 0, mode == "good", result.stderr)
                self.assertEqual((db / "cli-called").exists(), mode in ("good", "no-verdict", "invalid"))
                self.assertEqual(result.stdout.strip(), "API_MIGRATION_INPUTS_OK" if mode == "good" else "")


if __name__ == "__main__":
    unittest.main()
