"""Real project memory and active shell boundaries in the resident worker."""
import io
import json
from pathlib import Path
import subprocess
import threading
from unittest.mock import Mock

import pytest

from tether import app_bridge, resident
from tether.core.codebase_model import service
from tether.core.config import TetherConfig
from tether.core.models import Message
from tether.engine.query_engine import TurnResult
from tether.session import memory
from tether.session.terminal_context import ProjectNotes, snapshot


@pytest.fixture
def terminal(tmp_path, monkeypatch):
    root = tmp_path / "scratch"
    root.mkdir()
    monkeypatch.chdir(root)
    for module in (app_bridge, resident):
        monkeypatch.setattr(module, "SCRATCH_WORKSPACE", root)
    for module in (app_bridge, memory, service):
        monkeypatch.setattr(module, "CONFIG_DIR", tmp_path / "settings")
    monkeypatch.setattr(memory, "MEMORY_DIR", tmp_path / "settings" / "projects")
    config = resident.local_config(TetherConfig(codebase_model_enabled=True), str(tmp_path / "agent.sock"))
    worker = resident.Assistant(root, config, io.StringIO())
    monkeypatch.setattr(worker, "_load", Mock(return_value=True))
    yield worker
    worker.handle({"v": 1, "type": "shutdown"})


def bind(worker, path, pane=1, recent="", remember=True):
    worker._bind_terminal({"pane": pane, "folder": str(path), "memory": remember, "terminal": recent})


def ask(worker, prompt):
    return worker._submit_prompt(prompt, threading.Event(), []).output


def context(content):
    return json.loads(content.rsplit("\n", 1)[-1])


def test_overview_reads_current_files_even_without_tools(terminal, tmp_path, monkeypatch):
    folder = tmp_path / "A test project"
    folder.mkdir()
    (folder / "folder").mkdir()
    (folder / "README.md").write_text("# Tide data\nAPI_KEY=private98765\nCurrent totals\n" + "abc " * 2000)
    for name in (".env", ".hidden", "credentials.txt", "auth_token", "main.pem", "id_ed25519"):
        (folder / name).write_text("sensitive")
    (folder / "outside").symlink_to(tmp_path)
    bind(terminal, folder, recent="Exit 0\nColor: blue\nACCESS_TOKEN=abcdefg")
    assert not terminal.engine.tools.names()
    monkeypatch.setattr(terminal.engine, "submit", lambda *a, **kw: TurnResult("ok"))
    ask(terminal, "Explain this directory")
    data = context(terminal.engine.messages[0].content)
    assert data["current_directory"] == str(folder) and Path.cwd() == folder
    assert data["visible_entries_sample"] == ["folder/", "README.md"]
    assert data["readme_excerpt"].startswith("# Tide data\nCurrent totals")
    assert len(data["readme_excerpt"]) <= 1200
    assert data["last_completed_terminal_command"] == "Exit 0\nColor: blue"
    (folder / "new.py").write_text("print('new')")
    (folder / "README.md").unlink()
    (tmp_path / "sensitive").write_text("do not read")
    (folder / "README.md").symlink_to(tmp_path / "sensitive")
    ask(terminal, "Overview?")
    data = context(terminal.engine.messages[0].content)
    assert data["visible_entries_sample"] == ["folder/", "new.py"]
    assert "readme_excerpt" not in data and "last_completed_terminal_command" not in data


def test_different_panes_and_private_chats_have_separate_histories(terminal, tmp_path):
    bind(terminal, tmp_path)
    terminal.engine.messages.extend([Message(role="user", content="first chat"),
                                     Message(role="tool", content="internal tool data")])
    bind(terminal, tmp_path, pane=2)
    assert len(terminal.engine.messages) == 1
    terminal.engine.messages.append(Message(role="user", content="second chat"))
    bind(terminal, tmp_path, remember=False)
    assert len(terminal.engine.messages) == 1 and terminal._notes is None
    assert "Memory on" in ask(terminal, "/remember a private note")
    assert "Memory on" in ask(terminal, "/memory")
    bind(terminal, tmp_path)
    assert [m.content for m in terminal.engine.messages[1:]] == ["first chat"]
    bind(terminal, tmp_path, pane=2)
    assert terminal.engine.messages[-1].content == "second chat"
    for n in range(3, 16):
        bind(terminal, tmp_path, pane=n)
    assert len(terminal._history) == 8


