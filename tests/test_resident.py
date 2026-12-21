"""Capability, lifecycle and wire-protocol checks for the built-in Mac agent."""
import copy
import io
import json
from pathlib import Path
import threading
from unittest.mock import Mock

import pytest

from tether import app_bridge, resident
from tether.cli import build_parser
from tether.core.config import TetherConfig
from tether.core.models import Message, UsageSummary
from tether.engine.query_engine import TurnResult


def frames(stream):
    return [json.loads(line) for line in stream.getvalue().splitlines()]


@pytest.fixture
def agent(tmp_path, monkeypatch):
    root = tmp_path / "scratch"
    root.mkdir()
    monkeypatch.chdir(root)
    for module in (app_bridge, resident):
        monkeypatch.setattr(module, "SCRATCH_WORKSPACE", root)
    binary = tmp_path / "llama-server"
    binary.touch()
    monkeypatch.setattr(resident, "find_llama_server", lambda: binary)
    model = tmp_path / "Qwen4-35B-test.gguf"
    model.touch()
    settings = TetherConfig(provider="codex", api_key="do-not-copy", api_keys={"other": "hidden"},
                            api_model="saved", context_size=900_000, local_context_size=16384,
                            auto_approve_edits=True, auto_approve_bash=True, model_path=str(model))
    original = copy.deepcopy(settings)
    config = resident.local_config(settings, str(tmp_path / "agent.sock"))
    assert settings == original
    output = io.StringIO()
    worker = resident.Assistant(root, config, output)
    worker.events = lambda: frames(output)
    worker.command = lambda name, **fields: worker.handle({"v": 1, "type": name, **fields})
    yield worker
    if not worker._shutdown.is_set():
        worker.command("shutdown")


def test_native_worker_starts_without_credentials_provider_discovery_or_model(agent, monkeypatch):
    assert build_parser().parse_args(["native-app", "assistant"]).action == "assistant"
    assert not agent.config.is_remote and agent.config.context_size == 16384
    assert agent.config.parallel_slots == 1
    assert not agent.config.api_keys and not agent.config.api_key
    assert not agent.config.codebase_model_enabled
    assert isinstance(agent.engine.backend, resident.LocalBackend)
    monkeypatch.setattr(app_bridge, "provider_catalog", Mock(side_effect=AssertionError))
    monkeypatch.setattr(resident.subprocess, "Popen", Mock(side_effect=AssertionError))
    agent.input_stream = io.BytesIO(b'{"v":1,"type":"shutdown"}\n')
    assert agent.serve() == 0
    assert agent.events() == [
        {"v": 1, "type": "ready", "enabled": False, "folder": "", "model": "Qwen4 35B"},
        {"v": 1, "type": "goodbye"},
    ]


def test_mode_switch_changes_actual_capabilities_and_preserves_chat(agent):
    agent.engine.messages.append(Message(role="user", content="previous question"))
    assert agent.engine.tools.names() == [] and agent.permissions.blocks("bash")
    agent.command("mode", enabled=True)
    assert {"file_write", "file_edit", "file_read", "bash", "ask_user"} <= set(agent.engine.tools.names())
    assert "agent" not in agent.engine.tools.names()
    assert agent.engine.messages[-1].content == "previous question"
    for tool in ["file_write", "file_edit", "bash", "web_fetch", "skill_manage"]:
        assert agent.permissions.needs_approval(tool)
    close = Mock()
    agent.engine.tools.close_callbacks.append(close)
    agent.command("mode", enabled=False)
    close.assert_called_once()
    assert not agent.engine.tools.definitions()
    assert agent.permissions.blocks("file_write") and agent.permissions.blocks("new_tool")
    assert agent.engine.messages[-1].content == "previous question"
    assert not agent._request_approval("bash", {"command": "echo test"})


def test_folder_grant_is_explicit_and_different_projects_do_not_share_history(agent, tmp_path):
    first, second = tmp_path / "one", tmp_path / "two"
    first.mkdir()
    second.mkdir()
    (second / "test").write_text("not for first project")
    (first / "outside").symlink_to(second)
    agent.command("mode", enabled=True)
    agent.engine.messages.append(Message(role="user", content="do the task"))
    agent.command("workspace", folder=str(first))
    assert Path.cwd() == first and not agent.engine.general_session
    assert agent.engine.messages[-1].content == "do the task"
    assert agent.engine.tools.get("file_read").execute({"file_path": "outside/test"}).is_error
    agent.command("workspace", folder=str(second))
    assert len(agent.engine.messages) == 1 and agent.project == second
    agent.command("workspace", folder="")
    assert agent.engine.general_session and Path.cwd() == app_bridge.SCRATCH_WORKSPACE
    agent.command("reset")
    assert not agent.engine.tools.names() and not agent.enabled


