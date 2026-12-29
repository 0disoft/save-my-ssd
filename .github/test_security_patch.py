import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import security_patch as release


class PatchTests(unittest.TestCase):
    fix = "a" * 40

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(folder.name)
        Path("package.json").write_text('{"version":"1.2.9"}')
        Path("package-lock.json").write_text('{"version":"1.2.9","packages":{"":{"version":"1.2.9"},"child":{"version":"1.2.9"}}}')
        Path("PRIVACY.md").write_text("v1.2.9 · 2026-01-01\n", encoding="utf-8")
        Path("README.md").write_text("v1.2.9")
        Path("CHANGELOG.md").write_text("## 1.2.9\n")
        Path("RELEASE.md").write_text("save-my-ssd-1.2.9")

    def test_patch_and_lock(self):
        release.bump("1.2.10", self.fix, "2026-02-01")
        lock = json.loads(Path("package-lock.json").read_text())
        self.assertEqual(lock["version"], "1.2.10")
        self.assertEqual(lock["packages"][""]["version"], "1.2.10")
        self.assertEqual(lock["packages"]["child"]["version"], "1.2.9")
        with self.assertRaises(ValueError):
            release.bump("1.2.10", self.fix, "2026-02-01")

    def test_already_published_does_not_push(self):
        with patch.object(release, "ancestor", return_value=True), patch.object(
                release, "cmd", return_value="v1.2.9") as cmd, patch.dict(os.environ, VERSION="1.2.9"):
            release.publish(self.fix, "2026-02-01")
            self.assertEqual([c.args[:2] for c in cmd.call_args_list], [("gh", "release"), ("gh", "workflow")])

    def test_unpublished_tag_requires_matching_fix_and_head(self):
        with patch.object(release, "ancestor", side_effect=lambda a,b: b != "v1.2.8"), patch.object(
                release, "cmd", side_effect=["v1.2.8", "same", "same", "Security patch v1.2.9 for " + self.fix]):
            self.assertEqual(release.plan(self.fix), ("resume", "1.2.9"))
        with patch.object(release, "ancestor", side_effect=lambda a,b: b != "v1.2.8"), patch.object(
                release, "cmd", side_effect=["v1.2.8", "tag", "changed"]):
            with self.assertRaises(ValueError):
                release.plan(self.fix)

    def test_wrong_sha_or_archive_fails_closed(self):
        with self.assertRaises(ValueError):
            release.plan("main")
        Path("verified").mkdir()
        Path("verified/distribution.json").write_text('{"release":"save-my-ssd-1.2.9","sha256":{}}')
        with self.assertRaises(ValueError):
            release.assets("1.2.9")


if __name__ == "__main__":
    unittest.main()
