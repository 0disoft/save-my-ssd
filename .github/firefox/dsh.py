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


def companion_results(report, selected, supported, candidate):
    versions = {"0.4.0-alpha.1", "0.4.0-rc.1"}
    if "0.4.0-rc.1" not in supported:
        return {}
    require(versions.issubset(supported) and selected in versions, "DSH build matrix")
    other, = versions - {selected}
    companion = report.get("companion", {})
    required = {"win32": {"web", "desktop", "firefox"}, "linux": {"web", "firefox"}}
    require(set(companion) == set(required), "missing companion OS")
    result = {}
    for system, kinds in required.items():
        require(kinds.issubset(report["environments"].get(system, {})), "missing primary target")
        require(set(companion[system]) == kinds, "missing companion target")
        result[system] = {kind: check_result(kind, data, [other], candidate)
                          for kind, data in companion[system].items()}
    return result


def prepare(tag, source, out):
    require(re.fullmatch(r"v[0-9]+[.][0-9]+[.][0-9]+",tag), "tag")
    version = tag[1:]
    base = "save-my-ssd-" + version
    name = "0disoft-dsh-save-my-ssd-" + version + ".tgz"
    report = json.loads((source / (base+"-dsh.json")).read_text())
    require(report.get("schema") == 2 and report["version"] == version, "report schema/version")
    with tarfile.open(source / name, "r:gz") as tar:
        entries = tar.getmembers()
        expected = {"package/"+s for s in ("LICENSE","NOTICE.txt","index.js","client.js","cordis.patch.yml","package.json")}
        require(len(entries)==len(expected) and all(e.isfile() for e in entries)
                and set(tar.getnames())==expected, "plugin contents")
        pkg = json.load(tar.extractfile("package/package.json"))
        require(pkg["name"]=="@0disoft/dsh-save-my-ssd" and pkg["version"]==version, "plugin identity")
        supported = pkg["engines"]["dsh"].split(" || ")
    hashes = {}
    for kind,file in (("web",base+"-chrome.zip"),("firefox",base+"-firefox.zip"),("desktop",name)):
        hashes[file] = digest((out if kind=="web" else source)/file)
        require(report["files"][kind]=={"name":file,"sha256":hashes[file]}, "measurement hash "+kind)
    require(set(report["files"]) == {"web","firefox","desktop"}, "unexpected artifact")
    candidate = hashlib.sha256(":".join(report["files"][k]["sha256"] for k in ("web","firefox","desktop")).encode()).hexdigest()
    require(report.get("candidate") == candidate, "artifact set mismatch")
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
    xpi = out / (base+"-firefox.xpi")
    check_xpi(xpi,version)
    hashes[xpi.name]=digest(xpi)
    table={"tag":tag,"supported":supported,"sha256":hashes,"environments":systems,
           "firefox":"unsigned ZIP measured, signed XPI install checked, DOM composition and Korean keys only","metric":"localStorage request bytes"}
    if companion:
        table["companion"] = companion
    (out / (base+"-compatibility.json")).write_text(json.dumps(table,indent=2)+"\n")
    shutil.copyfile(source / name,out / name)


if __name__=="__main__":
    prepare(sys.argv[1],Path(sys.argv[2]),Path(sys.argv[3]))
