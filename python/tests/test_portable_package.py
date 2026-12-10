"""Adversarial fixtures for the offline developer package comparison gate."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "verify-portable-package.py"
spec = importlib.util.spec_from_file_location("portable_package_gate", SCRIPT)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


def fixture():
    pkg = b'{"name":"lv24-opencode-consilium","version":"1.14.0"}'
    source_map = json.dumps({"version": 3, "mappings": "AAAA",
                             "sourcesContent": ["const x=1;\r\n"]}).encode()
    return {
        "package/package.json": (0o644, pkg),
        "package/bin/cli.js": (0o644, b"#!/usr/bin/env node\n"),
        "package/bin/mcp.js": (0o644, b"#!/usr/bin/env node\n"),
        "package/README.md": (0o644, b"hello\r\n"),
        "package/dist/a.js": (0o644, b"const x=1;\n"),
        "package/dist/a.js.map": (0o644, source_map),
    }


class PortablePackageTests(unittest.TestCase):
    def test_only_declared_normalizations(self):
        windows = fixture()
        posix = dict(windows)
        for name in gate.BIN_PATHS:
            posix[name] = (0o755, posix[name][1])
        posix["package/README.md"] = (0o644, b"hello\n")
        posix["package/dist/a.js.map"] = (
            0o644, windows["package/dist/a.js.map"][1].replace(b"\\r\\n", b"\\n"))
        result = gate.compare_files(windows, posix)
        self.assertEqual(result["textLineEndings"], 1)
        self.assertEqual(result["embeddedSourceLineEndings"], 1)
        self.assertEqual(result["binModeDifferences"], 2)
        self.assertFalse(result["releaseAuthorized"])
        for name, val in [
            ("package/dist/a.js", (0o644, b"const x=2;\n")),
            ("package/dist/a.js.map", (0o644, posix["package/dist/a.js.map"][1].replace(b"AAAA", b"BBBB"))),
            ("package/README.md", (0o755, b"hello\n")),
            ("package/bin/cli.js", (0o644, b"#!/usr/bin/env node\n")),
        ]:
            with self.subTest(name=name):
                changed = dict(posix)
                changed[name] = val
                with self.assertRaises(ValueError):
                    gate.compare_files(windows, changed)

    def test_missing_file_and_ambiguous_source_map_rejected(self):
        windows = fixture()
        posix = dict(windows)
        for name in gate.BIN_PATHS:
            posix[name] = (0o755, posix[name][1])
        del posix["package/dist/a.js"]
        with self.assertRaisesRegex(ValueError, "file set"):
            gate.compare_files(windows, posix)
        posix["package/dist/a.js"] = windows["package/dist/a.js"]
        posix["package/dist/a.js.map"] = (
            0o644, b'{"version":3,"mappings":"AAAA","mappings":"BBBB","sourcesContent":["x"]}')
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            gate.compare_files(windows, posix)

    def test_pinned_archive_and_unsafe_members(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "fixture.tgz"

            def write(entries, extra=None):
                with tarfile.open(path, "w:gz") as tar:
                    for name, (mode, data) in entries.items():
                        member = tarfile.TarInfo(name)
                        member.mode, member.size = mode, len(data)
                        tar.addfile(member, io.BytesIO(data))
                    if extra is not None:
                        tar.addfile(extra)
                return hashlib.sha256(path.read_bytes()).hexdigest()

            digest = write(fixture())
            self.assertEqual(gate.read_archive(path, digest), fixture())
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                gate.read_archive(path, "0" * 64)
            for extra in (tarfile.TarInfo("package/../escape"),
                          tarfile.TarInfo("package/README.md"),
                          tarfile.TarInfo("package/readme.md"),
                          tarfile.TarInfo("package/link")):
                if extra.name.endswith("/link"):
                    extra.type = tarfile.SYMTYPE
                    extra.linkname = "../escape"
                with self.subTest(member=extra.name):
                    digest = write(fixture(), extra)
                    with self.assertRaisesRegex(ValueError, "member"):
                        gate.read_archive(path, digest)


if __name__ == "__main__":
    unittest.main()
