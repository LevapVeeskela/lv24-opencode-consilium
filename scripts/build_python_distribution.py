"""Build release artifacts from the tracked Python tree of the current commit."""

import argparse
import gzip
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import zipfile


def normalize_sdist(source: Path, destination: Path, epoch: int) -> None:
    # setuptools preserves build timestamps in its tar and gzip headers.
    with tarfile.open(source, "r:gz") as original:
        members = sorted(original.getmembers(), key=lambda member: member.name)
        roots = {member.name.split("/")[0] for member in members}
        names = {member.name.casefold() for member in members}
        if len(roots) != 1 or len(names) != len(members) or any(
            not (member.isfile() or member.isdir())
            or any(part in ("", ".", "..") for part in member.name.split("/"))
            or "\\" in member.name or ":" in member.name
            or any(ord(char) < 32 for char in member.name)
            for member in members
        ):
            raise ValueError("Unexpected sdist inventory")
        with destination.open("xb") as output:
            with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=epoch) as encoded:
                with tarfile.open(mode="w|", fileobj=encoded, format=tarfile.PAX_FORMAT) as tar:
                    for member in members:
                        entry = tarfile.TarInfo(member.name)
                        entry.mtime = epoch
                        if member.isdir():
                            entry.type = tarfile.DIRTYPE
                            entry.mode = 0o755
                            tar.addfile(entry)
                        else:
                            entry.mode = 0o755 if member.mode & 0o100 else 0o644
                            entry.size = member.size
                            with original.extractfile(member) as content:
                                tar.addfile(entry, content)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New directory for the wheel and sdist")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    output = args.output.resolve()
    if output.exists():
        parser.error("The distribution directory must not exist")
    output.parent.mkdir(parents=True, exist_ok=True)
    head, stamp = subprocess.check_output(
        ["git", "show", "-s", "--format=%H %ct", "HEAD"], cwd=root, text=True, timeout=30
    ).split()
    epoch = int(stamp)
    env = {**os.environ, "SOURCE_DATE_EPOCH": str(epoch), "PIP_NO_INDEX": "1"}
    with tempfile.TemporaryDirectory(prefix="consilium-python-build-", dir=output.parent) as temp:
        work = Path(temp)
        snapshot = work / "source.zip"
        subprocess.run(
            ["git", "archive", "--format=zip", "-o", str(snapshot), head, "python"],
            cwd=root, check=True, timeout=30,
        )
        with zipfile.ZipFile(snapshot) as archive:
            archive.extractall(work)
        raw = work / "raw"
        subprocess.run(
            [sys.executable, "-m", "build", "--no-isolation", "--outdir", str(raw)],
            cwd=work / "python", env=env, check=True, timeout=120,
        )
        wheels = list(raw.glob("*.whl"))
        sdists = list(raw.glob("*.tar.gz"))
        if len(wheels) != 1 or len(sdists) != 1 or len(list(raw.iterdir())) != 2:
            raise RuntimeError("Unexpected Python distribution set")
        ready = work / "ready"
        ready.mkdir()
        normalize_sdist(sdists[0], ready / sdists[0].name, epoch)
        wheels[0].rename(ready / wheels[0].name)
        ready.rename(output)
    print(json.dumps({"head": head, "sourceDateEpoch": epoch}))


if __name__ == "__main__":
    main()
