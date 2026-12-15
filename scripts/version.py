#!/usr/bin/env python3
"""Read, check or set the release version kept in every mod's mod.json.

Every mod in mods/ carries the same two fields:
  "version": this repo's release (semver), the same as the git tag v<version>
  "herdr":   the Herdr app version the release was tested with

Usage:
  scripts/version.py                      print the version (fails if the mods differ)
  scripts/version.py --check              exit 1 if the mods differ or a field is missing
  scripts/version.py 0.2.0                set the version in every mod.json
  scripts/version.py 0.2.0 --herdr 0.1.22 set the version and the tested Herdr version
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


def mod_files():
    return sorted(ROOT.glob("mods/*/mod.json"))


def read_all():
    return {p: json.loads(p.read_text()) for p in mod_files()}


def current(mods):
    """The one (version, herdr) pair all mods share; exits with a message if they differ."""
    pairs = {(m.get("version"), m.get("herdr")) for m in mods.values()}
    if len(pairs) != 1 or None in next(iter(pairs)):
        for p, m in mods.items():
            print(f"{p.relative_to(ROOT)}: version={m.get('version')} herdr={m.get('herdr')}", file=sys.stderr)
        sys.exit("mods/*/mod.json versions differ or are missing; run scripts/version.py <version> first.")
    return next(iter(pairs))


def write(path, data):
    # One line, as the mod.json files are written by hand.
    body = ", ".join(f"{json.dumps(k)}: {json.dumps(v)}" for k, v in data.items())
    path.write_text(f"{{ {body} }}\n")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("version", nargs="?", help="new version, x.y.z")
    ap.add_argument("--herdr", help="Herdr app version the release was tested with, x.y.z")
    ap.add_argument("--check", action="store_true", help="only check that all mods agree")
    args = ap.parse_args()

    mods = read_all()
    if not mods:
        sys.exit("no mods/*/mod.json found")

    if args.version is None:
        if args.herdr:
            ap.error("--herdr needs a version")
        version, herdr = current(mods)
        if not args.check:
            print(version)
        return

    for value in filter(None, [args.version, args.herdr]):
        if not SEMVER.match(value):
            ap.error(f"{value!r} is not x.y.z")
    for path, data in mods.items():
        herdr = args.herdr or data.get("herdr")
        if not herdr:
            sys.exit(f"{path.relative_to(ROOT)} has no herdr version; pass --herdr")
        data["version"] = args.version
        data["herdr"] = herdr
        write(path, data)
        print(f"{path.relative_to(ROOT)}: version={args.version} herdr={herdr}")


if __name__ == "__main__":
    main()
