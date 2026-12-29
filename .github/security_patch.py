"""Prepare and publish a verified security patch from the default branch."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile

FILES = ("package.json", "package-lock.json", "README.md", "PRIVACY.md", "RELEASE.md", "CHANGELOG.md")


def cmd(*args):
    return subprocess.check_output(args, encoding="utf-8").strip()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def ancestor(commit, ref):
    return subprocess.run(["git", "merge-base", "--is-ancestor", commit, ref], check=False).returncode == 0


def plan(fix):
    require(re.fullmatch("[0-9a-f]{40}", fix) and ancestor(fix, "HEAD"), "Expected a commit on main")
    old = json.loads(Path("package.json").read_text())["version"]
    require(re.fullmatch(r"\d+\.\d+\.\d+", old), "Expected stable version")
    tag = "v" + old
    latest = cmd("gh", "release", "view", "--json", "tagName", "--jq", ".tagName")
    require(re.fullmatch(r"v\d+\.\d+\.\d+", latest), "Unexpected release tag")
    if ancestor(fix, latest):
        return "covered", latest[1:]
    require(ancestor(tag, "HEAD") and ancestor(latest, tag), "Release history diverged")
    if latest != tag:
        require(cmd("git", "rev-parse", tag) == cmd("git", "rev-parse", "HEAD")
                and cmd("git", "log", "-1", "--format=%s") == f"Security patch {tag} for {fix}",
                "Finish pending release first")
        return "resume", old
    prefix, patch = old.rsplit(".", 1)
    return "new", f"{prefix}.{int(patch) + 1}"


def bump(version, fix, date):
    old = json.loads(Path("package.json").read_text())["version"]
    prefix, patch = old.rsplit(".", 1)
    require(version == f"{prefix}.{int(patch)+1}", "Not the next patch")
    require(re.fullmatch("[0-9a-f]{40}", fix) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", date), "Invalid input")
    for name in FILES:
        p = Path(name)
        text = p.read_text(encoding="utf-8")
        if name == "CHANGELOG.md":
            header = f"## {old}\n"
            require(header in text, "Missing changelog heading")
            updated = text.replace(header, f"## {version}\n\n- 의존성 보안 업데이트 (`{fix[:12]}`).\n\n{header}", 1)
        elif name == "PRIVACY.md":
            updated = re.sub(rf"^v{re.escape(old)} · \d{{4}}-\d{{2}}-\d{{2}}$", f"v{version} · {date}", text, flags=re.M)
        elif name.endswith(".json"):
            data = json.loads(text)
            require(data["version"] == old, "Version mismatch")
            data["version"] = version
            if name == "package-lock.json":
                require(data["packages"][""]["version"] == old, "Lockfile version mismatch")
                data["packages"][""]["version"] = version
            updated = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        else:
            updated = text.replace("v" + old, "v" + version) if name == "README.md" else text.replace(
                "save-my-ssd-" + old, "save-my-ssd-" + version)
        require(updated != text, f"Version not found in {name}")
        p.write_bytes(updated.encode())


def assets(version):
    base = "save-my-ssd-" + version
    folder = Path("verified")
    dist = folder / "distribution.json"
    report = json.loads(dist.read_text())
    names = {f"{base}-{suffix}.zip" for suffix in ("chrome", "firefox", "sources", "windows")}
    require(report["release"] == base and set(report["sha256"]) == names, "Wrong archive set")
    for name, digest in report["sha256"].items():
        require(hashlib.sha256((folder / name).read_bytes()).hexdigest() == digest, name)
    with ZipFile(folder / f"{base}-sources.zip") as source:
        for name in FILES:
            require(source.read(name).replace(b"\r\n", b"\n") == Path(name).read_bytes().replace(b"\r\n", b"\n"), name)
    return [dist, folder / f"{base}-sha256.txt", *(folder / name for name in sorted(names))]


def publish(fix, date):
    mode, version = plan(fix)
    tag = "v" + version
    require(version == os.environ["VERSION"], "Release plan changed")
    if mode != "covered":
        if mode == "new":
            bump(version, fix, date)
        files = assets(version)
        if mode == "new":
            cmd("git", "add", "--", *FILES)
            cmd("git", "-c", "user.name=github-actions[bot]", "-c",
                "user.email=41898282+github-actions[bot]@users.noreply.github.com",
                "commit", "-m", f"Security patch {tag} for {fix}")
            cmd("git", "tag", tag)
            cmd("git", "push", "--atomic", "origin", "HEAD:refs/heads/main", "refs/tags/" + tag)
        drafts = json.loads(cmd("gh", "release", "list", "--json", "tagName,isDraft"))
        if not any(d["tagName"] == tag and d["isDraft"] for d in drafts):
            cmd("gh", "release", "create", tag, "--verify-tag", "--draft", "--title",
                "Save My SSD " + tag, "--notes", f"의존성 보안 업데이트 · {fix}")
        cmd("gh", "release", "upload", tag, "--clobber", *files)
        uploaded = json.loads(cmd("gh", "release", "view", tag, "--json", "assets"))["assets"]
        require({a["name"]: a["digest"] for a in uploaded} ==
                {p.name: "sha256:" + hashlib.sha256(p.read_bytes()).hexdigest() for p in files},
                "Draft assets differ")
        cmd("gh", "release", "edit", tag, "--draft=false", "--latest")
    # Releases created with GITHUB_TOKEN do not trigger the release event.
    cmd("gh", "workflow", "run", "firefox-sign.yml", "--ref", "main",
        "-f", "tag=" + tag, "-f", "verify_only=false")
    print(f"{tag}: {mode}; dispatched signing and distribution")


if __name__ == "__main__":
    fix = os.environ["FIX_SHA"]
    date = cmd("git", "show", "-s", "--format=%cs", "HEAD")
    if sys.argv[1] == "prepare":
        mode, version = plan(fix)
        if mode == "new":
            bump(version, fix, date)
        print(mode, version)
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print(f"mode={mode}\nversion={version}", file=out)
    elif sys.argv[1] == "publish":
        publish(fix, date)
