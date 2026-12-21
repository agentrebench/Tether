"""Opt-in, resumable installation of the Mac app's tested Qwen4 model and runtime."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile


@dataclass(frozen=True)
class Download:
    url: str
    size: int
    sha256: str

    @property
    def name(self) -> str:
        return self.url.rsplit("/", 1)[-1]


MODEL = "Qwen4-35B-A3B-GGUF"
REVISION = "3260a77d6f04ad2a5b227b1915b6a1d148140fad"
BASE = f"https://huggingface.co/unsloth/{MODEL}/resolve/{REVISION}/UD-IQ2_XS"
SHARDS = (
    Download(f"{BASE}/Qwen4-35B-A3B-UD-IQ2_XS-00001-of-00002.gguf", 12_954_108_000,
             "790e2aa968be66f52fd0a0c0d34d41f7f4c1695e63bdb6e72212027076a2b155"),
    Download(f"{BASE}/Qwen4-35B-A3B-UD-IQ2_XS-00002-of-00002.gguf", 11_520_258_240,
             "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4"),
)
RUNTIME = Download(
    "https://github.com/ggml-org/llama.cpp/releases/download/b13581/llama-b13581-bin-macos-arm64.tar.gz",
    17_884_709, "e7d2987f02ab75cd3d26a7fcdb5a342dc0598171625d631b4da5dd0fd1847fe7",
)


def _size(path: Path) -> int:
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError(f"Expected a regular file at {path}.")
    return path.stat().st_size if path.exists() else 0


def _download(item: Download, directory: Path) -> Path:
    """Keep partial data across interruptions. Never replace a completed file."""
    target = directory / item.name
    partial = directory / (item.name + ".part")
    _size(target)
    path = target if target.exists() else partial
    offset = _size(path)
    if path == partial and offset < item.size:
        if path.exists() and path.stat().st_nlink != 1:
            raise ValueError(f"Refusing to write a shared file at {path}.")
        print(f"Downloading {item.name} ({offset:,} of {item.size:,} bytes already present)", flush=True)
        subprocess.run([
            "/usr/bin/curl", "-q", "--fail", "--location", "--proto", "=https",
            "--proto-redir", "=https", "--progress-bar", "--show-error",
            "--retry", "2", "--connect-timeout", "30", "--max-time", "21600",
            "--max-filesize", str(item.size), "--continue-at", "-", "--output", str(partial), item.url,
        ], check=True)
    print(f"Checking SHA-256 of {item.name}…", flush=True)
    if _size(path) != item.size:
        raise ValueError(f"Unexpected size at {path}. Check the file before retrying.")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(4 * 1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != item.sha256:
        raise ValueError(f"Checksum mismatch. Move {path} aside and run setup again.")
    if path == partial:
        # Linking fails if another program created the destination during the download.
        target.hardlink_to(partial)
        partial.unlink()
    return target


def _check_runtime(binary: Path) -> None:
    result = subprocess.run([str(binary), "--version"], timeout=30, check=True,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if "build 13581" not in result.stdout or "50283ac" not in result.stdout:
        raise ValueError(f"Expected llama.cpp b13581. Existing runtime left unchanged at {binary}.")


def _runtime(root: Path, preferred: Path) -> None:
    destination = root / "llama.cpp/build/bin"
    if preferred.exists() or os.environ.get("TETHER_LLAMA_CPP_DIR"):
        _check_runtime(preferred)
        return
    if (destination / "llama-server").is_file():
        _check_runtime(destination / "llama-server")
        return
    if destination.exists() or destination.is_symlink():
        raise ValueError(f"Existing runtime directory left unchanged at {destination}.")
    cache = root / "downloads"
    cache.mkdir(exist_ok=True)
    archive = _download(RUNTIME, cache)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp) / "bin"
        stage.mkdir()
        # The verified release has flat libraries and relative symlinks beside the server.
        subprocess.run(["/usr/bin/tar", "-xzf", str(archive), "-C", str(stage), "--strip-components=1",
                        "llama-b13581/llama-server", "llama-b13581/lib*.dylib", "llama-b13581/LICENSE"],
                       check=True, timeout=60)
        _check_runtime(stage / "llama-server")
        stage.rename(destination)


def _settings(path: Path) -> dict:
    _size(path)
    settings = json.loads(path.read_text()) if path.exists() else {}
    if not isinstance(settings, dict) or not isinstance(settings.get("gguf_dirs", []), list):
        raise ValueError(f"Check the format of {path}. Settings were left unchanged.")
    return settings


def _configure(path: Path, model: Path) -> None:
    # Re-read after the long download so other preferences are preserved.
    settings = _settings(path)
    settings["model_path"] = str(model)
    folders = settings.setdefault("gguf_dirs", [])
    if str(model.parent) not in folders:
        folders.append(str(model.parent))
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        staged = Path(tmp) / path.name
        staged.write_text(json.dumps(settings, indent=2) + "\n")
        staged.chmod(0o600)
        staged.replace(path)


def _install(root: Path, preferred: Path) -> None:
    config = root / "config.json"
    previous = Path(str(_settings(config).get("model_path") or "")).expanduser()
    folder = root / "models" / MODEL
    if previous.name == SHARDS[0].name and all((previous.parent / s.name).is_file() for s in SHARDS):
        folder = previous.parent
    folder.mkdir(parents=True, exist_ok=True)
    remaining = sum(max(0, s.size - _size(folder / (s.name + ".part")))
                    for s in SHARDS if not (folder / s.name).exists())
    if remaining and shutil.disk_usage(folder).free < remaining + 256_000_000:
        raise ValueError(f"Free up at least {(remaining + 256_000_000) / 1e9:.2f} GB for Qwen4 and llama.cpp.")
    _runtime(root, preferred)
    for item in SHARDS:
        _download(item, folder)
    _configure(config, folder / SHARDS[0].name)


def setup_qwen4(root: Path, preferred: Path) -> int:
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        print("Qwen4 setup requires an Apple silicon Mac. Use tether setup for other platforms.", file=sys.stderr)
        return 1
    import fcntl

    try:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with (root / ".qwen4.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("Qwen4 setup is already running.", file=sys.stderr)
                return 1
            _install(root.resolve(), preferred)
    except KeyboardInterrupt:
        print("\nStopped. Run the same command again to resume.", file=sys.stderr)
        return 130
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        print(f"Qwen4 setup stopped. {exc}\nRun the same command again to resume.", file=sys.stderr)
        return 1
    print("Qwen4 35B is ready. Open Tether or click Retry, then press ⌘1.")
    return 0
