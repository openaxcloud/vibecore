import tempfile
import unittest
from pathlib import Path
from shutil import copytree
from inspect_zip_replacement import inspect


class ReplacementInspection(unittest.TestCase):
    def test_each_move_against_independent_references(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            before, after, active, txn = [root / name for name in ("before", "after", "active", "txn")]
            before.mkdir()
            after.mkdir()
            (before / "same-name").write_bytes(b"old")
            (before / "obsolete").write_bytes(b"removed")
            (after / "same-name").write_bytes(b"new")
            (after / "image").write_bytes(bytes([0, 255]))
            copytree(before, active)
            old, new = txn / "old", txn / "new"
            old.mkdir(parents=True)
            copytree(after, new)

            def check(active_old, active_new, backup_old, staged_new):
                result = inspect(active, txn, before, after)
                self.assertEqual([result["active"]["before"], result["active"]["after"],
                                  result["backup"]["before"], result["staged"]["after"]],
                                 [active_old, active_new, backup_old, staged_new])

            check("complete", "different", "different", "complete")
            (active / "same-name").rename(old / "same-name")
            check("different", "different", "different", "complete")
            (active / "obsolete").rename(old / "obsolete")
            check("different", "different", "complete", "complete")
            (new / "image").rename(active / "image")
            check("different", "different", "complete", "different")
            (new / "same-name").rename(active / "same-name")
            check("different", "complete", "complete", "different")
            (active / "image").write_bytes(bytes([0, 254]))
            self.assertEqual(inspect(active, txn, before, after)["active"]["after"], "different")
            self.assertEqual(inspect(active, txn, before, root / "missing")["active"]["after"], "unknown")


if __name__ == "__main__":
    unittest.main()