def test_invalid_commands_scope_and_duplicate_ids_fail_closed(agent, monkeypatch):
    malicious = [{"type": "submit", "id": 1, "enabled": False, "prompt": "replay"},
                 {"type": "configure_runtime", "provider": "remote", "v": 1},
                 {"type": "command", "v": 1, "command": "/run"},
                 {"type": "mode", "enabled": 1, "v": 1},
                 {"type": "approval_response", "decision": "allow_session", "v": 1},
                 {"type": "submit", "prompt": "x", "id": 1, "enabled": True, "v": 1},
                 {"type": "submit", "prompt": "x" * 8193, "id": 1, "enabled": False, "v": 1}]
    submit = Mock()
    monkeypatch.setattr(agent, "_start_submit", submit)
    for command in malicious:
        with pytest.raises(ValueError):
            agent.handle(command)
    submit.assert_not_called()
    payload = {"id": 1, "prompt": "hi", "enabled": False, "attachments": [{"path": "/outside"}]}
    agent.command("submit", **payload)
    with pytest.raises(ValueError):
        agent.command("submit", **payload)
    submit.assert_called_once_with({"id": "1", "prompt": "hi"})


def test_stream_redaction_does_not_emit_diagnostics_credentials_or_reasoning():
    target = io.StringIO()
    writer = resident.AssistantWriter(target)
    for kind in ["thinking", "tool_done", "tool_code"]:
        writer.send({"type": "turn_delta", "kind": kind, "text": "PRIVATE", "id": "1",
                     "metadata": {"key": "PRIVATE"}, "tool_output_preview": "PRIVATE"})
    writer.send({"type": "turn_completed", "id":"1", "output": "answer", "stop_reason": "completed",
                 "diagnostic_output":"PRIVATE"})
    writer.send({"type": "turn_failed", "id":"2", "message":"PRIVATE"})
    writer.send({"type": "providers_updated", "providers": ["PRIVATE"]})
    assert "PRIVATE" not in target.getvalue() and "answer" in target.getvalue()
    assert all(item["v"] == 1 for item in frames(target))


def test_only_one_turn_can_own_a_tool_and_cancel_releases_waiter(agent, monkeypatch):
    started, idle = threading.Event(), threading.Event()
    agent.command("mode", enabled=True)
    send = agent.writer.send

    def observe(payload):
        send(payload)
        if payload["type"] == "approval_required":
            started.set()
        if payload["type"] == "bridge_idle":
            idle.set()

    def submit(prompt, cancel, images):
        assert not agent._request_approval("file_write", {"file_path": "not-created"})
        return TurnResult("Stopped", stop_reason="cancelled")

    monkeypatch.setattr(agent.writer, "send", observe)
    monkeypatch.setattr(agent, "_submit_prompt", submit)
    agent.command("submit", id=1, enabled=True, prompt="write")
    assert started.wait(3)
    request = agent.events()[-1]["request_id"]
    agent.command("submit", id=2, enabled=True, prompt="must not queue")
    agent.command("mode", enabled=False)
    assert not agent._queued_turns and agent.enabled
    agent.command("cancel")
    agent.command("cancel")
    assert idle.wait(3)
    agent.command("approval_response", request_id=request, decision="allow_once")
    assert not agent._pending
    assert [item["id"] for item in agent.events() if item["type"] == "turn_started"] == ["1"]


def test_missing_gguf_shard_blocks_without_fallback(agent, tmp_path):
    first = tmp_path / "Qwen4-35B-00001-of-00002.gguf"
    first.touch()
    agent.config.model_path = str(first)
    assert not agent.ready() and agent.events()[-1]["type"] == "unavailable"
    assert agent._local_server is None and agent.config.provider == "local"
    (tmp_path / "Qwen4-35B-00002-of-00002.gguf").touch()
    assert agent.ready()


def test_local_child_reused_then_recovered_and_unloaded_on_pause(agent, monkeypatch):
    first, second = Mock(), Mock()
    first.poll.return_value = second.poll.return_value = None
    launch = Mock(side_effect=[first, second])
    monkeypatch.setattr(resident.subprocess, "Popen", launch)
    monkeypatch.setattr(resident, "_build_server_cmd", lambda cfg, model: ["llama-server", "--host", cfg.host])
    agent.command("mode", enabled=True)
    monkeypatch.setattr(agent.engine.backend, "health_check", lambda: True)
    cancel = threading.Event()
    assert agent._load(cancel) and agent._load(cancel)
    assert launch.call_count == 1
    args = launch.call_args.args[0]
    assert args[2].endswith(".sock") and "--sleep-idle-seconds" in args
    first.poll.return_value = 1
    assert agent._load(cancel) and launch.call_count == 2
    agent.command("pause")
    assert agent.paused and not agent.enabled
    second.terminate.assert_called_once()
    first.terminate.assert_not_called()
    agent.command("submit", id=2, prompt="no", enabled=False)
    assert not agent._busy and agent.events()[-1]["type"] == "error"
    agent.command("resume")
    assert not agent.paused and agent.events()[-1]["type"] == "ready"
    assert launch.call_count == 2


