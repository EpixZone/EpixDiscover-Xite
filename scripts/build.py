#!/usr/bin/env python3
"""Create a fresh Epix Discover Xite and verify its signed ZIP offline."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "content.json"
# Never collect a working tree, existing profile or local community data.
ASSETS = (
    "index.html", "favicon.svg", "style.css", "app.js", "directory.js", "source.js",
    "vendor/RemovalRegistry.js", "vendor/sha512.js",
    "vendor/epixframe.min.js", "vendor/epix-files.js", "vendor/epix-files.css", "lockr-worker.js",
    "vendor/RemovalRegistry-LICENSE.txt", "vendor/noble-hashes-LICENSE.txt",
    "vendor/epixframe-LICENSE.txt",
)
SETTINGS = {"communityIndex": {
    "version": 1, "minimum": 10, "percent": 75,
    "submissions": "xid", "itemListings": True, "blocked": [],
}}


def template():
    for name in (MANIFEST, *ASSETS):
        path = ROOT / name
        if path.resolve() != path or not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing or invalid public asset {name}")
    root = json.loads((ROOT / MANIFEST).read_bytes())
    fields = {"title", "description", "favicon", "cloneable", "postmessage_nonce_security",
              "autodownloadoptional_default", "settings", "files"}
    if (set(root) != fields or root["settings"] != SETTINGS or root["files"] != {}
            or root["cloneable"] is not True or root["postmessage_nonce_security"] is not True):
        raise ValueError("Expected a blank, cloneable Epix Discover manifest")
    return root


def command(server, profile, action, *args):
    # siteCreate prints the private key. Never forward the command output.
    result = subprocess.run(
        [server, "--data-dir", profile, action, *args],
        stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise RuntimeError(f"epix-server {action} failed ({result.returncode})")
    return result.stdout


def sign(server, profile, root):
    profile.mkdir(mode=0o700, parents=True, exist_ok=False)
    created = command(server, profile, "siteCreate")
    match = re.search(r"^Xite address:\s+(epix1[a-z0-9]{38}(?:[a-z0-9]{20})?)$", created, re.MULTILINE)
    if not match:
        raise RuntimeError("Could not identify the newly created Xite")
    address = match[1]
    xite = profile / "data" / address
    generated = json.loads((xite / MANIFEST).read_bytes())
    if generated["address"] != address:
        raise RuntimeError("Unexpected Xite address")
    root.update(address=address, address_index=generated["address_index"], inner_path=MANIFEST)
    if "epix_publisher" in generated:
        root["epix_publisher"] = generated["epix_publisher"]
    (xite / MANIFEST).write_text(json.dumps(root, indent=2) + "\n", encoding="utf-8")
    for name in ASSETS:
        dest = xite / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / name, dest)
    command(server, profile, "siteSign", address, "--full")
    command(server, profile, "siteVerify", address)
    signed = json.loads((xite / MANIFEST).read_bytes())
    if (signed["settings"] != SETTINGS or signed["address"] != address
            or set(signed["files"]) != set(ASSETS) or signed.get("files_optional")):
        raise RuntimeError("The signed directory policy or public assets changed")
    return xite


def package(server, xite, work, output):
    address = xite.name
    archive = work / f"{address}.zip"
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED) as bundle:
        for name in (MANIFEST, *ASSETS):
            bundle.write(xite / name, f"{address}/{name}")

    # A successful import command may still have imported zero Xites.
    fresh = work / "verify"
    imported = command(server, fresh, "importBundle", archive)
    if f"Imported {address}" not in imported.splitlines():
        raise RuntimeError("The fresh profile did not import the signed bundle")
    command(server, fresh, "siteVerify", address)

    output.mkdir(exist_ok=True, parents=True)
    public = output / address
    public.mkdir()
    for name in (MANIFEST, *ASSETS):
        dest = public / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(xite / name, dest)
    with (output / archive.name).open("xb") as dest, archive.open("rb") as src:
        shutil.copyfileobj(src, dest)
    print(public)
    print(output / archive.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="epix-server", help="Path to the epix-server binary")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist", help="Public output directory")
    parser.add_argument("--data-dir", type=Path,
                        help="New private profile outside the project to retain the owner keys. "
                             "Without this option the signing profile is discarded.")
    args = parser.parse_args()
    server = shutil.which(args.server)
    if not server:
        parser.error("Supply --server /path/to/epix-server")
    output = args.output_dir.resolve()
    try:
        root = template()
        with tempfile.TemporaryDirectory(prefix="epix-discover-") as directory:
            work = Path(directory)
            profile = args.data_dir.resolve() if args.data_dir else work / "author"
            if (profile.is_relative_to(ROOT) or profile.is_relative_to(output)
                    or output.is_relative_to(profile)):
                raise ValueError("Keep the private profile outside the source tree and public output")
            xite = sign(server, profile, root)
            package(server, xite, work, output)
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
