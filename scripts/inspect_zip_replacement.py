"""Compare offline project trees with two independently trusted reference trees."""
import argparse
import hashlib
import json
import stat
from pathlib import Path


def inventory(root):
    result = {}
    if not stat.S_ISDIR(root.lstat().st_mode):
        raise ValueError("expected directory")

    def visit(directory):
        for path in directory.iterdir():
            if directory == root and path.name in {".git", ".vibecore-workspaces"}:
                continue
            mode = path.lstat().st_mode
            if stat.S_ISDIR(mode):
                visit(path)
            elif stat.S_ISREG(mode):
                digest = hashlib.sha256()
                with path.open("rb") as stream:
                    for chunk in iter(lambda: stream.read(65536), b""):
                        digest.update(chunk)
                result[path.relative_to(root).as_posix()] = digest.hexdigest()
            else:
                raise ValueError("unsupported entry type")
    visit(root)
    return result


def inspect(active, transaction, before, after):
    references = {}
    for name, path in (("before", before), ("after", after)):
        try:
            references[name] = inventory(path)
        except (OSError, ValueError):
            references[name] = None
    report = {}
    for name, path in (("active", active), ("backup", transaction / "old"), ("staged", transaction / "new")):
        try:
            observed = inventory(path)
        except (OSError, ValueError):
            observed = None
        report[name] = {
            version: ("unknown" if observed is None or expected is None
                      else "complete" if observed == expected else "different")
            for version, expected in references.items()
        }
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("active", "transaction", "before", "after"):
        parser.add_argument(arg, type=Path)
    print(json.dumps(inspect(**vars(parser.parse_args())), indent=2))
