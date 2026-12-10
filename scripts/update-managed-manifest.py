"""Record known release bytes for safe, resumable managed-resource upgrades."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parents[1]
MANAGED = ROOT / "addon" / "managed"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous-xpi", required=True, type=Path)
    args = parser.parse_args()
    prior = {entry["path"]: entry for entry in json.loads(
        (MANAGED / "release-files.json").read_text(encoding="utf-8"))}
    paths = sorted(p for p in (MANAGED / "server").rglob("*")
                   if p.is_file() and "__pycache__" not in p.parts and p.suffix != ".pyc")
    entries = []
    with zipfile.ZipFile(args.previous_xpi) as old:
        for path in paths:
            rel = path.relative_to(MANAGED / "server").as_posix()
            current = hashlib.sha256(path.read_bytes()).hexdigest()
            name = "managed/server/" + rel
            exists = name in old.namelist()
            previous_hash = hashlib.sha256(old.read(name)).hexdigest() if exists else None
            inherited = prior.get(rel, {})
            if exists and current == previous_hash and not inherited:
                continue
            # A refresh uses UTF-8, so only text resources can enter this list.
            path.read_bytes().decode("utf-8")
            previous = set(inherited.get("previous", []))
            if previous_hash:
                previous.add(previous_hash)
            previous.discard(current)
            entry = {"path": rel, "previous": sorted(previous), "sha256": current}
            if not exists or inherited.get("create") is True:
                entry["create"] = True
            entries.append(entry)
    (MANAGED / "release-files.json").write_bytes((json.dumps(entries, indent=2) + "\n").encode("utf-8"))
    (MANAGED / "server-files.json").write_bytes((json.dumps([
        p.relative_to(MANAGED / "server").as_posix() for p in paths
    ], indent=2) + "\n").encode("utf-8"))
    print(f"Recorded {len(paths)} extraction resources and {len(entries)} upgrade resources.")


if __name__ == "__main__":
    main()