def test_old_cancel_never_kills_a_new_turn(agent):
    agent._local_server = process = Mock()
    process.poll.return_value = None
    old = threading.Event()
    old.set()
    agent._cancel_event = threading.Event()
    agent._interrupt_stalled_read(old)
    process.terminate.assert_not_called()
    agent._cancel_event.set()
    agent._interrupt_stalled_read(agent._cancel_event)
    process.terminate.assert_called_once()
    agent._local_server = None


def test_each_task_has_a_budget_even_in_a_long_conversation(agent, monkeypatch):
    monkeypatch.setattr(agent, "_load", lambda _: True)
    agent.engine.usage = UsageSummary(123456, 321)
    monkeypatch.setattr(agent.engine, "submit", Mock(return_value=TurnResult("ok")))
    assert agent._submit_prompt("hi", threading.Event(), []).output == "ok"
    assert agent.config.max_budget_tokens == agent.engine.usage.total + 100000


def test_overlong_input_and_eof_close_everything(agent):
    agent.input_stream = io.BytesIO(b"x" * (resident.MAX_FRAME + 1))
    assert agent.serve() == 2
    assert agent._shutdown.is_set()
    assert agent.events()[-1]["type"] == "goodbye"


def test_stop_during_cold_start_releases_the_model_before_execution(agent, monkeypatch):
    cancel = threading.Event()
    child = Mock()
    child.poll.return_value = None
    monkeypatch.setattr(resident.subprocess, "Popen", Mock(return_value=child))
    monkeypatch.setattr(resident, "_build_server_cmd", lambda cfg, model: ["llama-server"])
    monkeypatch.setattr(agent.engine.backend, "health_check", lambda: cancel.set())
    monkeypatch.setattr(agent.engine, "submit", Mock(side_effect=AssertionError))
    result = agent._submit_prompt("hello", cancel, [])
    assert result.stop_reason == "cancelled"
    child.terminate.assert_called_once()
    assert agent._local_server is None
    agent.engine.submit.assert_not_called()


def test_budget_expiry_interrupts_only_the_matching_task(agent, monkeypatch):
    monkeypatch.setattr(agent, "_load", lambda _: True)
    monkeypatch.setattr(resident, "TURN_SECONDS", 0.02)
    monkeypatch.setattr(agent, "_bound_cancel", Mock())

    def blocked(prompt, cancel_event):
        assert cancel_event.wait(2)
        return TurnResult("cancelled", stop_reason="cancelled")

    monkeypatch.setattr(agent.engine, "submit", blocked)
    current = threading.Event()
    agent._cancel_event = current
    agent._active_turn_id = "23"
    agent.command("cancel", id=22)
    assert not current.is_set()
    result = agent._submit_prompt("test", current, [])
    assert current.is_set() and result.stop_reason == "time_limit"
    agent._bound_cancel.assert_called_once_with(current)


def test_approval_is_never_silently_truncated_or_unbounded(agent, monkeypatch):
    agent.command("mode", enabled=True)
    approve = Mock(return_value=True)
    monkeypatch.setattr(app_bridge.AppBridgeServer, "_request_approval", approve)
    assert isinstance(agent._request_approval("file_write", {"content": "a" * 50000}), str)
    assert isinstance(agent._request_approval("bash", {"command": "echo", "timeout": 86400}), str)
    approve.assert_not_called()
    args = {"command": "echo test", "run_in_background": True}
    assert agent._request_approval("bash", args) is True
    assert args["timeout"] == 900
    approve.assert_called_once_with("bash", args)


def test_native_permissions_are_explicit_scoped_and_rechecked_every_turn(agent, tmp_path, monkeypatch):
    project = tmp_path / "active"
    project.mkdir()
    scope = {"folder": str(project), "pane": 8, "memory": False}
    run = Mock()
    monkeypatch.setattr(agent, "_start_submit", run)
    with pytest.raises(ValueError):
        agent.command("access", access="full", scope=scope)
    agent.command("mode", enabled=True)
    for invalid in (True, "all", "FULL", None):
        with pytest.raises(ValueError):
            agent.command("access", access=invalid, scope=scope)
    agent.command("submit", enabled=True, id=1, access="full", scope=scope, prompt="unrequested")
    assert agent.events()[-1]["type"] == "error"
    run.assert_not_called()
    agent.command("access", access="full", scope=scope)
    assert agent._full_access()
    event = agent.events()[-1]
    assert event["access"] == "full" and event["pane"] == 8 and event["folder"] == str(project)
    agent.command("submit", enabled=True, id=2, access="full", scope=scope, prompt="granted")
    run.assert_called_once_with({"id": "2", "prompt": "granted"})
    agent.command("submit", enabled=True, id=3, scope=scope, prompt="no explicit grant")
    assert not agent._full_access() and run.call_count == 2
    agent.command("access", access="full", scope=scope)
    agent.command("access", access="ask", scope=scope)
    assert not agent._full_access() and "access" not in agent.events()[-1]


