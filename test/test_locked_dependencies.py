"""Run without Zotero or API access: python -m unittest discover -s test -p test_locked_dependencies.py"""
import importlib.metadata
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch, Mock
import zipfile

SERVER = Path(__file__).resolve().parents[1] / "addon/managed/server"
sys.path.insert(0, str(SERVER))
import managed_bootstrap as bootstrap
from utils import locked_dependencies as locked
from utils import environment_lifecycle as lifecycle
from utils import package_network
from utils import venv

PIN = "packaging==26.0 --hash=sha256:" + "1" * 64 + "\n"


class LockedDependenciesTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="pdf-pair-lock-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.lock = self.root / "requirements-server.lock"
        self.lock.write_text(PIN, encoding="utf-8")

    def test_all_release_locks_have_exact_pins_and_hashes(self):
        for kind in locked.LOCK_NAMES:
            with self.subTest(kind=kind):
                entries = locked.read_lock(locked.lock_path(kind))
                self.assertGreater(len(entries), 5)
                self.assertTrue(any(x.startswith("packaging==") for x in entries))

    def test_rejects_unlocked_or_injected_requirements_before_any_installer(self):
        for invalid in ["packaging\n", "packaging>=1 --hash=sha256:" + "1" * 64,
                        "packaging==1\n", "--extra-index-url https://example.org\n",
                        PIN + PIN, "packaging @ https://example.org/file.whl\n",
                        "packaging==1 --hash=sha256:nope\n"]:
            with self.subTest(invalid=invalid[:30]):
                self.lock.write_text(invalid, encoding="utf-8")
                with self.assertRaises(ValueError):
                    locked.install_command("uv", Path("python"), self.lock)

    def test_installer_requires_hashes_binary_no_deps_and_explicit_index(self):
        command = locked.install_command("uv", Path("python"), self.lock)
        for flag in ["--no-config", "--require-hashes", "--only-binary", "--no-deps", "-r"]:
            self.assertIn(flag, command)
        self.assertEqual(command[command.index("--only-binary") + 1], ":all:")
        self.assertEqual(command[command.index("--index-url") + 1], locked.PYPI_INDEX)
        self.assertNotIn("--extra-index-url", command)
        with self.assertRaises(ValueError):
            locked.install_command("uv", Path("python"), self.lock, index="http://example.org/simple")

    def test_ambient_package_config_cannot_change_index_or_disable_verification(self):
        env = locked.package_env({"UV_EXTRA_INDEX_URL": "bad", "UV_NO_VERIFY_HASHES": "1",
                                  "PIP_TRUSTED_HOST": "bad", "PYTHONPATH": "bad",
                                  "HTTPS_PROXY": "proxy", "PATH": "ordinary"})
        for key in ["UV_EXTRA_INDEX_URL", "UV_NO_VERIFY_HASHES", "PIP_TRUSTED_HOST", "PYTHONPATH"]:
            self.assertNotIn(key, env)
        self.assertEqual(env["HTTPS_PROXY"], "proxy")
        self.assertEqual(env["PATH"], "ordinary")

    def test_metadata_check_runs_offline_and_detects_wrong_version(self):
        version = importlib.metadata.version("packaging")
        self.lock.write_text(PIN.replace("26.0", version), encoding="utf-8")
        self.assertTrue(locked.installed_matches(Path(sys.executable), self.lock))
        self.lock.write_text(PIN.replace("26.0", "0.0.0"), encoding="utf-8")
        self.assertFalse(locked.installed_matches(Path(sys.executable), self.lock))

    def test_wrong_python_rejected_before_package_mutation(self):
        with patch.object(locked.subprocess, "run", return_value=Mock(returncode=0, stdout="3.11.9")):
            with self.assertRaisesRegex(RuntimeError, "preserved"):
                locked.require_python(Path("python"))

    @unittest.skipUnless(shutil.which("uv"), "uv is needed for the offline wheel verification check")
    def test_real_installer_rejects_wrong_wheel_hash_without_network(self):
        wheel = self.root / "pair_hash_probe-1.0.0-py3-none-any.whl"
        with zipfile.ZipFile(wheel, "w") as archive:
            archive.writestr("pair_hash_probe.py", "VALUE = 'local test only'\n")
            archive.writestr("pair_hash_probe-1.0.0.dist-info/METADATA", "Metadata-Version: 2.1\nName: pair-hash-probe\nVersion: 1.0.0\n")
            archive.writestr("pair_hash_probe-1.0.0.dist-info/WHEEL", "Wheel-Version: 1.0\nGenerator: test\nRoot-Is-Purelib: true\nTag: py3-none-any\n")
            archive.writestr("pair_hash_probe-1.0.0.dist-info/RECORD", "")
        target = self.root / "isolated-wheel-test"
        subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(target)], check=True,
                       capture_output=True, timeout=60, **locked.subprocess_options())
        python = target / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
        self.lock.write_text("pair-hash-probe==1.0.0 --hash=sha256:" + "0" * 64, encoding="utf-8")
        command = locked.install_command(shutil.which("uv"), python, self.lock)
        command += ["--offline", "--no-cache", "--no-index", "--find-links", str(self.root)]
        failed = subprocess.run(command, capture_output=True, text=True, timeout=60,
                                env=locked.package_env(), **locked.subprocess_options())
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("hash", failed.stderr.lower())
        self.lock.write_text("pair-hash-probe==1.0.0 --hash=sha256:" + hashlib.sha256(wheel.read_bytes()).hexdigest(), encoding="utf-8")
        passed = subprocess.run(command, capture_output=True, text=True, timeout=60,
                                env=locked.package_env(), **locked.subprocess_options())
        self.assertEqual(passed.returncode, 0, passed.stderr)
        check = subprocess.run([str(python), "-I", "-c", "from importlib.metadata import version; print(version('pair-hash-probe'))"],
                               capture_output=True, text=True, timeout=30, **locked.subprocess_options())
        self.assertEqual(check.stdout.strip(), "1.0.0")

    def bootstrap_context(self, *, marker=True, python=True):
        env = self.root / "zotero-pdf-pair-server-venv"
        interpreter = env / ("Scripts/python.exe" if sys.platform == "win32" else "bin/python")
        env.mkdir()
        (env / "user-sentinel").write_text("preserve me", encoding="utf-8")
        if python:
            interpreter.parent.mkdir()
            interpreter.write_bytes(b"test only")
        if marker:
            (env / ".pdf-pair-lock.json").write_text(json.dumps({"sha256": locked.lock_digest(self.lock)}), encoding="utf-8")
        for patcher in [patch.object(bootstrap, "SERVER_ROOT", self.root),
                        patch.object(bootstrap, "lock_path", return_value=self.lock)]:
            patcher.start()
            self.addCleanup(patcher.stop)
        return env, interpreter

    def test_warm_bootstrap_checks_metadata_without_installer_or_network(self):
        env, python = self.bootstrap_context()
        with patch.object(bootstrap, "installed_matches", return_value=True) as matches, \
             patch.object(bootstrap.subprocess, "run") as installer:
            self.assertEqual(bootstrap.prepare_server("uv"), python)
            matches.assert_called_once_with(python, self.lock, exact_python=True)
            installer.assert_not_called()
        self.assertEqual((env / "user-sentinel").read_text(), "preserve me")

    def test_failed_install_preserves_existing_environment_and_never_marks_success(self):
        env, _ = self.bootstrap_context(marker=False)
        with patch.object(bootstrap, "require_python"), \
             patch.object(bootstrap.subprocess, "run", side_effect=subprocess.CalledProcessError(1, ["uv"])), \
             patch.object(bootstrap, "check_dependencies") as check:
            with self.assertRaises(subprocess.CalledProcessError):
                bootstrap.prepare_server("uv")
            check.assert_not_called()
        self.assertFalse((env / ".pdf-pair-lock.json").exists())
        self.assertEqual((env / "user-sentinel").read_text(), "preserve me")

    def test_incomplete_existing_environment_is_not_deleted(self):
        env, _ = self.bootstrap_context(marker=False, python=False)
        with patch.object(bootstrap.subprocess, "run") as installer:
            with self.assertRaisesRegex(RuntimeError, "incomplete"):
                bootstrap.prepare_server("uv")
            installer.assert_not_called()
        self.assertEqual((env / "user-sentinel").read_text(), "preserve me")

    def test_changed_metadata_forces_verified_reinstall_and_marks_only_after_validation(self):
        env, _ = self.bootstrap_context()
        with patch.object(bootstrap, "installed_matches", side_effect=[False, True]), \
             patch.object(bootstrap, "require_python"), \
             patch.object(bootstrap, "check_dependencies", return_value=True), \
             patch.object(bootstrap.subprocess, "run") as installer:
            bootstrap.prepare_server("uv")
            command = installer.call_args.args[0]
            self.assertIn("--require-hashes", command)
            self.assertIn("--reinstall", command)
        self.assertEqual(json.loads((env / ".pdf-pair-lock.json").read_text())["sha256"], locked.lock_digest(self.lock))

    def test_bootstrap_failure_does_not_launch_service(self):
        with patch.object(sys, "argv", ["bootstrap", "--uv", sys.executable, "--port", "8890"]), \
             patch.object(bootstrap, "prepare_server", side_effect=RuntimeError("failed")), \
             patch.object(bootstrap.subprocess, "call") as server:
            with self.assertRaises(RuntimeError):
                bootstrap.main()
            server.assert_not_called()

    def test_engine_installs_ignore_user_package_override_and_require_bundled_lock(self):
        config = self.root / "venv.json"
        config.write_text(json.dumps({"pdf2zh_next": {"uv": {"packages": ["untrusted-package"]}}}), encoding="utf-8")
        version, requirements = lifecycle.load_requirements("pdf2zh_next", "uv", config)
        self.assertEqual(version, locked.PYTHON_VERSION)
        self.assertNotIn("untrusted-package", requirements)
        for tool in ["uv", "conda"]:
            with self.subTest(tool=tool), patch.object(lifecycle.shutil, "which", return_value="uv"):
                command = lifecycle._build_install_command(tool, Path("python"), requirements, locked.PYPI_INDEX, dry_run=False)
                self.assertIn("--require-hashes", command)
                self.assertIn(str(locked.lock_path("pdf2zh_next")), command)
        with patch.object(lifecycle.shutil, "which", return_value="uv"):
            with self.assertRaises(ValueError):
                lifecycle._build_install_command("uv", Path("python"), ["untrusted-package"], locked.PYPI_INDEX, dry_run=False)

    def test_default_install_has_one_source_and_no_mirror_probes(self):
        with patch.object(lifecycle, "_resolver_preflight", return_value=True) as preflight:
            result = lifecycle.choose_install_sources("pdf2zh_next", "uv", Path("python"), [])
            self.assertEqual(result, [locked.PYPI_INDEX])
            self.assertEqual(preflight.call_args.args[-1], locked.PYPI_INDEX)
        self.assertEqual(package_network.DEFAULT_INDEXES, [("PyPI", locked.PYPI_INDEX)])

    def test_healthy_existing_engine_does_not_enforce_new_lock_or_install(self):
        manager = object.__new__(venv.VirtualEnvManager)
        manager.config_path = None
        with patch.object(venv, "load_environment_config", return_value={"pdf2zh_next": {"uv": {"packages": ["pdf2zh_next>=2.9.0"]}}}), \
             patch.object(venv, "load_requirements", side_effect=AssertionError("must not enforce new lock")), \
             patch.object(venv.subprocess, "run", return_value=Mock(returncode=0)), \
             patch.object(venv, "managed_runtime_health", return_value=(True, "")):
            self.assertTrue(manager._requirements_ok("pdf2zh_next", "uv", Path("python")))


if __name__ == "__main__":
    unittest.main()
