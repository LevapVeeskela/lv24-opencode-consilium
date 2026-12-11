"""Build and exercise the Python launcher against a pinned local npm archive.
Requires existing build/twine/setuptools and Node/npm; never fetches dependencies.
Run on a clean checkout; retains evidence in a new private temporary directory.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import venv


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("sha256")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    archive = args.archive
    if not archive.is_absolute() or archive.is_symlink() or not archive.is_file():
        parser.error("Absolute regular npm archive required")
    if archive.stat().st_size > 16 * 1024 * 1024 or sha(archive) != args.sha256:
        parser.error("Archive bound or SHA-256 mismatch")
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    node = shutil.which("node")
    if not npm or not node:
        parser.error("Existing Node/npm required")
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    def clean():
        return not subprocess.check_output(["git", "status", "--porcelain"], cwd=root)
    if not clean():
        parser.error("Clean checkout required")
    version = json.loads((root / "package.json").read_text(encoding="utf-8"))["version"]
    evidence = Path(tempfile.mkdtemp(prefix="consilium-python-distribution-"))
    print("EVIDENCE_DIR=" + str(evidence), flush=True)
    scratch = evidence / "scratch"
    scratch.mkdir()
    home = scratch / "home"
    home.mkdir()
    consumer = scratch / "consumer"
    consumer.mkdir()
    env = {k: v for k, v in os.environ.items() if k.upper() in
           {"PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "TEMP", "TMP", "TMPDIR", "COMSPEC", "PATHEXT"}}
    env.update(HOME=str(home), USERPROFILE=str(home), APPDATA=str(home),
               LOCALAPPDATA=str(home), XDG_CONFIG_HOME=str(home), XDG_CACHE_HOME=str(home),
               PIP_NO_INDEX="1", PIP_DISABLE_PIP_VERSION_CHECK="1",
               PIP_CONFIG_FILE=os.devnull, PYTHONNOUSERSITE="1",
               npm_config_offline="true", npm_config_ignore_scripts="true",
               npm_config_audit="false", npm_config_fund="false",
               npm_config_cache=str(scratch / "cache"),
               npm_config_userconfig=str(scratch / "user.npmrc"),
               npm_config_globalconfig=str(scratch / "global.npmrc"))
    for key in ("npm_config_userconfig", "npm_config_globalconfig"):
        Path(env[key]).write_text("", encoding="utf-8")
    report = {"schemaVersion": 1, "head": head, "version": version,
              "npmSha256": args.sha256, "offline": True,
              "releaseAuthorized": False, "modelInference": False,
              "status": "failed", "stages": {}}

    def run(name, command, cwd, input_text=None, extra_env=None):
        result = subprocess.run(command, cwd=cwd, env=extra_env or env,
                                input=input_text, text=True, encoding="utf-8",
                                errors="replace", capture_output=True, timeout=120)
        for kind in ("stdout", "stderr"):
            (evidence / (name + "." + kind + ".log")).write_text(
                getattr(result, kind), encoding="utf-8")
        report["stages"][name] = result.returncode
        if result.returncode:
            raise RuntimeError(name + " failed")
        return result.stdout

    try:
        dist = evidence / "dist"
        repeat = scratch / "repeat"
        builder = root / "scripts/build_python_distribution.py"
        for stage, output in (("build", dist), ("build-repeat", repeat)):
            result = run(stage, [sys.executable, str(builder), str(output)], root)
            build_info = json.loads(result.splitlines()[-1])
            if build_info["head"] != head:
                raise RuntimeError("Build source changed")
        wheels = list(dist.glob("*.whl"))
        sdists = list(dist.glob("*.tar.gz"))
        if len(wheels) != 1 or len(sdists) != 1 or len(list(dist.iterdir())) != 2:
            raise RuntimeError("Unexpected Python distribution set")
        wheel, sdist = wheels[0], sdists[0]
        report["artifacts"] = {p.name: sha(p) for p in (wheel, sdist)}
        repeated = {p.name: sha(p) for p in repeat.iterdir()}
        if repeated != report["artifacts"]:
            raise RuntimeError("Python distribution hashes differ between independent builds")
        report["reproducible"] = True
        report["sourceDateEpoch"] = build_info["sourceDateEpoch"]
        run("twine", [sys.executable, "-m", "twine", "check", "--strict",
                      str(wheel), str(sdist)], consumer)
        # The sdist must be self-contained for its shipped launcher tests.
        # Only extract regular files and directories from this freshly built
        # trusted distribution; reject paths escaping the single root.
        unpacked = scratch / "sdist"
        unpacked.mkdir()
        with tarfile.open(sdist, "r:gz") as tar:
            members = tar.getmembers()
            prefixes = {m.name.split("/")[0] for m in members}
            if len(prefixes) != 1 or any(
                not (m.isfile() or m.isdir()) or m.name.startswith("/")
                or any(part in ("", ".", "..") for part in m.name.split("/"))
                or "\\" in m.name or ":" in m.name for m in members
            ):
                raise RuntimeError("Unexpected sdist member")
            tar.extractall(unpacked, members=members)
        source_dist = unpacked / next(iter(prefixes))
        launch_tests = source_dist / "tests"
        if not (launch_tests / "test_cli.py").is_file() or {p.name for p in launch_tests.iterdir()} != {"test_cli.py"}:
            raise RuntimeError("Unexpected sdist test inventory")
        run("sdist-tests", [sys.executable, "-m", "unittest", "discover",
                            "-s", "tests", "-v"], source_dist)
        report["sdistLauncherTests"] = True
        # Create an isolated consumer using only the bundled ensurepip wheels.
        venv_dir = scratch / "venv"
        venv.EnvBuilder(with_pip=True).create(venv_dir)
        bin_dir = venv_dir / ("Scripts" if os.name == "nt" else "bin")
        py = bin_dir / ("python.exe" if os.name == "nt" else "python")
        run("wheel-install", [str(py), "-m", "pip", "install", "--no-index",
                              "--no-deps", str(wheel)], consumer)
        # A local npm install supplies the exact package that npx will resolve.
        pinned = scratch / "pinned.tgz"
        shutil.copyfile(archive, pinned)
        if sha(pinned) != args.sha256:
            raise RuntimeError("Copied npm archive mismatch")
        (consumer / "package.json").write_text(
            '{"name":"python-launcher-fixture","version":"0.0.0","private":true}', encoding="utf-8")
        # Locate npm-cli.js next to the resolved node/npm launcher on Windows.
        if os.name == "nt":
            npm_cli = Path(npm).parent / "node_modules/npm/bin/npm-cli.js"
            if not npm_cli.is_file():
                raise RuntimeError("Unsupported Windows npm layout")
            npm_cmd = [node, str(npm_cli)]
        else:
            npm_cmd = [npm]
        run("npm-install", npm_cmd + ["install", "--offline", "--ignore-scripts",
                                      "--no-audit", "--no-fund", "--no-package-lock",
                                      str(pinned)], consumer)
        installed = json.loads((consumer / "node_modules/lv24-opencode-consilium/package.json")
                               .read_text(encoding="utf-8"))
        if installed["version"] != version:
            raise RuntimeError("npm package version mismatch")
        meta = json.loads(run("wheel-metadata", [str(py), "-c",
            "import importlib.metadata as m,json; d=m.distribution('lv24-opencode-consilium'); "
            "print(json.dumps({'version':d.version,'requires':d.requires or [],"
            "'scripts':sorted(e.name for e in d.entry_points if e.group=='console_scripts')}))"],
            consumer))
        if meta != {"version": version, "requires": [],
                    "scripts": ["consilium", "consilium-mcp", "lv24-opencode-consilium"]}:
            raise RuntimeError("Unexpected installed wheel metadata")
        suffix = ".exe" if os.name == "nt" else ""
        for name in ("consilium", "lv24-opencode-consilium"):
            if version not in run(name, [str(bin_dir / (name + suffix)), "--version"], consumer):
                raise RuntimeError("Python CLI version mismatch")
        # Real Python console entrypoint -> npx -> installed npm MCP.
        init = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
                "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                           "clientInfo": {"name": "python-wheel-fixture", "version": "1"}}}
        ping = {"jsonrpc": "2.0", "id": 2, "method": "ping"}
        stdout = run("mcp", [str(bin_dir / ("consilium-mcp" + suffix))], consumer,
                     json.dumps(init) + "\n" + json.dumps(ping) + "\n")
        replies = [json.loads(line) for line in stdout.splitlines() if line.strip()]
        by_id = {r["id"]: r for r in replies}
        if (len(replies) != 2 or set(by_id) != {1, 2}
                or by_id[1]["result"]["serverInfo"]["version"] != version
                or by_id[2]["result"] != {}):
            raise RuntimeError("Python MCP reply mismatch")
        if not clean() or subprocess.check_output(
                ["git", "rev-parse", "HEAD"], cwd=root, text=True).strip() != head:
            raise RuntimeError("Source changed")
        report.update(status="passed", consoleScripts=3, mcpReplies=2,
                      runtimeDependencies=0, metadata=meta)
    except Exception as exc:
        report["failure"] = str(exc)
    finally:
        (evidence / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        shutil.rmtree(scratch, ignore_errors=True)
        print(json.dumps({**report, "evidenceDir": str(evidence)}))
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
