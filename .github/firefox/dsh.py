"""Validate measured DSH artifacts without extracting or executing the TGZ."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import tarfile
import tempfile
import time

GUID = "save-my-ssd@save-my-ssd.local"


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_xpi(path, version):
    # A fresh profile with no developer signing overrides. Check Firefox's
    # own registration, not just the presence of META-INF files.
    with tempfile.TemporaryDirectory() as root:
        profile = Path(root)
        (profile / "extensions").mkdir()
        shutil.copyfile(path, profile / "extensions" / (GUID + ".xpi"))
        (profile / "user.js").write_text(
            'user_pref("extensions.autoDisableScopes", 0);\n'
            'user_pref("extensions.startupScanScopes", 15);\n'
            'user_pref("browser.shell.checkDefaultBrowser", false);\n')
        env = {k: os.environ[k] for k in ("PATH", "LD_LIBRARY_PATH", "LANG") if k in os.environ}
        env.update(HOME=root, MOZ_HEADLESS="1")
        proc = subprocess.Popen([os.getenv("FIREFOX_BIN","firefox"), "-no-remote", "-profile", root, "about:blank"],
                                env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(120):
                time.sleep(.25)
                require(proc.poll() is None, "Firefox exited")
                state = profile / "extensions.json"
                if state.exists():
                    for addon in json.loads(state.read_text())["addons"]:
                        if (addon["id"] == GUID and addon["version"] == version
                                and addon["active"] and addon.get("signedState", 0) >= 2
                                and not addon["userDisabled"] and not addon["appDisabled"]):
                            return
            raise ValueError("Signed Firefox install not active")
        finally:
            proc.terminate()
            try:
                proc.wait(8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def check_result(kind, result, supported, candidate=None):
    if candidate is not None:
        require(result.get("candidate") == candidate, "candidate mismatch")
        expected = {"candidate","engine","version","median","runs"}
        if kind == "firefox":
            expected.add("unsigned")
            require(result.get("unsigned") is True, "Firefox unsigned ZIP required")
        require(set(result) == expected, "result fields")
    runs = result["runs"]
    require(len(runs) == 3 and result["version"] in supported, "DSH version or repeats")
    require(isinstance(result["engine"],str) and re.fullmatch(r"(?:Firefox )?[0-9]+(?:[.][0-9]+)*",result["engine"]), "engine")
    require((kind=="firefox") == result["engine"].startswith("Firefox "), "wrong browser engine")
    median = {}
    require(set(result["median"]) == {"normal","rapid","mixed"}, "median modes")
    for mode in ("normal","rapid","mixed"):
        values = []
        for run in runs:
            if candidate is not None:
                require(run.get("candidate") == candidate, "round candidate mismatch")
            require(run["version"] == result["version"] and run["engine"] == result["engine"], "engine changed")
            require(set(run["patterns"]) == {"normal","rapid","mixed"}, "pattern modes")
            require(type(run["checks"]) is int and run["checks"] == (15 if kind == "firefox" else 21), "incomplete checks")
            if kind == "firefox":
                toggle = run["toggle"]
                require(all(type(n) is int and 0 < n <= 2**53-1 for n in
                            [toggle["control"]["bytes"],toggle["active"]["bytes"],toggle["active"]["writes"],
                             toggle["control"]["writes"],toggle["restored"]["writes"]]), "toggle counters")
                require(toggle["control"]["writes"] == toggle["restored"]["writes"] == 12 and
                        0 < toggle["active"]["writes"] < 12 and
                        0 < 4 * toggle["active"]["bytes"] <= toggle["control"]["bytes"], "Firefox toggle")
            pattern = run["patterns"][mode]
            samples = pattern["samples"]
            require([s["size"] for s in samples] == [1024,10240,102400,1048576], "size matrix")
            for i,s in enumerate(samples):
                require(all(type(s[k]) is int and 0 < s[k] <= 2**53-1 for k in ("before","after","size","writes")), "noninteger sample")
                require(s["before"] >= 12*s["size"] and s["after"] >= s["writes"]*s["size"], "invalid byte count")
                require((s["writes"] == 12 and s["before"] == s["after"]) if i == 0 else
                        (0 < s["writes"] < 12 and s["before"] > s["after"]), "draft behavior")
            a,b = (sum(s[k] for s in samples[1:]) for k in ("before","after"))
            require(all(type(pattern[k]) is int and 0 < pattern[k] <= 2**53-1 for k in ("before","after")), "totals")
            require((a,b) == (pattern["before"],pattern["after"]) and 4*b <= a, "reduction")
            values.append(1-b/a)
        median[mode] = statistics.median(values)
    require(median == result["median"], "median mismatch")
    return {"version":result["version"], "engine":result["engine"], "median":median, "runs":runs}


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "duplicate DSH field")
    return obj


POLICIES = json.loads(Path(__file__).with_name("dsh-matrix.json").read_text(),
                      object_pairs_hook=unique_object)


def policy_for(version):
    def number(value):
        return tuple(map(int, value.split(".")))
    return next((p for p in reversed(POLICIES) if number(p["since"]) <= number(version)), None)


def companion_results(report, selected, supported, candidate):
    policy = policy_for(report["version"]) if "version" in report else POLICIES[-1]
    if policy is None:
        require(report.get("schema") == 2 and "companion" not in report and
                "companions" not in report, "historical DSH schema")
        return {}
    versions = set(policy["required"])
    require(len(versions) == len(policy["required"]) and versions.issubset(supported)
            and selected == policy["primary"] and selected in versions, "DSH build matrix")
    others = versions - {selected}
    if len(others) == 1:
        require(report.get("schema", 2) == 2 and "companions" not in report, "DSH schema 2")
        entries = {next(iter(others)): report.get("companion", {})}
    else:
        require(report.get("schema") == 3 and "companion" not in report, "DSH schema 3")
        entries = report.get("companions")
        require(isinstance(entries, dict) and set(entries) == others, "DSH companion versions")
    targets = policy["targets"]
    for system, kinds in targets.items():
        require(len(kinds) == len(set(kinds)) and set(kinds).issubset(
            report["environments"].get(system, {})), "missing primary target")
    checked = {}
    for version, companion in entries.items():
        require(set(companion) == set(targets), "missing companion OS")
        checked[version] = {}
        for system, kinds in targets.items():
            require(set(companion[system]) == set(kinds), "missing companion target")
            row = checked[version][system] = {}
            for kind, data in companion[system].items():
                row[kind] = check_result(kind, data, [version], candidate)
                require(data["engine"] == report["environments"][system][kind]["engine"],
                        "DSH engine mismatch")
    return next(iter(checked.values())) if len(others) == 1 else checked


def check_plugin(path, version):
    with tarfile.open(path, "r:gz") as tar:
        entries = tar.getmembers()
        expected = {"package/"+s for s in ("LICENSE","NOTICE.txt","index.js","client.js","cordis.patch.yml","package.json")}
        require(len(entries)==len(expected) and all(e.isfile() for e in entries)
                and set(tar.getnames())==expected, "plugin contents")
        pkg = json.load(tar.extractfile("package/package.json"), object_pairs_hook=unique_object)
        require(pkg["name"]=="@0disoft/dsh-save-my-ssd" and pkg["version"]==version, "plugin identity")
        supported = pkg["engines"]["dsh"].split(" || ")
    policy = policy_for(version)
    if policy:
        require(supported == policy["supported"], "unreviewed DSH plugin versions")
    else:
        require(set(supported).issubset(POLICIES[0]["supported"]), "unknown historical DSH version")
    return supported


def check_artifacts(report, archives):
    hashes = {}
    for kind, path in archives.items():
        hashes[path.name] = digest(path)
        require(report["files"][kind] == {"name": path.name, "sha256": hashes[path.name]},
                "measurement hash " + kind)
    require(set(report["files"]) == set(archives), "unexpected artifact")
    candidate = hashlib.sha256(":".join(hashes.values()).encode()).hexdigest()
    require(report.get("candidate") == candidate, "artifact set mismatch")
    return hashes, candidate


def check_measurements(report, supported, candidate):
    require(report["platform"] in ("win32","linux"), "platform")
    require(report["results"] == report["environments"][report["platform"]], "conflicting primary results")
    systems = {osname:{k:"unverified" for k in ("web","desktop","firefox")} for osname in ("win32","linux","darwin")}
    selected = report["results"]["web"]["version"]
    require(selected in supported, "unknown DSH release")
    for system, results in report["environments"].items():
        require(system in ("win32","linux"), "unsupported platform")
        for kind,result in results.items():
            require(kind in systems[system], "unknown target")
            systems[system][kind] = check_result(kind,result,[selected],candidate)
    primary = systems[report["platform"]]
    require(all(isinstance(r,dict) for r in primary.values()) and
            len({r["version"] for r in primary.values()})==1, "incomplete primary measurements")
    companion = companion_results(report, selected, supported, candidate)
    return systems, companion


def prepare(tag, source, out):
    require(re.fullmatch(r"v[0-9]+[.][0-9]+[.][0-9]+",tag), "tag")
    version = tag[1:]
    base = "save-my-ssd-" + version
    name = "0disoft-dsh-save-my-ssd-" + version + ".tgz"
    report = json.loads((source / (base+"-dsh.json")).read_text(), object_pairs_hook=unique_object)
    require(report.get("schema") in (2, 3) and report["version"] == version, "report schema/version")
    # Archive order is part of candidateId in benchmarks/dsh-release.mjs.
    archives = {
        "web": out / (base + "-chrome.zip"),
        "firefox": source / (base + "-firefox.zip"),
        "desktop": source / name,
    }
    supported = check_plugin(archives["desktop"], version)
    hashes, candidate = check_artifacts(report, archives)
    systems, companion = check_measurements(report, supported, candidate)
    xpi = out / (base+"-firefox.xpi")
    check_xpi(xpi,version)
    hashes[xpi.name]=digest(xpi)
    table={"tag":tag,"supported":supported,"sha256":hashes,"environments":systems,
           "firefox":"unsigned ZIP measured, signed XPI install checked, DOM composition and Korean keys only","metric":"localStorage request bytes"}
    if companion:
        table["companion" if report["schema"] == 2 else "companions"] = companion
    (out / (base+"-compatibility.json")).write_text(json.dumps(table,indent=2)+"\n")
    shutil.copyfile(archives["desktop"], out / name)


if __name__=="__main__":
    prepare(sys.argv[1],Path(sys.argv[2]),Path(sys.argv[3]))
