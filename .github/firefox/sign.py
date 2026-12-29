"""Sign stable release assets without executing any release-supplied code."""
import base64
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import uuid
from zipfile import ZipFile

REPO = "0disoft/save-my-ssd"
GUID = "save-my-ssd@save-my-ssd.local"
AMO = "https://addons.mozilla.org/api/v5/addons/"
VERSIONS = f"addon/{GUID}/versions/"
TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def gh(*args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("AMO_")}
    return subprocess.check_output(["gh", *args], env=env, timeout=120)


def jwt():
    def encode(data):
        return base64.urlsafe_b64encode(data).rstrip(b"=")

    issued = int(time.time())
    claims = dict(iss=os.environ["AMO_JWT_ISSUER"].strip(), jti=uuid.uuid4().hex,
                  iat=issued, exp=issued + 120)
    data = encode(b'{"alg":"HS256","typ":"JWT"}') + b"." + encode(json.dumps(claims).encode())
    signature = hmac.digest(os.environ["AMO_JWT_SECRET"].strip().encode(), data, "sha256")
    return "JWT " + (data + b"." + encode(signature)).decode()


def multipart(fields):
    boundary = uuid.uuid4().hex
    body = bytearray()
    for key, value in fields.items():
        header = f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"'
        if isinstance(value, tuple):
            name, data = value
            header += f'; filename="{name}"\r\nContent-Type: application/zip'
        else:
            data = value.encode()
        body.extend(header.encode() + b"\r\n\r\n" + data + b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    return body, f"multipart/form-data; boundary={boundary}"


def amo(endpoint, fields=None, *, download=False):
    url = endpoint if download else AMO + endpoint
    require(urlsplit(url).netloc == "addons.mozilla.org" and urlsplit(url).scheme == "https",
            "Unexpected Mozilla URL")
    req = Request(url)
    # urllib never forwards this header to the download CDN.
    req.add_unredirected_header("Authorization", jwt())
    if fields:
        req.data, content_type = multipart(fields)
        req.add_header("Content-Type", content_type)
    with urlopen(req, timeout=90) as response:
        return response.read() if download else json.load(response)


def unique_members(archive):
    names = archive.namelist()
    members = set(names)
    require(len(names) == len(members), "Duplicate ZIP member")
    return members


def validate_package(unsigned, sources, version, signed=None):
    with ZipFile(io.BytesIO(sources)) as src:
        source_names = unique_members(src)
        package = json.loads(src.read("package.json"))
        require(package["name"] == "save-my-ssd" and package["version"] == version
                and "package-lock.json" in source_names, "Wrong source archive")
    with ZipFile(io.BytesIO(unsigned)) as original:
        names = unique_members(original)
        manifest = json.loads(original.read("manifest.json"))
        require(manifest["version"] == version and
                manifest["browser_specific_settings"]["gecko"]["id"] == GUID,
                "Wrong Firefox package")
        if signed is None:
            return
        with ZipFile(io.BytesIO(signed)) as xpi:
            extra = unique_members(xpi) - names
            require("META-INF/mozilla.rsa" in extra and all(n.startswith("META-INF/") for n in extra),
                    "Unexpected XPI contents")
            for name in names:
                a, b = original.read(name), xpi.read(name)
                # AMO reserializes JSON, including non-ASCII characters.
                if name == "manifest.json":
                    a, b = json.loads(a), json.loads(b)
                require(a == b, f"XPI payload changed: {name}")


def submit(version, unsigned, sources):
    upload = amo("upload/", {"channel": "unlisted", "upload": ("firefox.zip", unsigned)})
    for _ in range(60):
        if upload["processed"]:
            break
        time.sleep(5)
        upload = amo(f"upload/{upload['uuid']}/")
    require(upload["processed"] and upload["valid"] and upload["channel"] == "unlisted"
            and upload["version"] == version, "AMO validation failed or timed out")
    notes = ("Use Ubuntu 24.04 x64 with Node.js v26.15.1 and npm 12.2.3. Extract the source ZIP "
             "and run npm ci --no-audit --no-fund, npm run check, npm run build, "
             f"npm run audit:packages. Compare .output/save-my-ssd-{version}-firefox.zip "
             f"with {digest(unsigned)}. See RELEASE.md and PRIVACY.md.")
    return amo(VERSIONS, {"upload": upload["uuid"], "source": ("sources.zip", sources),
                          "approval_notes": notes})


def signed_file(version, unsigned, sources, *, check_only=False, wait=0):
    endpoint = VERSIONS + version + "/"
    try:
        info = amo(endpoint)
    except HTTPError as error:
        error.close()
        if error.code != 404 or check_only:
            raise
        info = submit(version, unsigned, sources)
    deadline = time.monotonic() + wait
    while True:
        require(info["version"] == version and info["channel"] == "unlisted"
                and not info.get("is_disabled"), "Unexpected AMO version or channel")
        file = info.get("file") or {}
        if file.get("status") == "public":
            data = amo(file["url"], download=True)
            require(digest(data) == file["hash"], "AMO file digest mismatch")
            return data
        require(file.get("status") not in ("disabled", "rejected"), "AMO rejected version")
        if time.monotonic() >= deadline:
            print(f"{version}: awaiting Mozilla approval, will check again")
            return None
        time.sleep(30)
        info = amo(endpoint)


def release_info(tag):
    return json.loads(gh("api", f"repos/{REPO}/releases/tags/{tag}"))


def process(tag, check_only=False, wait=0):
    require(TAG.fullmatch(tag), "Expected stable vX.Y.Z tag")
    version = tag[1:]
    release = release_info(tag)
    require(not release["draft"] and not release["prerelease"] and release["tag_name"] == tag,
            "Not a published stable release")
    assets = {a["name"]: a for a in release["assets"]}
    base = f"save-my-ssd-{version}"
    xpi = base + "-firefox.xpi"
    if xpi in assets and not check_only:
        print(f"{tag}: XPI already attached")
        return

    def read(name):
        asset = assets[name]
        data = gh("api", f"repos/{REPO}/releases/assets/{asset['id']}",
                  "-H", "Accept: application/octet-stream")
        require(asset["state"] == "uploaded" and digest(data) == asset["digest"],
                f"GitHub digest mismatch: {name}")
        return data

    unsigned, sources = read(base + "-firefox.zip"), read(base + "-sources.zip")
    validate_package(unsigned, sources, version)
    signed = signed_file(version, unsigned, sources, check_only=check_only, wait=wait)
    if signed is None:
        require(not check_only, "No approved XPI")
        return
    validate_package(unsigned, sources, version, signed)
    if check_only:
        require(read(xpi) == signed, "GitHub and Mozilla XPI differ")
        print(f"{tag}: Mozilla signature package matches GitHub")
        return
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory, xpi)
        path.write_bytes(signed)
        gh("release", "upload", tag, str(path), "--repo", REPO)
    uploaded = release_info(tag)["assets"]
    require(any(a["name"] == xpi and a["digest"] == digest(signed) for a in uploaded),
            "GitHub upload verification failed")
    print(f"{tag}: attached {xpi} {digest(signed)}")


def main():
    tag = os.getenv("RELEASE_TAG")
    if tag:
        process(tag, check_only=os.getenv("VERIFY_ONLY") == "true", wait=600)
        return
    releases = json.loads(gh("api", f"repos/{REPO}/releases?per_page=100"))
    failures = []
    for release in reversed(releases):
        tag = release["tag_name"]
        match = TAG.fullmatch(tag)
        if not match or release["draft"] or release["prerelease"]:
            continue
        if tuple(map(int, match.groups())) <= (1, 78, 0):
            continue
        if any(a["name"] == f"save-my-ssd-{tag[1:]}-firefox.xpi" for a in release["assets"]):
            continue
        try:
            process(tag)
        except Exception as error:
            print(f"{tag}: {error}")
            failures.append(tag)
    require(not failures, f"Failed releases: {failures}")


if __name__ == "__main__":
    main()
