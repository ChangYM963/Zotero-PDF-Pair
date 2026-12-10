import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("managed_manifest", ROOT / "scripts/update-managed-manifest.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ManifestUpgradeTests(unittest.TestCase):
    def test_skipping_an_intermediate_release_still_allows_new_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            managed = root / "managed"
            server = managed / "server"
            server.mkdir(parents=True)
            (managed / "release-files.json").write_text("[]", encoding="utf-8")
            bootstrap = server / "managed_bootstrap.py"
            bootstrap.write_text("# version one\n", encoding="utf-8")
            old = root / "1.0.0.xpi"
            with zipfile.ZipFile(old, "w") as archive:
                archive.writestr("managed/server/existing.py", "# old\n")
            with patch.object(module, "MANAGED", managed):
                with patch("sys.argv", ["manifest", "--previous-xpi", str(old)]), contextlib.redirect_stdout(io.StringIO()):
                    module.main()
                first = json.loads((managed / "release-files.json").read_text())
                self.assertTrue(first[0]["create"])
                old_data = bootstrap.read_bytes()
                intermediate = root / "1.0.1.xpi"
                with zipfile.ZipFile(intermediate, "w") as archive:
                    archive.writestr("managed/server/managed_bootstrap.py", old_data)
                bootstrap.write_text("# version two\n", encoding="utf-8")
                with patch("sys.argv", ["manifest", "--previous-xpi", str(intermediate)]), contextlib.redirect_stdout(io.StringIO()):
                    module.main()
                second = json.loads((managed / "release-files.json").read_text())[0]
                self.assertTrue(second["create"])
                self.assertIn(hashlib.sha256(old_data).hexdigest(), second["previous"])
                self.assertEqual(second["sha256"], hashlib.sha256(bootstrap.read_bytes()).hexdigest())


if __name__ == "__main__":
    unittest.main()