def test_git_root_shares_notes_with_subfolders_but_does_not_grant_parent_access(terminal, tmp_path):
    root = tmp_path / "app"
    src = root / "src"
    src.mkdir(parents=True)
    (root / "other.txt").write_text("not in src")
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    bind(terminal, root)
    assert "Saved" in ask(terminal, "Remember that the project nickname is Silverfin")
    assert "already" in ask(terminal, "/remember the project nickname is Silverfin")
    assert "couldn’t" in ask(terminal, "remember that API_KEY=neverwrite123")
    assert "neverwrite123" not in ask(terminal, "/memory")
    assert "Silverfin" in ask(terminal, "/memory")
    assert len(terminal.engine.messages) == 1
    terminal._load.assert_not_called()
    bind(terminal, src)
    assert "Silverfin" in ask(terminal, "/memory")
    terminal._change_mode(True)
    tools = terminal.engine.tools
    assert tools.get("bash").workspace.root == src
    assert tools.get("file_read").execute({"file_path": "../other.txt"}).is_error
    assert tools.get("file_write").execute({"file_path": "../escape", "content": "x"}).is_error
    assert not (root / "escape").exists()
    assert tools.get("model_query") is None
    bind(terminal, tmp_path)
    assert "Silverfin" not in ask(terminal, "/memory")
    assert not memory.global_memory_path().exists()


def test_memory_is_project_scoped_and_edits_update_persistent_index(terminal, tmp_path):
    root = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    bind(terminal, root)
    terminal._change_mode(True)
    assert terminal.engine.tools.get("model_query") and terminal.codebase_model is None
    (root / "model.py").write_text("def sum_tides(a, b): return a + b\n")
    terminal.engine.on_edit_hook("model.py")
    assert terminal.codebase_model.store.get_file_hash("model.py")
    assert "model.py" in terminal._notes.recall("what changed?")["past_work"]
    terminal.config.memory_auto_update = False
    (root / "safe.py").write_text("pass\n")
    terminal.engine.on_edit_hook("safe.py")
    assert "safe.py" not in terminal._notes.recall("recent work")["past_work"]
    bind(terminal, root, remember=False)
    assert terminal.codebase_model is None and terminal.engine.tools.get("model_query") is None
    assert "past_work" not in context(snapshot(root, "what changed?", "", terminal._notes))
    bind(terminal, root)
    assert terminal._index().store.get_file_hash("model.py")
    assert "model.py" in terminal._notes.recall("what changed?")["past_work"]


def test_preference_and_learning_never_copy_global_notes_or_raw_terminal_data(terminal, tmp_path, monkeypatch):
    path = memory.global_memory_path()
    path.parent.mkdir(exist_ok=True)
    path.write_text("- unrelated global note")
    bind(terminal, tmp_path, recent="a transient command")
    terminal.engine.messages.extend([Message(role="user", content="We prefer pnpm for this package."),
                                     Message(role="assistant", content="Got it.")])
    terminal._learnable = True
    terminal._learn_from_turn_async(terminal.engine)
    notes = ProjectNotes(tmp_path)
    assert "pnpm" in notes.existing()
    assert "global note" not in notes.existing() and "transient" not in notes.existing()
    notes.add([("user", "Prefer strict type checking."), ("user", "secret value here")])
    assert "strict type" in notes.existing() and "secret" not in notes.existing()
    assert path.read_text() == "- unrelated global note"
    assert terminal._learning is None


@pytest.mark.parametrize("extra", [{"pane": True}, {"pane": 0}, {"memory": "no"}, {"terminal": "x"*4097},
                                   {"folder": "."}, {"folder": "relative/path"}])