@pytest.mark.parametrize("change", ["pane", "folder", "memory", "disable", "reset", "pause", "replacement"])
def test_full_access_cannot_travel(agent, tmp_path, monkeypatch, change):
    project = tmp_path / "one"
    project.mkdir()
    other = tmp_path / "two"
    other.mkdir()
    scope = {"folder": str(project), "pane": 1, "memory": False}
    agent.command("mode", enabled=True)
    agent.command("access", access="full", scope=scope)
    run = Mock()
    monkeypatch.setattr(agent, "_start_submit", run)
    if change == "folder":
        scope["folder"] = str(other)
    elif change == "memory":
        scope["memory"] = True
    elif change == "pane":
        scope["pane"] = 2
    elif change == "replacement":
        project.rename(tmp_path / "previous")
        project.mkdir()
    else:
        if change == "disable":
            agent.command("mode", enabled=False)
        elif change == "reset":
            agent.command("reset", scope=scope)
        else:
            agent.command("pause")
            agent.command("resume")
        agent.command("mode", enabled=True)
    agent.command("submit", enabled=True, id=1, access="full", scope=scope, prompt="try stale grant")
    run.assert_not_called()
    assert not agent._full_access() and agent.events()[-1]["type"] == "error"


def test_worker_gate_rejects_busy_switch_and_keeps_sensitive_operations_manual(agent, tmp_path, monkeypatch):
    scope = {"folder": str(tmp_path), "pane": 4, "memory": False}
    agent.command("mode", enabled=True)
    agent.command("access", access="ask", scope=scope)
    approval = Mock(return_value=False)
    monkeypatch.setattr(app_bridge.AppBridgeServer, "_request_approval", approval)
    args = {"file_path": "app.py", "content": "print(42)"}
    assert not agent._request_approval("file_write", args)
    approval.assert_called_once_with("file_write", args)
    agent._busy = True
    agent.command("access", access="full", scope=scope)
    assert agent.events()[-1]["type"] == "error" and not agent._full_access()
    agent._busy = False
    agent.command("access", access="full", scope=scope)
    approval.reset_mock()
    assert agent._request_approval("file_write", args) is True
    approval.assert_not_called()
    receipt = agent.events()[-1]
    assert receipt["type"] == "automatic_action" and receipt["label"] == "app.py" and "content" not in receipt
    (tmp_path / "app.py").write_text("original")
    assert agent._request_approval("file_read", {"file_path": "app.py"}) is True
    assert agent._request_approval("file_edit", {"file_path": "app.py", "old_string": "original", "new_string": "replacement"}) is True
    for tool, request in [("file_write", args), ("file_write", {**args, "file_path": ".env"}),
                          ("file_read", {"file_path": ".env"}), ("bash", {"command": "rm app.py"}),
                          ("bash", {"command": "pwd > result"}), ("web_fetch", {"url": "https://example.org"})]:
        approval.reset_mock()
        assert not agent._request_approval(tool, request)
        approval.assert_called_once_with(tool, request)
    assert (tmp_path / "app.py").read_text() == "original"


def test_automatic_file_creation_cannot_overwrite_a_concurrent_write(agent, tmp_path, monkeypatch):
    scope = {"folder": str(tmp_path), "pane": 4, "memory": False}
    agent.command("mode", enabled=True)
    agent.command("access", access="full", scope=scope)
    tool = agent.engine.tools.get("file_write")
    review = Mock(return_value=True)
    monkeypatch.setattr(app_bridge.AppBridgeServer, "_request_approval", review)
    request = {"file_path": "example.py", "content": "proposal"}
    destination = tmp_path / request["file_path"]
    assert agent._request_approval("file_write", request) is True
    review.assert_not_called()
    destination.write_text("concurrent change")
    assert tool.execute(request).is_error
    assert destination.read_text() == "concurrent change"
    assert agent._request_approval("file_write", request) is True
    review.assert_called_once_with("file_write", request)
    assert not tool.execute(request).is_error
    assert destination.read_text() == "proposal"
    destination.write_text("later change")
    assert tool.execute(request).is_error and destination.read_text() == "later change"
