"""Regenerate Windows x64 / CPython 3.12 locks from the official PyPI index.

Existing lock versions remain constraints by default. To intentionally resolve
new indirect versions, pass --upgrade, review the diff and repeat runtime tests.
"""
import argparse
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upgrade", action="store_true")
    args = parser.parse_args()
    for name in ("server", "next", "legacy"):
        base = f"addon/managed/server/requirements-{name}"
        command = ["uv", "pip", "compile", base + ".in",
                   "--python-version", "3.12.13", "--python-platform", "x86_64-pc-windows-msvc",
                   "--generate-hashes", "--only-binary", ":all:", "--no-annotate", "--no-header",
                   "--output-file", base + ".lock", "--default-index", "https://pypi.org/simple",
                   "--no-config", "--quiet"]
        if not args.upgrade and (ROOT / (base + ".lock")).exists():
            command.extend(["--constraints", base + ".lock"])
        elif args.upgrade:
            command.append("--upgrade")
        subprocess.run(command, cwd=ROOT, check=True)
        print("Updated " + base + ".lock")


if __name__ == "__main__":
    main()
