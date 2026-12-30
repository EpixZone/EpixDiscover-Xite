#!/usr/bin/env python3
"""Test two Epix Discover clones against the offline EpixNet command registry."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent


def compile_test(repo, binary):
    # Take exact artifacts from this build. Other checkouts and feature sets
    # can have similarly named libraries in the same directory.
    result = subprocess.run(
        ["cargo", "build", "--locked", "--offline", "-p", "epix-ui",
         "--no-default-features", "--features", "test-support",
         "--message-format=json-render-diagnostics"],
        cwd=repo, env=dict(os.environ, CARGO_PROFILE_DEV_DEBUG="0"),
        stdout=subprocess.PIPE, check=True,
    )
    libraries = {}
    dependencies = set()
    for line in result.stdout.splitlines():
        message = json.loads(line)
        if message["reason"] != "compiler-artifact":
            continue
        for path in message["filenames"]:
            dependencies.add(Path(path).parent)
            if path.endswith(".rlib"):
                libraries[message["target"]["name"]] = path

    command = ["rustc", "--edition=2021", "--crate-name", "discover_clone",
               HERE / "clone.native.rs", "-o", binary]
    for path in sorted(dependencies):
        command.extend(["-L", f"dependency={path}"])
    for name in ("epix_ui", "epix_core", "epix_xite", "serde_json", "tokio"):
        command.extend(["--extern", f"{name}={libraries[name]}"])
    subprocess.run(command, cwd=repo, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path, help="Signed ZIP produced by scripts/build.py")
    parser.add_argument("--epixnet", type=Path, default=HERE.parents[1] / "EpixNet",
                        help="EpixNet checkout with item listings (default ../EpixNet)")
    args = parser.parse_args()
    if not args.bundle.is_file() or args.bundle.suffix != ".zip":
        parser.error("Supply one signed Epix Discover ZIP")
    if not (args.epixnet / "crates/epix-ui").is_dir():
        parser.error("Pass --epixnet /path/to/EpixNet")
    with tempfile.TemporaryDirectory(prefix="epix-discover-clone-") as directory:
        work = Path(directory)
        binary = work / "discover_clone"
        compile_test(args.epixnet.resolve(), binary)
        subprocess.run([binary, args.bundle.resolve()], cwd=work, check=True)


if __name__ == "__main__":
    main()
