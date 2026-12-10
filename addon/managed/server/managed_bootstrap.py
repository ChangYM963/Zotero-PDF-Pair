"""Prepare a hash-locked server environment, then run the local idle service."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from utils.locked_dependencies import (
    PYTHON_VERSION, SERVER_ROOT, check_dependencies, install_command,
    installed_matches, lock_digest, lock_path, package_env, require_python, subprocess_options,
)


def _check_local_path(path: Path) -> None:
    # Never follow a redirected managed environment or its parent directories.
    for part in (path, *path.parents):
        if part.is_symlink() or (hasattr(part, "is_junction") and part.is_junction()):
            raise RuntimeError("Managed server path contains a link; existing files were preserved")


@contextmanager
def _exclusive_setup(path: Path):
    _check_local_path(path)
    with path.open("a+b") as handle:
        handle.seek(0, 2)
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        deadline = time.monotonic() + 1200
        while True:
            try:
                handle.seek(0)
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("Timed out waiting for managed server setup")
                time.sleep(0.25)
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def prepare_server(uv: str) -> Path:
    lock = lock_path("server")
    digest = lock_digest(lock)
    env_dir = SERVER_ROOT / "zotero-pdf-pair-server-venv"
    python = env_dir / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    marker = env_dir / ".pdf-pair-lock.json"
    _check_local_path(env_dir)
    with _exclusive_setup(SERVER_ROOT / ".pdf-pair-server-setup.lock"):
        _check_local_path(python)
        _check_local_path(marker)
        state = {}
        try:
            state = json.loads(marker.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
        if not isinstance(state, dict):
            state = {}
        if (state.get("sha256") == digest and python.is_file()
                and installed_matches(python, lock, exact_python=True)):
            return python
        if not python.is_file():
            if env_dir.exists():
                raise RuntimeError("Managed server environment is incomplete; preserved for inspection")
            subprocess.run(
                [uv, "--no-config", "venv", str(env_dir), "--python", PYTHON_VERSION],
                cwd=SERVER_ROOT, check=True, timeout=1200, env=package_env(),
                **subprocess_options(),
            )
        # A changed lock or unverified environment must re-check downloaded
        # distributions, even if matching package metadata happens to exist.
        require_python(python)
        subprocess.run(
            install_command(uv, python, lock, reinstall=True), cwd=SERVER_ROOT,
            check=True, timeout=1200, env=package_env(), **subprocess_options(),
        )
        if not installed_matches(python, lock, exact_python=True) or not check_dependencies(uv, python):
            raise RuntimeError("Hash-locked server environment failed validation")
        temporary = marker.with_suffix(".tmp")
        _check_local_path(temporary)
        temporary.write_text(json.dumps({"sha256": digest, "python": PYTHON_VERSION}) + "\n", encoding="utf-8")
        temporary.replace(marker)
        return python


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--uv", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--idle", type=int, default=300)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or not 1 <= args.idle <= 86400:
        parser.error("invalid port/idle")
    uv = str(Path(args.uv).resolve(strict=True))
    python = prepare_server(uv)
    return subprocess.call(
        [str(python), "-I", "-u", str(SERVER_ROOT / "managed_main.py"),
         "--uv", uv, "--port", str(args.port), "--idle", str(args.idle)],
        cwd=SERVER_ROOT, env=package_env(), **subprocess_options(),
    )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        # Log no request payload, API key, package-manager output or user config.
        (SERVER_ROOT / "last-start-error.json").write_text(json.dumps({
            "type": type(exc).__name__, "code": getattr(exc, "errno", None),
            "at": int(time.time()),
        }), encoding="utf-8")
        raise
