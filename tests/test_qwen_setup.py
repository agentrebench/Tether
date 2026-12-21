"""Exercise Mac setup using tiny files without network or installed model access."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
from types import SimpleNamespace

import pytest

from tether import cli
from tether.core import qwen_setup as setup
from tether.core.config import TetherConfig


def test_qwen_setup_is_explicit_and_pinned():
    parser = cli.build_parser()
    assert not parser.parse_args(["setup"]).qwen4
    assert parser.parse_args(["setup", "--qwen4"]).qwen4
    assert sum(item.size for item in setup.SHARDS) == 24_474_366_240
    assert all(setup.REVISION in item.url for item in setup.SHARDS)
    assert all(len(bytes.fromhex(item.sha256)) == 32 for item in (*setup.SHARDS, setup.RUNTIME))


@pytest.fixture
def install(tmp_path, monkeypatch):
    root = tmp_path / "tether config"
    root.mkdir()
    downloads = []
    data = {"1.gguf": b"GGUF first", "2.gguf": b"GGUF second", "runtime.tar.gz": b"tarball"}

    def item(name):
        content = data[name]
        return setup.Download("https://example.invalid/" + name, len(content), hashlib.sha256(content).hexdigest())

    def run(args, **kwargs):
        assert kwargs["check"] is True
        if args[0] == "/usr/bin/curl":
            assert args[1] == "-q" and args[args.index("--continue-at") + 1] == "-"
            assert args[args.index("--proto-redir") + 1] == "=https"
            assert args[args.index("--proto") + 1] == "=https"
            path = Path(args[args.index("--output") + 1])
            content = data[args[-1].rsplit("/", 1)[-1]]
            assert int(args[args.index("--max-filesize") + 1]) == len(content)
            with path.open("ab") as stream:
                downloads.append((path.name, stream.tell()))
                stream.write(content[stream.tell():])
        elif args[0] == "/usr/bin/tar":
            assert Path(args[2]).read_bytes() == data["runtime.tar.gz"]
            assert args[-3:] == ["llama-b13581/llama-server", "llama-b13581/lib*.dylib", "llama-b13581/LICENSE"]
            stage = Path(args[args.index("-C") + 1])
            (stage / "llama-server").write_text("fixture")
        else:
            assert args[1:] == ["--version"] and Path(args[0]).read_text() == "fixture"
            return SimpleNamespace(stdout="version: 1.2.0-dev (build 13581, commit 50283ac0e)")

    monkeypatch.delenv("TETHER_LLAMA_CPP_DIR", raising=False)
    monkeypatch.setattr(setup.platform, "system", lambda: "Darwin")
    monkeypatch.setattr(setup.platform, "machine", lambda: "arm64")
    monkeypatch.setattr(setup, "SHARDS", (item("1.gguf"), item("2.gguf")))
    monkeypatch.setattr(setup, "RUNTIME", item("runtime.tar.gz"))
    monkeypatch.setattr(setup.subprocess, "run", run)
    monkeypatch.setattr(setup.shutil, "disk_usage", lambda path: SimpleNamespace(free=1_000_000_000))
    monkeypatch.setattr(cli, "CONFIG_DIR", root)
    monkeypatch.setattr(cli, "LLAMA_SERVER_BIN", root / "llama.cpp/build/bin/llama-server")
    model = root / "models" / setup.MODEL
    model.mkdir(parents=True)
    return SimpleNamespace(root=root, model=model, config=root / "config.json", downloads=downloads,
                           run=lambda: cli.cmd_setup(cli.build_parser().parse_args(["setup", "--qwen4"])))


def test_resumes_checks_and_keeps_provider_settings(install):
    saved = {"provider": "codex", "gguf_dirs": ["existing"], "future": {"nested": True}}
    install.config.write_text(json.dumps(saved))
    (install.model / "1.gguf.part").write_bytes(b"GGUF")
    (install.model / "2.gguf.part").write_bytes(b"GGUF second")
    assert install.run() == 0
    assert install.downloads == [("runtime.tar.gz.part", 0), ("1.gguf.part", 4)]
    assert not list(install.model.glob("*.part"))
    assert (install.model / "1.gguf").read_bytes() == b"GGUF first"
    assert install.config.stat().st_mode & 0o777 == 0o600
    assert install.run() == 0 and len(install.downloads) == 2
    assert json.loads(install.config.read_text()) == dict(saved, gguf_dirs=["existing", str(install.model)],
                                                         model_path=str(install.model / "1.gguf"))


def test_ready_on_fresh_config(install):
    assert install.run() == 0
    assert TetherConfig.load(install.config).model_path == str(install.model / "1.gguf")
    assert cli.find_llama_server() == cli.LLAMA_SERVER_BIN
    assert not any(name.startswith("api") for name in json.loads(install.config.read_text()))


@pytest.mark.parametrize("filename", ["2.gguf", "2.gguf.part"])
def test_checksum_failure_never_overwrites_previous_selection(install, filename):
    install.config.write_text('{"model_path": "other.gguf"}')
    path = install.model / filename
    path.write_bytes(b"GGUF seconX")
    assert install.run() == 1
    assert path.read_bytes() == b"GGUF seconX"
    assert install.config.read_text() == '{"model_path": "other.gguf"}'


def test_bad_archive_never_extracted(install):
    (install.root / "downloads").mkdir()
    (install.root / "downloads/runtime.tar.gz").write_bytes(b"invalid")
    assert install.run() == 1
    assert not cli.LLAMA_SERVER_BIN.exists() and not install.config.exists()
    assert not install.downloads


@pytest.mark.parametrize("link", [os.link, os.symlink])
def test_cannot_resume_into_another_file(install, link):
    other = install.root / "original"
    other.write_bytes(b"GG")
    link(other, install.model / "1.gguf.part")
    assert install.run() == 1
    assert other.read_bytes() == b"GG" and not install.config.exists()


def test_no_room_or_invalid_settings_stop_before_download(install, monkeypatch):
    install.config.write_text("{broken")
    assert install.run() == 1 and install.config.read_text() == "{broken"
    install.config.write_text("{}")
    monkeypatch.setattr(setup.shutil, "disk_usage", lambda path: SimpleNamespace(free=0))
    assert install.run() == 1 and not install.downloads and install.config.read_text() == "{}"


def test_incompatible_runtime_is_preserved(install, monkeypatch):
    cli.LLAMA_SERVER_BIN.parent.mkdir(parents=True)
    cli.LLAMA_SERVER_BIN.write_text("custom")
    monkeypatch.setattr(setup.subprocess, "run", lambda *a, **kw: SimpleNamespace(stdout="build 12"))
    assert install.run() == 1 and cli.LLAMA_SERVER_BIN.read_text() == "custom"
    assert not install.config.exists()


def test_concurrent_setup_is_rejected(install):
    import fcntl
    with (install.root / ".qwen4.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert install.run() == 1 and not install.downloads
    assert install.run() == 0


@pytest.mark.parametrize("error,code", [(KeyboardInterrupt(), 130), (subprocess.CalledProcessError(18, "curl"), 1)])
def test_aborted_transfer_leaves_resume_data(install, monkeypatch, error, code):
    def stop(args, **kwargs):
        Path(args[args.index("--output") + 1]).write_bytes(b"tar")
        raise error

    with monkeypatch.context() as patch:
        patch.setattr(setup.subprocess, "run", stop)
        assert install.run() == code and not install.config.exists()
    assert install.run() == 0 and install.downloads[0] == ("runtime.tar.gz.part", 3)


def test_unsupported_mac_never_downloads(install, monkeypatch):
    monkeypatch.setattr(setup.platform, "machine", lambda: "x86_64")
    assert install.run() == 1 and not install.downloads
