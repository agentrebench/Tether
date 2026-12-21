"""Mac-only shell integration and portable checks for automatic actions."""
from pathlib import Path
import subprocess
import sys
import threading
from unittest.mock import Mock

import pytest

from tether.tools import agent_access as access
from tether.tools.file_edit import FileEditTool
from tether.tools.file_write import FileWriteTool
from tether.tools.workspace import WorkspacePolicy


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "A project"
    root.mkdir()
    (root / "src").mkdir()
    (root / "src/main.py").write_text("print('hello')\n")
    (root / "two words.md").write_text("hello")
    (root / ".env").write_text("hidden")
    (root / "Local_Token.JSON").write_text("fixture")
    (root / "config").symlink_to(root / ".env")
    (root / "broken").symlink_to(root / "not-yet")
    (root / "alias").hardlink_to(root / ".env")
    (root / "outside").symlink_to(tmp_path)
    (root / "inside").symlink_to(root / "src")
    return root


@pytest.mark.parametrize("name", [
    "outside/data", "../file", "/tmp/data", ".git/hooks/prepare-commit-msg", ".ssh/config", ".env", "credentials.json",
    "id_rsa", "src/token.txt", "config", "broken", "alias", "inside/main.py", "a\u202eb", "a\nb", "~/file", "",
])
def test_no_inferred_grants_for_special_paths(project, name):
    with pytest.raises(ValueError):
        access.ordinary_path(project, name)
    assert not access.routine_edit(project, FileWriteTool(), {"file_path": name, "content": "text"})


def test_new_files_and_bounded_edits_only(project):
    write, edit = FileWriteTool(), FileEditTool()
    file = {"file_path": "src/main.py"}
    assert access.routine_edit(project, write, {"file_path": "new/hello.py", "content": "hello"})
    assert not access.routine_edit(project, write, {**file, "content": "replacement"})
    assert access.routine_edit(project, edit, {**file, "old_string": "hello", "new_string": "hi"})
    assert access.routine_edit(project, edit, {**file, "append": True, "new_string": "pass"})
    assert access.routine_edit(project, edit, {**file, "edits": [{"old_string": "hello", "new_string": "hi"}]})
    for op in ({"old_string": "hello", "new_string": ""}, {"old_string": "hello", "new_string": "a", "replace_all": True},
               {"start_line": 1, "end_line": 1, "new_string": "x"}, {"edits": [None]}, {"edits": [{"old_string": "hello"}]}):
        assert not access.routine_edit(project, edit, {**file, **op})
    assert (project / file["file_path"]).read_text() == "print('hello')\n"


mac = pytest.mark.skipif(sys.platform != "darwin" or not Path(access._SANDBOX).is_file(),
                         reason="uses the macOS project sandbox")


@mac
@pytest.mark.parametrize("command", [
    "rm -rf src", "git push --force", "git clean -fd", "git reset --hard", "git -c core.foo=1 status",
    "sudo ls", "cat .env", "cat config", "cat alias", "ls outside", "ls -R", "cat ../ignored",
    "ls; touch x", "pwd > file", "pwd\nrm file", "ls | sh", "cat $(pwd)", "ls `id`", "ls &", "pwd && env",
    "python3 -c pass", "node -e '0'", "pytest --collect-only --override-ini=addopts",
    "ls -la /", "wc -l /etc/passwd", "ls .git", "cd ..", "env", "curl example.org", "touch .env", "mkdir ../x",
    "test -f src/main.py -o -e ../file", "cat src/main.py --help", "touch src/main.py", "ls '​'", "ls '",
])
def test_unrecognized_or_sensitive_requests_always_review(project, command):
    for full in (False, True):
        assert access.automatic_command(project, {"command": command}, full) is None


@mac
def test_inspection_and_local_tasks_use_real_scoped_processes(project, monkeypatch):
    subprocess.run(["git", "init", "-q", str(project)], check=True)
    monkeypatch.setenv("BASH_ENV", str(project / "init.sh"))
    (project / "init.sh").write_text("touch inherited")
    shell = access.ProjectShell(WorkspacePolicy(project, True))
    for command in ("pwd", "ls -la src", "wc -l src/main.py", "cat 'two words.md'", "test -f src/main.py",
                    "head -n 1 src/main.py", "tail -n 1 src/main.py", "git status --short"):
        args = {"command": command}
        direct = access.automatic_command(project, args, False)
        assert direct and "bash" not in direct and "-c" not in direct[:3]
        assert access.automatic_command(project, dict(args, run_in_background=True), True) is None
        shell.authorize(args, direct)
        result = shell.execute(args)
        assert not result.is_error and result.metadata["exit_code"] == 0, result.content
        assert shell.execute(args).is_error  # no replay
    for command in ("mkdir -p out", "touch marker"):
        args = {"command": command}
        assert access.automatic_command(project, args, False) is None
        plan = access.automatic_command(project, args, True)
        assert plan
        shell.authorize(args, plan)
        assert not shell.execute(args).is_error
    assert (project / "out").is_dir() and (project / "marker").is_file()
    assert not (project / "inherited").exists()


@mac
def test_local_tests_cannot_edit_project_read_secrets_or_inherit_environment(project, monkeypatch):
    if not (access._TOOLS / "python3").is_file():
        pytest.skip("Command Line Tools Python missing")
    (project.parent / "unrelated").write_text("must stay outside")
    monkeypatch.setenv("TETHER_QA_PRIVATE", "fixture")
    (project / "test_scoped.py").write_text("""
import os, tempfile, unittest
from pathlib import Path
class Scoped(unittest.TestCase):
    def test_limits(self):
        self.assertNotIn("TETHER_QA_PRIVATE", os.environ)
        for name in (".env", "config", "Local_Token.JSON", "../unrelated"):
            with self.assertRaises(PermissionError):
                Path(name).read_text()
        with self.assertRaises(PermissionError):
            Path("src/main.py").write_text("replaced")
        with self.assertRaises(PermissionError):
            Path("two words.md").unlink()
        with tempfile.NamedTemporaryFile() as file:
            file.write(b"temporary")
""")
    args = {"command": "python3 -m unittest"}
    shell = access.ProjectShell(WorkspacePolicy(project, True))
    assert access.automatic_command(project, args, False) is None
    plan = access.automatic_command(project, args, True)
    assert plan
    shell.authorize(args, plan)
    result = shell.execute(args)
    assert not result.is_error and "Ran 1 test" in result.content, result.content
    assert (project / "src/main.py").read_text() == "print('hello')\n"


def test_no_unsandboxed_retry_or_stale_decision(project, monkeypatch):
    shell = access.ProjectShell(WorkspacePolicy(project, True))
    spawn = Mock(side_effect=OSError("missing"))
    monkeypatch.setattr(subprocess, "Popen", spawn)
    args = {"command": "ls"}
    shell.authorize(args, ["sandbox"])
    assert shell.execute({"command": "other"}).is_error
    shell.authorize(args, ["sandbox"])
    stop = threading.Event()
    stop.set()
    assert shell.execute_with_cancel(args, stop).is_error
    spawn.assert_not_called()
    shell.authorize(args, ["sandbox"])
    assert shell.execute(args).is_error
    spawn.assert_called_once()
    monkeypatch.setattr(access, "_SANDBOX", str(project / "missing"))
    assert access.automatic_command(project, args, True) is None
