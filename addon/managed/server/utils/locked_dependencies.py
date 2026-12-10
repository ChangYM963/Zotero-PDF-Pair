"""Pinned, hash-checked package installation shared by all managed entry points.

This module deliberately depends only on the Python standard library so the
launcher can use it before any third-party package has been installed.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlsplit


PYTHON_VERSION = "3.12.13"
PYPI_INDEX = "https://pypi.org/simple"
SERVER_ROOT = Path(__file__).resolve().parent.parent
LOCK_NAMES = {
    "server": "requirements-server.lock",
    "pdf2zh_next": "requirements-next.lock",
    "pdf2zh": "requirements-legacy.lock",
}
_PIN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\[[A-Za-z0-9_,.-]+\])?==[A-Za-z0-9_.+!-]+(?:\s*;\s*[^\r\n]+)?$")
_HASH = re.compile(r"--hash=sha256:([a-fA-F0-9]{64})(?=\s|$)")


def lock_path(engine: str) -> Path:
    try:
        return SERVER_ROOT / LOCK_NAMES[engine]
    except KeyError as exc:
        raise ValueError("Unknown managed dependency set") from exc


def read_lock(path: Path) -> list[str]:
    """Accept only exact pins and SHA256 hashes, never installer options/URLs."""
    raw = path.read_text(encoding="utf-8")
    lines = []
    pending = ""
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        # Generated explanatory comments are not part of the requirement.
        line = line.split(" #", 1)[0].rstrip()
        continuation = line.endswith("\\")
        pending += " " + (line[:-1].rstrip() if continuation else line)
        if not continuation:
            lines.append(pending.strip())
            pending = ""
    if pending:
        raise ValueError("Incomplete dependency lock line")
    requirements = []
    names = set()
    for line in lines:
        hashes = _HASH.findall(line)
        requirement = _HASH.sub("", line).strip()
        if not hashes or not _PIN.fullmatch(requirement) or "--" in requirement:
            raise ValueError("Dependency lock must contain only exact pins and SHA256 hashes")
        name = re.split(r"[=\[]", requirement, 1)[0].lower().replace("_", "-").replace(".", "-")
        if name in names:
            raise ValueError("Duplicate package in platform-specific dependency lock")
        names.add(name)
        requirements.append(requirement)
    if not requirements:
        raise ValueError("Empty dependency lock")
    return requirements


def lock_digest(path: Path) -> str:
    read_lock(path)
    return hashlib.sha256(path.read_bytes()).hexdigest()


def package_env(source=None) -> dict[str, str]:
    """Ignore ambient installer/index configuration; keep ordinary proxy setup."""
    env = dict(os.environ if source is None else source)
    for key in list(env):
        upper = key.upper()
        if upper.startswith(("UV_", "PIP_")) or upper in {
            "PYTHONHOME", "PYTHONPATH", "PYTHONNOUSERSITE", "VIRTUAL_ENV", "CONDA_PREFIX",
        }:
            env.pop(key, None)
    env.update({
        "PYTHONNOUSERSITE": "1", "PYTHONIOENCODING": "utf-8",
        "UV_HTTP_CONNECT_TIMEOUT": "10", "UV_HTTP_TIMEOUT": "120",
        "UV_HTTP_RETRIES": "5", "UV_KEYRING_PROVIDER": "disabled",
    })
    return env


def subprocess_options() -> dict:
    return {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}


def require_python(python: Path) -> None:
    result = subprocess.run(
        [str(python), "-I", "-c", "import sys; print('.'.join(map(str,sys.version_info[:3])))"],
        capture_output=True, text=True, timeout=30, env=package_env(),
        **subprocess_options(),
    )
    if result.returncode != 0 or result.stdout.strip() != PYTHON_VERSION:
        raise RuntimeError("Locked installation requires Python " + PYTHON_VERSION + "; existing environment preserved")


def safe_index(value: str | None) -> str:
    value = value or PYPI_INDEX
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username
            or parsed.password or parsed.query or parsed.fragment):
        raise ValueError("Package index must be an HTTPS URL without credentials")
    return value.rstrip("/")


def install_command(uv: str, python: Path, lock: Path, *, index=None,
                    dry_run=False, reinstall=False) -> list[str]:
    read_lock(lock)
    command = [str(uv), "--no-config", "pip", "install", "--require-hashes",
               "--only-binary", ":all:", "--no-deps", "--index-url", safe_index(index),
               "--python", str(python), "-r", str(lock)]
    if dry_run:
        command.append("--dry-run")
    elif reinstall:
        command.append("--reinstall")
    return command


def installed_matches(python: Path, lock: Path, *, exact_python=False) -> bool:
    """Check local metadata only. This does not authenticate an old installation."""
    requirements = read_lock(lock)
    code = (
        "import json,sys; from importlib.metadata import version; "
        "from packaging.requirements import Requirement; "
        "data=json.loads(sys.argv[1]); "
        "assert not data['python'] or '.'.join(map(str,sys.version_info[:3]))==data['python']; "
        "\nfor raw in data['requirements']:\n"
        " req=Requirement(raw)\n"
        " if req.marker is None or req.marker.evaluate():\n"
        "  assert req.specifier.contains(version(req.name)), req.name\n"
    )
    try:
        result = subprocess.run(
            [str(python), "-I", "-c", code,
             json.dumps({"requirements": requirements, "python": PYTHON_VERSION if exact_python else None})],
            capture_output=True, text=True, timeout=90, env=package_env(),
            **subprocess_options(),
        )
        return result.returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def check_dependencies(uv: str, python: Path) -> bool:
    result = subprocess.run(
        [str(uv), "--no-config", "pip", "check", "--python", str(python)],
        capture_output=True, text=True, timeout=90, env=package_env(),
        **subprocess_options(),
    )
    return result.returncode == 0
