"""Local builds must never replace a different Tether build's privacy grant."""
import importlib
from pathlib import Path
import plistlib
import subprocess
from unittest.mock import Mock

import pytest


@pytest.fixture
def packaging(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "scripts"))
    module = importlib.import_module("build_macos_app")
    monkeypatch.setattr(module, "run", Mock())
    return module


def test_development_and_local_app_privacy_domains_are_separate(packaging):
    release = packaging.bundle_id("Developer ID Application", distribution=True)
    assert release == "ai.tether.desktop"
    assert packaging.bundle_id("-", distribution=True) == release
    assert packaging.bundle_id("Developer ID Application") == release
    preview = packaging.bundle_id("-", development=True)
    development = packaging.bundle_id("Apple Development", development=True)
    assert development == "ai.tether.desktop.development"
    assert development == packaging.bundle_id("another Apple Development certificate", development=True)
    assert len({release, development, preview, packaging.bundle_id("-")}) == 4


def test_local_development_uses_key_once_and_no_timestamp_service(packaging, tmp_path):
    app = tmp_path / "Tether.app"
    packaging.sign_local_app(app, "Apple Development", development=True)
    calls = [call.args for call in packaging.run.call_args_list]
    assert [args[-1].name for args in calls] == ["tether", "btop", "Tether.app", "Tether.app"]
    assert [args[3] for args in calls[:3]] == ["-", "-", "Apple Development"]
    assert "--timestamp=none" in calls[2] and "--entitlements" in calls[2]
    assert all("--timestamp" not in args for args in calls)
    assert calls[-1] == ("/usr/bin/codesign", "--verify", "--deep", "--strict", app)


def test_cancelled_keychain_request_does_not_retry_or_downgrade(packaging, tmp_path):
    packaging.run.side_effect = [None, None, subprocess.CalledProcessError(1, "codesign")]
    with pytest.raises(subprocess.CalledProcessError):
        packaging.sign_local_app(tmp_path / "Tether.app", "Apple Development", development=True)
    assert packaging.run.call_count == 3


def test_distribution_preserves_signing_contract_and_folder_descriptions(packaging, tmp_path):
    packaging.sign_local_app(tmp_path / "Tether.app", "Developer ID Application", development=False)
    for call in packaging.run.call_args_list[:3]:
        assert "Developer ID Application" in call.args and "--timestamp" in call.args
        assert "--timestamp=none" not in call.args
    info = plistlib.loads((packaging.ROOT / "native/macos/Info.plist").read_bytes())
    for folder in ("Documents", "Downloads", "Desktop"):
        assert info[f"NS{folder}FolderUsageDescription"]
