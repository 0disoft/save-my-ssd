"""Contract checks for the privileged workflow. No network or GitHub token needed."""
import os
import unittest
from unittest.mock import patch

import merge_security as gate


class MergeTests(unittest.TestCase):
    def setUp(self):
        self.write = []
        repo = {"id": 1, "full_name": "owner/repo"}
        author = {"id": 49699333}
        branch = "dependabot/npm_and_yarn/npm-security-abc"
        self.run_data = dict(path=".github/workflows/dependency-check.yml", event="pull_request",
                             conclusion="success", head_sha="tested", head_branch=branch,
                             pull_requests=[{"number": 2}])
        self.pr = dict(state="open", draft=False, user=author, commits=1, changed_files=1,
                       head=dict(ref=branch, sha="tested", repo=repo),
                       base=dict(ref="main", sha="base", repo=repo))
        self.commit = dict(author=author, commit={"verification": {"verified": True}})
        self.file = dict(status="modified", filename="package-lock.json")
        self.compare = {"status": "ahead"}

    def api(self, path, *args):
        if path == "pulls/2/merge":
            self.write.append(args)
            return {"merged": True, "sha": "merged"}
        return {
            "actions/runs/1": self.run_data, "pulls/2": self.pr,
            "pulls/2/files": [self.file], "pulls/2/commits?per_page=100": [self.commit],
            "compare/base...tested": self.compare,
        }[path]

    def decide(self):
        with patch.dict(os.environ, GITHUB_REPOSITORY="owner/repo", GITHUB_OUTPUT=""), patch.object(gate, "api", self.api):
            gate.merge(1)

    def test_only_verified_head_is_merged(self):
        for prefix, filename in [("npm_and_yarn", "package-lock.json"),
                                 ("go_modules", "tools/desktop/go.mod")]:
            self.write.clear()
            self.run_data["head_branch"] = self.pr["head"]["ref"] = f"dependabot/{prefix}/security"
            self.file["filename"] = filename
            self.decide()
            self.assertEqual(self.write, [("--method", "PUT", "-f", "sha=tested", "-f", "merge_method=squash")])

    def test_no_writes_on_untrusted_failed_or_stale_inputs(self):
        for target, change in [
            (self.run_data, dict(conclusion="failure")), (self.run_data, dict(conclusion="cancelled")),
            (self.run_data, dict(path="unrelated.yml")), (self.run_data, dict(pull_requests=[])),
            (self.pr, dict(user={"id": 2})), (self.pr, dict(draft=True)),
            (self.pr["head"], dict(sha="new")), (self.pr["head"], dict(repo={"id": 3})),
            (self.pr["base"], dict(ref="other")), (self.pr, dict(commits=2)),
            (self.file, dict(filename=".github/workflows/firefox-sign.yml")),
            (self.file, dict(status="renamed")), (self.commit, dict(author={"id": 2})),
            (self.commit["commit"], dict(verification={"verified": False})),
            (self.compare, dict(status="diverged")),
        ]:
            with self.subTest(change=change), patch.dict(target, change):
                self.decide()
                self.assertEqual(self.write, [])


if __name__ == "__main__":
    unittest.main()
