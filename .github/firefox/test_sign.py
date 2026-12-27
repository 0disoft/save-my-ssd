import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from zipfile import ZipFile

import sign


def archive(**files):
    data = io.BytesIO()
    with ZipFile(data, "w") as out:
        for name, content in files.items():
            out.writestr(name, content)
    return data.getvalue()


VERSION = "1.79.0"
TAG = "v" + VERSION
BASE = "save-my-ssd-" + VERSION
XPI = BASE + "-firefox.xpi"
MANIFEST = dict(version=VERSION, browser_specific_settings={"gecko": {"id": sign.GUID}})
ZIP = archive(**{"manifest.json": json.dumps(MANIFEST), "background.js": "original"})
SRC = archive(**{"package.json": json.dumps(dict(name="save-my-ssd", version=VERSION)),
                 "package-lock.json": "{}"})


def signed(code="original"):
    return archive(**{"manifest.json": json.dumps(MANIFEST, indent=2),
                      "background.js": code, "META-INF/mozilla.rsa": "fixture"})


def status(state):
    return dict(version=VERSION, channel="unlisted",
                file=dict(status=state, hash=sign.digest(signed()), url="https://addons.mozilla.org/example"))


class FirefoxRelease(unittest.TestCase):
    def test_new_release(self):
        responses = [HTTPError("", 404, "", {}, None),
                     dict(processed=False, uuid="fixture"),
                     dict(processed=True, valid=True, channel="unlisted", version=VERSION, uuid="fixture"),
                     status("awaiting_review"), status("public"), signed()]
        with patch.object(sign, "amo", side_effect=responses) as amo, patch.object(sign.time, "sleep"):
            data = sign.signed_file(VERSION, ZIP, SRC, wait=10)
        self.assertEqual(data, signed())
        self.assertEqual(amo.call_args_list[1].args[1]["channel"], "unlisted")
        self.assertEqual(amo.call_args_list[3].args[1]["source"][1], SRC)
        self.assertEqual(amo.call_args_list[3].args[1]["upload"], "fixture")

    def test_resume_pending_without_resubmission(self):
        with patch.object(sign, "amo", return_value=status("awaiting_review")) as amo:
            self.assertIsNone(sign.signed_file(VERSION, ZIP, SRC))
            amo.assert_called_once_with(sign.VERSIONS + VERSION + "/")

    def test_verify_only_never_submits(self):
        with patch.object(sign, "amo", side_effect=HTTPError("", 404, "", {}, None)) as amo:
            with self.assertRaises(HTTPError):
                sign.signed_file(VERSION, ZIP, SRC, check_only=True)
            self.assertEqual(amo.call_count, 1)

    def test_wrong_channel_or_digest(self):
        for info in [dict(status("public"), channel="listed"), status("public")]:
            with patch.object(sign, "amo", side_effect=[info, b"wrong"]):
                with self.assertRaises(ValueError):
                    sign.signed_file(VERSION, ZIP, SRC)

    def test_modified_code(self):
        with self.assertRaisesRegex(ValueError, "background.js"):
            sign.validate_package(ZIP, SRC, VERSION, signed("different"))

    def test_duplicate_members_block_signing_before_mozilla_request(self):
        for index, member in [(0, "background.js"), (1, "package.json")]:
            with self.subTest(member=member):
                files = [ZIP, SRC]
                data = io.BytesIO(files[index])
                with ZipFile(data, "a") as out, self.assertWarns(UserWarning):
                    out.writestr(member, out.read(member))
                files[index] = data.getvalue()
                assets = [dict(id=i, name=BASE + suffix, state="uploaded",
                               digest=sign.digest(files[i]))
                          for i, suffix in enumerate(["-firefox.zip", "-sources.zip"])]
                release = dict(tag_name=TAG, draft=False, prerelease=False, assets=assets)
                with (patch.object(sign, "release_info", return_value=release),
                      patch.object(sign, "gh", side_effect=files),
                      patch.object(sign, "signed_file", return_value=None) as fetch):
                    with self.assertRaisesRegex(ValueError, "Duplicate ZIP member"):
                        sign.process(TAG)
                    fetch.assert_not_called()

    def test_upload_once_and_verify(self):
        files = [ZIP, SRC, signed()]
        assets = [dict(id=i, name=name, state="uploaded", digest=sign.digest(files[i]))
                  for i, name in enumerate([BASE+"-firefox.zip", BASE+"-sources.zip", XPI])]
        release = dict(tag_name=TAG, draft=False, prerelease=False, assets=assets[:2])
        uploaded = dict(release, assets=assets)
        uploads = []

        def gh(*args):
            if args[0] == "api":
                return files[int(args[1].split("/")[-1])]
            self.assertEqual(args[:3], ("release", "upload", TAG))
            self.assertNotIn("--clobber", args)
            self.assertEqual(Path(args[3]).name, XPI)
            uploads.append(Path(args[3]).read_bytes())

        with (patch.object(sign, "release_info", side_effect=[release, uploaded, uploaded]),
              patch.object(sign, "gh", side_effect=gh),
              patch.object(sign, "signed_file", return_value=signed()) as fetch):
            sign.process(TAG)
            sign.process(TAG)
            self.assertEqual(fetch.call_count, 1)
            self.assertEqual(uploads, [signed()])

    def test_scheduled_recovery(self):
        entries = [dict(tag_name=tag, draft=False, prerelease=False, assets=[])
                   for tag in ("v1.70.1", TAG, "v1.80.0-rc.1")]
        entries.extend([dict(entries[1], draft=True), dict(entries[1], prerelease=True),
                        dict(entries[1], assets=[{"name": XPI}])])
        with (patch.dict(sign.os.environ, RELEASE_TAG=""),
              patch.object(sign, "gh", return_value=json.dumps(entries)),
              patch.object(sign, "process") as process):
            sign.main()
            process.assert_called_once_with(TAG)


if __name__ == "__main__":
    unittest.main()
