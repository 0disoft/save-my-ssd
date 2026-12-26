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
            report["results"]=report["environments"]["win32"]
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
