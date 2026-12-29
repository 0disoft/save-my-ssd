from copy import deepcopy
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import dsh


def sample(kind):
    sizes = (1024,10240,102400,1048576)
    pattern = {"before":sum(sizes[1:])*12, "after":sum(sizes[1:])*3,
               "samples":[{"size":n,"writes":3 if i else 12,"before":12*n,
                           "after":n*(3 if i else 12)} for i,n in enumerate(sizes)]}
    modes = ("normal","rapid","mixed")
    result = {"engine":"Firefox 162" if kind=="firefox" else "162","version":"0.4.0-alpha.1"}
    run = dict(result, checks=15 if kind=="firefox" else 21, patterns=dict.fromkeys(modes,pattern))
    if kind=="firefox":
        run["toggle"] = {"control":{"writes":12,"bytes":1200},"active":{"writes":2,"bytes":200},"restored":{"writes":12}}
    return dict(result,runs=[run]*3,median=dict.fromkeys(modes,.75))


class DshPublication(unittest.TestCase):
    def test_shared_contract(self):
        fixture = json.loads((Path(__file__).with_name("dsh-contract.json")).read_text())
        modes = ("normal", "rapid", "mixed")
        for name, allowed, edits in fixture["cases"]:
            with self.subTest(name=name):
                identity = {k:fixture[k] for k in ("version","engine")}
                result = dict(identity, candidate=fixture["candidate"], median=dict.fromkeys(modes,.75),
                              runs=[dict(identity, candidate=fixture["candidate"], checks=21, patterns={
                                  k:deepcopy(fixture["pattern"]) for k in modes}) for _ in range(3)])
                for path, value in edits.items():
                    *parts, last = [int(k) if k.isdigit() else k for k in path.split(".")]
                    owner = result
                    for key in parts:
                        owner = owner[key]
                    if value is None:
                        del owner[last]
                    else:
                        owner[last] = value
                args = ("web",result,[fixture["version"]],fixture["candidate"])
                if allowed:
                    dsh.check_result(*args)
                else:
                    with self.assertRaises(ValueError):
                        dsh.check_result(*args)

    def test_one_bad_run_blocks_export(self):
        for field in ("version","checks","engine"):
            result = json.loads(json.dumps(sample("desktop")))
            result["runs"][1][field] = "changed"
            with self.assertRaises(ValueError):
                dsh.check_result("desktop",result,["0.4.0-alpha.1"])
        result = json.loads(json.dumps(sample("web")))
        bad = result["runs"][1]["patterns"]["mixed"]
        bad["after"] += 1
        bad["samples"][3]["after"] += 1
        with self.assertRaises(ValueError):
            dsh.check_result("web",result,["0.4.0-alpha.1"])

    def test_reject_cross_engine_and_fractional_counts(self):
        for kind in ("web","desktop","firefox"):
            result=sample(kind)
            result["engine"]="162" if kind=="firefox" else "Firefox 162"
            for run in result["runs"]:
                run["engine"]=result["engine"]
            with self.assertRaises(ValueError):
                dsh.check_result(kind,result,["0.4.0-alpha.1"])
        result=sample("web")
        result["runs"][0]["patterns"]["rapid"]["samples"][1]["writes"]=1.5
        with self.assertRaises(ValueError):
            dsh.check_result("web",result,["0.4.0-alpha.1"])

    def test_companion_requires_every_target_and_matching_artifacts(self):
        builds = ["0.4.0-alpha.1", "0.4.0-rc.1"]
        candidate = "a" * 64
        matrix = {os: {kind: sample(kind) for kind in kinds} for os, kinds in
                  [("win32", ["web", "desktop", "firefox"]), ("linux", ["web", "firefox"])]}
        for row in matrix.values():
            row["firefox"]["unsigned"] = True
            for result in row.values():
                result["candidate"] = candidate
                for run in result["runs"]:
                    run["candidate"] = candidate
        report = {"environments": deepcopy(matrix), "companion": matrix}
        def validate():
            return dsh.companion_results(report, builds[1], builds, candidate)
        self.assertEqual(validate()["linux"]["web"]["version"], builds[0])
        matrix["linux"]["web"]["runs"][0]["candidate"] = "b" * 64
        with self.assertRaisesRegex(ValueError, "candidate"):
            validate()
        del matrix["linux"]["web"]
        with self.assertRaisesRegex(ValueError, "missing companion target"):
            validate()

    def test_three_build_policy_checks_every_companion_independently(self):
        policy = deepcopy(dsh.POLICIES[0])
        extra = "0.5.0-test.1"
        policy["since"] = "1.97.0"
        policy["supported"].append(extra)
        policy["required"].append(extra)
        candidate = "a" * 64

        def environment(version):
            rows = {}
            for system, kinds in policy["targets"].items():
                rows[system] = {}
                for kind in kinds:
                    result = rows[system][kind] = sample(kind)
                    if kind == "firefox":
                        result["unsigned"] = True
                    for record in [result, *result["runs"]]:
                        record.update(version=version, candidate=candidate)
            return rows

        primary = policy["primary"]
        report = {"version": "1.97.0", "schema": 3, "environments": environment(primary),
                  "companions": {v: environment(v) for v in policy["required"] if v != primary}}

        def validate(data):
            return dsh.companion_results(data, primary, policy["supported"], candidate)

        with patch.object(dsh, "POLICIES", [dsh.POLICIES[0], policy]):
            self.assertEqual(validate(report)[extra]["linux"]["web"]["version"], extra)
            self.assertNotIn(extra, dsh.policy_for("1.96.0")["required"])
            for change in (
                lambda data: data["companions"].pop(extra),
                lambda data: data["companions"][extra]["win32"].pop("desktop"),
                lambda data: data["companions"].update({primary: environment(primary)}),
                lambda data: data.update(schema=2, companion=environment(extra)),
                lambda data: data["companions"][extra]["linux"]["web"].update(candidate="b"*64),
                lambda data: [r.update(engine="163") for r in
                              [data["companions"][extra]["linux"]["web"],
                               *data["companions"][extra]["linux"]["web"]["runs"]]],
            ):
                changed = deepcopy(report)
                change(changed)
                with self.assertRaises(ValueError):
                    validate(changed)
        with self.assertRaisesRegex(ValueError, "duplicate"):
            json.loads('{"web": {}, "web": {}}', object_pairs_hook=dsh.unique_object)

    @patch("dsh.check_xpi")
    def test_export_links_verified_archives(self, install):
        with tempfile.TemporaryDirectory() as root:
            src=Path(root)
            out=src/"public"
            out.mkdir()
            name="0disoft-dsh-save-my-ssd-1.88.0.tgz"
            base="save-my-ssd-1.88.0"
            with tarfile.open(src/name,"w:gz") as tar:
                for f in ("LICENSE","NOTICE.txt","index.js","client.js","cordis.patch.yml","package.json"):
                    info=tarfile.TarInfo("package/"+f)
                    data=json.dumps({"name":"@0disoft/dsh-save-my-ssd","version":"1.88.0",
                                     "engines":{"dsh":"0.4.0-alpha.1"}}).encode()
                    info.size=len(data)
                    tar.addfile(info,io.BytesIO(data))
            files={"desktop":src/name,"web":out/(base+"-chrome.zip"),"firefox":src/(base+"-firefox.zip")}
            files["web"].write_bytes(b"chrome")
            files["firefox"].write_bytes(b"unsigned")
            (out/(base+"-firefox.xpi")).write_bytes(b"signed")
            report={"version":"1.88.0","platform":"win32",
                    "files":{k:{"name":path.name,"sha256":dsh.digest(path)} for k,path in files.items()},
                    "environments":{"win32":{k:sample(k) for k in files}}}
            report["schema"] = 2
            report["candidate"] = hashlib.sha256(":".join(report["files"][k]["sha256"] for k in ("web","firefox","desktop")).encode()).hexdigest()
            report["results"]=report["environments"]["win32"]
            for result in report["results"].values():
                result["candidate"] = report["candidate"]
                for run in result["runs"]:
                    run["candidate"] = report["candidate"]
            report["results"]["firefox"]["unsigned"] = True
            dest=src/(base+"-dsh.json")
            dest.write_text(json.dumps(report))
            dsh.prepare("v1.88.0",src,out)
            install.assert_called_once()
            table=json.loads((out/(base+"-compatibility.json")).read_text())
            self.assertEqual(table["environments"]["linux"]["web"],"unverified")
            self.assertNotEqual(table["sha256"][base+"-firefox.xpi"],table["sha256"][base+"-firefox.zip"])
            self.assertEqual(dsh.digest(out/name),dsh.digest(src/name))
            for key in files:
                report["files"][key]["sha256"]="a"*64
                dest.write_text(json.dumps(report))
                with self.assertRaises(ValueError):
                    dsh.prepare("v1.88.0",src,out)
                report["files"][key]["sha256"]=dsh.digest(files[key])


if __name__=="__main__":
    unittest.main()
