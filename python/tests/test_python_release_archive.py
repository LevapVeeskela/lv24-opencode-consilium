"""Verify source distribution normalization without requiring build tools."""

import importlib.util
import io
from pathlib import Path
import tarfile
import tempfile
import unittest


script = Path(__file__).resolve().parents[2] / "scripts/build_python_distribution.py"
spec = importlib.util.spec_from_file_location("python_release_archive", script)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class ReleaseArchiveTests(unittest.TestCase):
    def test_normalization_preserves_members_and_makes_metadata_reproducible(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work)
            normalized = []
            names = ["project/PKG-INFO", "project/LICENSE"]
            for attempt, order in enumerate((names, list(reversed(names))), start=1):
                source = path / f"input-{attempt}.tar.gz"
                destination = path / f"output-{attempt}.tar.gz"
                with tarfile.open(source, "w:gz") as tar:
                    for name in order:
                        member = tarfile.TarInfo(name)
                        payload = name.encode()
                        member.size = len(payload)
                        member.mtime = 100.5 + attempt
                        member.uid = attempt
                        member.uname = f"user-{attempt}"
                        tar.addfile(member, io.BytesIO(payload))
                builder.normalize_sdist(source, destination, 123)
                normalized.append(destination.read_bytes())
                with tarfile.open(destination, "r:gz") as tar:
                    self.assertEqual(tar.getnames(), sorted(names))
                    for member in tar:
                        self.assertEqual(member.mtime, 123)
                        self.assertEqual(member.uid, 0)
                        self.assertEqual(tar.extractfile(member).read(), member.name.encode())
            self.assertEqual(normalized[0], normalized[1])
            self.assertEqual(int.from_bytes(normalized[0][4:8], "little"), 123)

    def test_ambiguous_or_unexpected_members_leave_no_output(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work)
            source = path / "input.tar.gz"
            destination = path / "output.tar.gz"
            for unexpected in (tarfile.TarInfo("project/license"), tarfile.TarInfo("project/../escape")):
                with self.subTest(name=unexpected.name):
                    with tarfile.open(source, "w:gz") as tar:
                        tar.addfile(tarfile.TarInfo("project/LICENSE"))
                        tar.addfile(unexpected)
                    with self.assertRaisesRegex(ValueError, "Unexpected sdist inventory"):
                        builder.normalize_sdist(source, destination, 123)
                    self.assertFalse(destination.exists())
