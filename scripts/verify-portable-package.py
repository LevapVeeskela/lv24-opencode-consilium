"""Read-only comparison of pinned Windows and POSIX npm tarballs.
Not a signature, build attestation, or authorization to install untrusted code.
"""
import argparse
import hashlib
import gzip
import io
import json
from pathlib import Path, PurePosixPath
import tarfile

MAX_ARCHIVE = 16 * 1024 * 1024
MAX_EXPANDED = 32 * 1024 * 1024
MAX_MEMBER = 4 * 1024 * 1024
MAX_FILES = 4096
TEXT_SUFFIXES = {".md", ".json", ".diff"}
BIN_PATHS = {"package/bin/cli.js", "package/bin/mcp.js"}


def strict_pairs(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate JSON key")
        obj[key] = value
    return obj


def parse_json(data):
    def invalid_constant(_):
        raise ValueError("Invalid JSON constant")
    return json.loads(data.decode("utf-8"), object_pairs_hook=strict_pairs,
                      parse_constant=invalid_constant)


def read_archive(path, expected):
    if not path.is_absolute() or path.is_symlink() or not path.is_file():
        raise ValueError("Absolute regular archive required")
    with path.open("rb") as stream:
        raw = stream.read(MAX_ARCHIVE + 1)
    if len(raw) > MAX_ARCHIVE or hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("Archive bound or SHA-256 mismatch")
    # Bound the complete gzip expansion, including tar metadata and padding.
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as compressed:
        expanded = compressed.read(MAX_EXPANDED + 1)
    if len(expanded) > MAX_EXPANDED:
        raise ValueError("Expanded archive bound")
    files = {}
    names_folded = set()
    total = 0
    # Stream member headers, never extract a member to the filesystem.
    with tarfile.open(fileobj=io.BytesIO(expanded), mode="r:") as archive:
        for item in archive:
            name = item.name
            parts = name.split("/")
            if (not item.isfile() or item.type not in (tarfile.REGTYPE, tarfile.AREGTYPE)
                    or item.pax_headers or len(parts) < 2 or parts[0] != "package"
                    or any(p in ("", ".", "..") for p in parts)
                    or "\\" in name or ":" in name or "\x00" in name
                    or any(ord(c) < 32 for c in name)
                    or name.casefold() in names_folded or len(files) >= MAX_FILES):
                raise ValueError("Unexpected or duplicate tar member")
            if not 0 <= item.size <= MAX_MEMBER or total + item.size > MAX_EXPANDED:
                raise ValueError("Expanded archive bound")
            f = archive.extractfile(item)
            if f is None:
                raise ValueError("Missing member data")
            data = f.read(MAX_MEMBER + 1)
            if len(data) != item.size:
                raise ValueError("Invalid member length")
            names_folded.add(name.casefold())
            files[name] = (item.mode, data)
            total += item.size
    if not BIN_PATHS.issubset(files) or "package/package.json" not in files:
        raise ValueError("Missing package entrypoints")
    return files


def normalized_map(data):
    obj = parse_json(data)
    if not isinstance(obj, dict) or obj.get("version") != 3:
        raise ValueError("Invalid source map")
    sources = obj.get("sourcesContent")
    if not isinstance(sources, list) or not all(isinstance(s, str) for s in sources):
        raise ValueError("Invalid embedded sources")
    obj["sourcesContent"] = [s.replace("\r\n", "\n") for s in sources]
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, allow_nan=False)


def compare_files(windows, posix):
    if set(windows) != set(posix):
        raise ValueError("Package file set mismatch")
    pkg = parse_json(windows["package/package.json"][1])
    if pkg.get("name") != "lv24-opencode-consilium":
        raise ValueError("Unexpected package identity")
    counts = {"byteIdentical": 0, "textLineEndings": 0,
              "embeddedSourceLineEndings": 0, "binModeDifferences": 0}
    for name in sorted(windows):
        wm, w = windows[name]
        pm, p = posix[name]
        if name in BIN_PATHS:
            if wm not in (0o644, 0o755) or pm != 0o755:
                raise ValueError("Invalid executable mode: " + name)
            counts["binModeDifferences"] += wm != pm
        elif wm != 0o644 or pm != 0o644:
            raise ValueError("Unexpected file mode: " + name)
        if w == p:
            counts["byteIdentical"] += 1
        elif PurePosixPath(name).suffix in TEXT_SUFFIXES and (
                w.decode("utf-8").replace("\r\n", "\n")
                == p.decode("utf-8").replace("\r\n", "\n")):
            counts["textLineEndings"] += 1
        elif name.startswith("package/dist/") and name.endswith(".js.map") and (
                normalized_map(w) == normalized_map(p)):
            counts["embeddedSourceLineEndings"] += 1
        else:
            raise ValueError("Package content mismatch: " + name)
    return {"schemaVersion": 1, "status": "portable-content-equivalent",
            "package": pkg["name"], "version": pkg["version"], "files": len(windows),
            **counts, "archiveByteIdentity": False, "releaseAuthorized": False,
            "limitations": ["allowed-text-and-embedded-source-line-endings",
                            "known-bin-mode-differences",
                            "not-build-attestation-or-cross-installation-test"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("windows", type=Path)
    parser.add_argument("windows_sha256")
    parser.add_argument("posix", type=Path)
    parser.add_argument("posix_sha256")
    args = parser.parse_args()
    for value in (args.windows_sha256, args.posix_sha256):
        if len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
            parser.error("Explicit lowercase SHA-256 required")
    result = compare_files(read_archive(args.windows, args.windows_sha256),
                           read_archive(args.posix, args.posix_sha256))
    result.update(windowsSha256=args.windows_sha256, posixSha256=args.posix_sha256,
                  archiveByteIdentity=args.windows_sha256 == args.posix_sha256)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
