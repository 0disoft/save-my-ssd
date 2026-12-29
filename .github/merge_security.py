"""Merge only a Dependabot security fix that still matches the green PR run."""
import json
import os
import subprocess

BASE = "main"
BOT = 49699333  # dependabot[bot]
FILES = {
    "dependabot/npm_and_yarn/": {"package.json", "package-lock.json"},
    "dependabot/go_modules/": {"tools/desktop/go.mod", "tools/desktop/go.sum"},
}


def api(path, *args):
    repo = os.environ["GITHUB_REPOSITORY"]
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/{path}", *args]))


def merge(run_id):
    run = api(f"actions/runs/{int(run_id)}")
    if (run["path"] != ".github/workflows/dependency-check.yml" or
            run["event"] != "pull_request" or run["conclusion"] != "success" or
            len(run["pull_requests"]) != 1):
        return "No successful verification for a unique PR"
    link = run["pull_requests"][0]
    path = f'pulls/{int(link["number"])}'
    pr = api(path)
    head, base = pr["head"], pr["base"]
    sha = run["head_sha"]
    if (pr["state"] != "open" or pr["draft"] or pr["user"]["id"] != BOT or
            base["ref"] != BASE or base["repo"]["full_name"] != os.environ["GITHUB_REPOSITORY"] or
            not head["repo"] or head["repo"]["id"] != base["repo"]["id"] or
            head["ref"] != run["head_branch"] or head["sha"] != sha):
        return "Not a current same-repository Dependabot PR"
    allowed = next((paths for prefix, paths in FILES.items() if head["ref"].startswith(prefix)), set())
    if not 0 < pr["changed_files"] <= len(allowed):
        return "Unexpected dependency change scope"
    files = api(f"{path}/files")
    if len(files) != pr["changed_files"] or any(
            f["status"] != "modified" or f["filename"] not in allowed for f in files):
        return "Non-manifest changes require review"
    commits = api(f"{path}/commits?per_page=100")
    if not commits or len(commits) != pr["commits"] or any(
            (c["author"] or {}).get("id") != BOT or not c["commit"]["verification"]["verified"]
            for c in commits):
        return "Unverified commit or additional author"
    # The run's linked PR can change after the run. Require the tested SHA to
    # include the current base, even if GitHub has refreshed the linked refs.
    if api(f"compare/{base['sha']}...{sha}")["status"] != "ahead":
        return "Base advanced; rebase and rerun verification"
    result = api(f"{path}/merge", "--method", "PUT", "-f", f"sha={sha}", "-f", "merge_method=squash")
    if not result["merged"]:
        raise RuntimeError(result["message"])
    if os.getenv("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print("fix_sha=" + result["sha"], file=out)
    return f"Merged verified security fix {result['sha']}"


if __name__ == "__main__":
    print(merge(os.environ["RUN_ID"]))