def test_invalid_terminal_bindings_preserve_the_original_workspace(terminal, tmp_path, extra):
    original = Path.cwd()
    with pytest.raises(ValueError):
        terminal._bind_terminal({"pane": 1, "folder": str(tmp_path), **extra})
    assert original == Path.cwd() == terminal.project


def test_failed_rebind_keeps_the_old_tools_and_directory(terminal, tmp_path, monkeypatch):
    first, second = tmp_path / "first", tmp_path / "second"
    first.mkdir()
    second.mkdir()
    bind(terminal, first)
    terminal._change_mode(True)
    previous = terminal.engine
    monkeypatch.setattr(terminal, "_build_engine", Mock(side_effect=OSError("directory unavailable")))
    with pytest.raises(OSError):
        bind(terminal, second, pane=2)
    assert terminal.engine is previous and terminal.engine.tools.get("bash").workspace.root == first
    assert Path.cwd() == terminal.project == first and terminal._pane == 1


def test_busy_turn_refuses_retargeting_and_implicit_followups(terminal, tmp_path):
    bind(terminal, tmp_path)
    terminal._busy = True
    terminal.handle({"type": "submit", "id": 1, "v": 1, "enabled": False, "prompt": "other",
                     "scope": {"pane": 2, "folder": str(tmp_path.parent)}})
    assert terminal._pane == 1 and terminal.project == tmp_path
    terminal._busy = False
    with pytest.raises(ValueError):
        terminal.handle({"type": "submit", "id": 2, "v": 1, "enabled": False, "prompt": "missing scope"})


def test_only_tool_status_and_exit_code_are_forwarded_for_reviewed_actions():
    output = io.StringIO()
    writer = resident.AssistantWriter(output)
    writer.send({"type": "turn_delta", "kind": "tool_done", "tool": "bash", "id": "1",
                 "is_error": True, "tool_output_preview": "private output",
                 "metadata": {"exit_code": 42, "cwd": "private path"}})
    assert json.loads(output.getvalue()) == {
        "v": 1, "type": "turn_delta", "kind": "tool_done", "id": "1",
        "tool": "bash", "ok": False, "exit_code": 42, "text": "",
    }


def test_first_codebase_query_uses_existing_bounded_model_without_following_links(terminal, tmp_path):
    root = tmp_path / "code"
    subprocess.run(["git", "init", "-q", str(root)], check=True)
    (root / "app.py").write_text("def tidal_height(): return 42\n")
    (root / ".hidden.py").write_text("def hidden(): pass\n")
    (root / "credentials.py").write_text("def credentials(): pass\n")
    (root / "large.py").write_text(" " * 300000)
    outside = tmp_path / "external.py"
    outside.write_text("def private_function(): pass\n")
    (root / "alias.py").symlink_to(outside)
    bind(terminal, root)
    terminal._change_mode(True)
    assert terminal.codebase_model is None
    result = terminal.engine.tools.get("model_query").execute({"action": "architecture"})
    assert not result.is_error and "empty (not built" not in result.content
    store = terminal.codebase_model.store
    assert store.get_file_hash("app.py")
    for name in ("alias.py", ".hidden.py", "credentials.py", "large.py"):
        assert store.get_file_hash(name) is None


def test_sensitive_file_and_alias_require_review_but_normal_file_uses_read_preference(terminal, tmp_path, monkeypatch):
    bind(terminal, tmp_path)
    terminal._change_mode(True)
    assert terminal.engine.permissions.needs_approval("file_read")
    (tmp_path / "main.py").write_text("pass")
    (tmp_path / ".env").write_text("sensitive")
    (tmp_path / "readme").symlink_to(tmp_path / ".env")
    approve = Mock(return_value=False)
    monkeypatch.setattr(app_bridge.AppBridgeServer, "_request_approval", approve)
    assert terminal._request_approval("file_read", {"file_path": "main.py"})
    approve.assert_not_called()
    for name in (".env", "readme"):
        assert not terminal._request_approval("file_read", {"file_path": name})
    assert approve.call_count == 2
    terminal.config.auto_approve_reads = False
    assert not terminal._request_approval("file_read", {"file_path": "main.py"})
    assert approve.call_count == 3
