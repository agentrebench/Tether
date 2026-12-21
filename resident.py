"""The Mac app's built-in Tether agent. One worker, separate terminal conversations.

Only the agent is resident. The first request starts a private llama.cpp child.
Its weights can sleep independently of the live conversation and approvals.
"""
from __future__ import annotations

from collections import OrderedDict
import copy
import http.client
import json
import logging
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error

from .app_bridge import AppBridgeServer, ProtocolWriter, SCRATCH_WORKSPACE, is_scratch_workspace
from .cli import _build_server_cmd, _split_gguf_parts, _SPLIT_GGUF_RE, find_llama_server
from .core.config import TetherConfig, apply_provider_selection
from .core.models import Message
from .core.permissions import PermissionContext
from .engine.backend import InferenceBackend
from .engine.query_engine import TurnResult
from .session.terminal_context import ProjectNotes, index_candidates, private_path, project_allowed, sensitive, snapshot
from .tools.agent_access import ProjectShell, ProjectWriter, automatic_command, ordinary_path, routine_edit
from .tools.base import ToolRegistry

MAX_FRAME = 60 * 1024
MAX_PROMPT = 8192
SLEEP_SECONDS = 300
TURN_SECONDS = 15 * 60


class Unavailable(Exception):
    """A recoverable, user-facing local setup error."""


class NeedsSetup(Unavailable):
    """Offer the optional Qwen download only on a fresh installation."""


def local_config(settings: TetherConfig, address: str) -> TetherConfig:
    """Never change the terminal's provider, saved preferences or credentials."""
    cfg = copy.deepcopy(settings)
    apply_provider_selection(cfg, "local")
    cfg.api_keys = {}
    cfg.api_key = ""
    cfg.host = address
    cfg.parallel_slots = 1
    cfg.context_size = min(cfg.context_size, 32768)
    cfg.max_turns = min(cfg.max_turns, 24)
    cfg.max_budget_tokens = min(cfg.max_budget_tokens, 100_000)
    cfg.auto_approve_bash = cfg.auto_approve_edits = False
    cfg.skills_write_approval = cfg.codebase_model_write_approval = True
    # The bridge normally imports global memory and warms an index on startup.
    # The resident worker binds project-only memory at the first real request.
    cfg.desktop_memory_enabled = cfg.self_learning = False
    cfg.runtime_trace_dir = ""
    return cfg


def model_file(config: TetherConfig) -> Path:
    model = Path(config.model_path).expanduser()
    if not config.model_path:
        raise NeedsSetup("Run the setup command in Terminal to install Qwen4 35B (24.5 GB), then retry.")
    if not model.is_file() or model.suffix.lower() != ".gguf":
        raise Unavailable("The local model is missing. Restore the configured GGUF, then retry.")
    split = _SPLIT_GGUF_RE.match(model.name)
    if split and (int(split[2]) != 1 or not 1 <= int(split[3]) <= 256
                  or len(_split_gguf_parts(model)) != int(split[3])):
        raise Unavailable("This model needs all its GGUF parts together. Restore them and retry.")
    if not find_llama_server():
        raise Unavailable("The local runtime is missing. Restore llama-server or run tether setup and retry.")
    return model.resolve()


def model_title(model: Path) -> str:
    if re.match(r"qwen4[-_]35b\b", model.stem, re.I):
        return "Qwen4 35B"
    return model.stem.split("-00001-of-")[0][:72]


class PrivateConnection(http.client.HTTPConnection):
    """Transport exclusively over an app-owned Unix socket, with no TCP fallback."""

    def __init__(self, address: str, timeout: float):
        super().__init__("localhost", timeout=timeout)
        self.address = address

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.address)

    def open(self, path: str, body=None):
        try:
            self.request("GET" if body is None else "POST", path, body,
                         {"Connection": "close", "Content-Type": "application/json"})
            response = self.getresponse()
            if response.status != 200:
                raise urllib.error.HTTPError(path, response.status, response.reason, response.headers, response)
            return response
        finally:
            # With Connection: close the response owns the remaining socket
            # reference, including for streamed bodies and HTTP errors.
            self.close()


class LocalBackend(InferenceBackend):
    def _urlopen_retry(self, req, timeout):
        # Do not replay a model request after a transport failure.
        return PrivateConnection(self.config.host, min(timeout, 180)).open("/v1/chat/completions", req.data)

    def health_check(self):
        try:
            with PrivateConnection(self.config.host, 1).open("/health") as res:
                return res.status == 200
        except urllib.error.HTTPError as exc:
            exc.close()
        except (OSError, http.client.HTTPException):
            pass
        return False


class AssistantWriter(ProtocolWriter):
    """Allow only the versioned conversation surface on the display pipe."""

    def send(self, payload):
        kind = payload["type"]
        if kind == "turn_delta":
            phase = payload["kind"]
            if phase not in {"model_started", "thinking", "text", "tool_running", "tool_done"}:
                return
            outcome = {}
            if phase == "tool_done" and payload.get("tool") in {"bash", "file_edit", "file_write"}:
                outcome["ok"] = payload.get("is_error") is False
                metadata = payload.get("metadata") or {}
                if payload["tool"] == "bash" and isinstance(metadata, dict):
                    if type(metadata.get("exit_code")) is int:
                        outcome["exit_code"] = metadata["exit_code"]
                    elif metadata.get("job"):
                        outcome["background"] = True
            payload = {"type": kind, "id": payload["id"], "kind": phase, **outcome,
                       "tool": (payload.get("tool") or "")[:80],
                       "text": payload["text"] if phase == "text" else ""}
        elif kind == "turn_completed":
            payload = {"type": kind, "id": payload["id"], "stop_reason": payload["stop_reason"],
                       "output": str(payload["output"] or "")[:65536]}
        elif kind == "turn_failed":
            payload = {"type": kind, "id": payload["id"],
                       "message": "The local agent stopped responding. Please try again."}
        elif kind == "automatic_action":
            if payload.get("tool") not in ("bash", "file_edit", "file_write"):
                return
            payload = {"type": kind, "id": payload["id"], "tool": payload["tool"], "label": payload["label"][:1000]}
        elif kind not in {"ready", "unavailable", "paused", "loading", "turn_started", "bridge_idle",
                          "approval_required", "questions_required", "session_reset", "error", "goodbye"}:
            return
        super().send({"v": 1, **payload})


class Assistant(AppBridgeServer):
    def __init__(self, project, config, output_stream, input_stream=None):
        self.paused = False
        self.enabled = False
        self._full_scope = None
        self._model_lock = threading.Lock()
        self._turn_budget = config.max_budget_tokens
        self._last_turn = 0
        self._pane = 0
        self._terminal = ""
        self._history = OrderedDict()
        self._notes = None
        self._use_index = config.codebase_model_enabled
        self._memory = True
        self._learning = None
        self._learnable = False
        self._index_lock = threading.Lock()
        self._indexed = False
        self.codebase_model = None
        config.codebase_model_enabled = False
        super().__init__(project, output_stream=output_stream, input_stream=input_stream, config=config)
        self.writer = AssistantWriter(output_stream)

    def _build_engine(self):
        scoped = not is_scratch_workspace(self.project) and project_allowed(self.project)
        self.config.codebase_model_enabled = bool(self.enabled and self._use_index and self._memory
                                                  and scoped and (self.project / ".git").exists())
        engine = super()._build_engine()
        engine.backend = LocalBackend(self.config)
        if not self.enabled or not (scoped or is_scratch_workspace(self.project)):
            # Make chat-only a capability boundary even if a model emits
            # an unsolicited tool call or the prior turn used tools.
            engine.tools.close()
            engine.tools = ToolRegistry(tools={})
            engine.permissions.deny_prefixes = ("",)
            engine.messages[0].content = (
                "You are Tether, the user's built-in, local assistant on this Mac. "
                "Give clear, useful answers. In chat mode you can discuss tasks and write code "
                "as text. You have the terminal context supplied below, including an actual directory "
                "sample. Answer from it directly. You cannot call tools. For actions, ask the user "
                "to enable Agent mode in a project folder. "
                "Never claim an action happened in chat mode. Keep private reasoning private."
            )
            if self.enabled:
                engine.messages[0].content += " Tools are restricted here. Ask the user to cd into a project."
            self._base_system = engine.messages[0].content
            return engine
        # One on-device agent. Nested agents would construct independent
        # provider clients and bypass the app's private model transport.
        engine.tools.tools.pop("agent", None)
        if scoped:
            # Check the resolved path before auto-approving an ordinary read.
            # Sensitive paths and broad content searches need one-time review.
            engine.permissions.auto_approve_reads = False
            shell = engine.tools.get("bash")
            if shell:
                engine.tools.tools["bash"] = ProjectShell(shell.workspace, shell.jobs)
            writer = engine.tools.get("file_write")
            if writer:
                engine.tools.tools["file_write"] = ProjectWriter(writer.workspace)
        engine.messages[0].content += (
            "\nAgent mode is ON. You are Tether, the user's built-in assistant on this Mac. Answer everyday questions "
            "naturally. Use only the listed tools. Prefer file_read, file_write for new files and "
            "file_edit for changes. Use simple commands separately. The app handles approvals for "
            "sensitive, destructive and unrecognized actions. Use the supplied terminal context. The working directory is already "
            "set, so use relative paths. For the contents of a folder, start with the current "
            "snapshot and inspect files as needed. For another workspace ask the user to cd there. "
            "Do not claim to monitor anything or work on it without a request."
        )
        self._base_system = engine.messages[0].content
        return engine

    def _bootstrap_codebase_model(self, engine):
        # A cd should never launch an indexer. Only a model tool opens the
        # index, and an approved edit updates the affected file directly.
        engine.on_edit_hook = self._record_edit
        if self.config.codebase_model_enabled:
            from .tools.codebase_model_tool import ModelCheckTool, ModelQueryTool, ModelRecordTool

            for cls in (ModelCheckTool, ModelQueryTool, ModelRecordTool):
                tool = cls(model_fn=self._query_index)
                engine.tools.tools[tool.name] = tool

    def _index(self):
        from .core.codebase_model.service import CodebaseModel

        with self._index_lock:
            if self.codebase_model is None:
                self.codebase_model = CodebaseModel(self.project, max_beliefs=self.config.codebase_model_max_beliefs)
                self.codebase_model.indexer.max_files = self.config.codebase_model_max_files
            return self.codebase_model

    def _query_index(self):
        model = self._index()
        with self._index_lock:
            if not self._indexed:
                self._indexed = True
                for relative in index_candidates(self.project, min(16, model.indexer.max_files)):
                    if self._shutdown.is_set() or (self._cancel_event and self._cancel_event.is_set()):
                        break
                    model.on_edit(relative)
        return model

    def _record_edit(self, file_path):
        if not self._notes or not self._notes.worklog or not self.config.memory_auto_update:
            return
        path = (self.project / file_path).resolve()
        relative = path.relative_to(self.project).as_posix()
        if private_path(Path(relative)):
            return
        self._notes.worklog.append([{"type": "feature", "summary": "Edited " + relative,
                                     "files": [str(path)]}])
        if self.config.codebase_model_enabled and path.stat().st_size <= 1024 * 1024:
            self._index()
            self._model_on_edit(str(path))

    def _bind_terminal(self, scope):
        """Bind at an idle boundary. Never change cwd beneath a tool or approval."""
        if not isinstance(scope, dict):
            raise ValueError
        pane, folder = scope.get("pane"), scope.get("folder")
        terminal, memory = scope.get("terminal", ""), scope.get("memory", True)
        if (type(pane) is not int or not 0 < pane <= 2**53 - 1 or not isinstance(folder, str)
                or not Path(folder).is_absolute() or not isinstance(terminal, str)
                or len(terminal) > 4096 or type(memory) is not bool):
            raise ValueError
        project = Path(folder).resolve(strict=True)
        if not project.is_dir() or project != Path(folder):
            raise ValueError
        old_key = (self._pane, self.project, self._memory)
        if (pane, project, memory) == old_key and Path.cwd() == project:
            self._terminal = terminal
            return
        self._full_scope = None
        notes = ProjectNotes(project) if memory and project_allowed(project) else None
        previous = (self.permissions, self.todo_tool, self._base_system, self.config.codebase_model_enabled)
        # Do not retire the previous engine if the folder disappeared or
        # the new tool registry could not be constructed.
        try:
            os.chdir(project)
            if Path.cwd() != project:
                raise ValueError
            self.project, self._memory = project, memory
            self.permissions = PermissionContext.from_config(self.config)
            engine = self._build_engine()
        except Exception:
            self._pane, self.project, self._memory = old_key
            self.permissions, self.todo_tool, self._base_system, self.config.codebase_model_enabled = previous
            os.chdir(self.project if self.project.is_dir() else SCRATCH_WORKSPACE)
            raise
        if self._pane:
            # Keep small in-memory exchanges only. Raw tool traffic, terminal
            # snapshots and reasoning never travel between shell bindings.
            self._history[old_key] = [
                Message(role=m.role, content=m.content[:8192])
                for m in self.engine.messages[-24:] if m.role in ("user", "assistant") and m.content and not m.tool_calls
            ]
        if self.codebase_model is not None:
            self.codebase_model.close()
            self.codebase_model = None
        self.engine.tools.close()
        self._pane, self._notes, self._terminal = pane, notes, terminal
        self._indexed = False
        self.engine = engine
        self.engine.messages.extend(self._history.pop((pane, project, memory), []))
        while len(self._history) > 8:
            self._history.popitem(last=False)

    def _change_mode(self, enabled):
        self._full_scope = None
        if self.enabled == enabled:
            return
        self.enabled = enabled
        self._rebind()

    def _rebind(self):
        """Swap capabilities at an idle boundary without losing the chat."""
        previous = self.engine
        previous.tools.close()
        self.permissions = PermissionContext.from_config(self.config)
        self.engine = self._build_engine()
        self.engine.messages.extend(previous.messages[1:])
        self.engine.usage = previous.usage
        self.engine.turn_count = previous.turn_count

    def _scope_key(self):
        # An identically named replacement directory is a different grant.
        if (not self.enabled or not self._pane or not project_allowed(self.project)
                or is_scratch_workspace(self.project)):
            return None
        try:
            if not self.project.samefile(".") or self.project.resolve(strict=True) != self.project:
                return None
            info = self.project.stat()
        except (OSError, RuntimeError):
            return None
        return self._pane, self.project, self._memory, info.st_dev, info.st_ino

    def _full_access(self):
        return self._full_scope is not None and self._full_scope == self._scope_key()

    def ready(self):
        try:
            label = model_title(model_file(self.config))
        except Unavailable as exc:
            setup = {"setup": "qwen4"} if isinstance(exc, NeedsSetup) else {}
            self.writer.send({"type": "unavailable", "message": str(exc), **setup})
            return False
        grant = {"access": "full", "pane": self._pane} if self._full_access() else {}
        self.writer.send({"type": "ready", "model": label, "enabled": self.enabled, **grant,
                          "folder": "" if is_scratch_workspace(self.project) else str(self.project)})
        return True

    def _stop_local_server(self):
        with self._model_lock:
            super()._stop_local_server()

    def _load(self, cancel):
        with self._model_lock:
            if self._shutdown.is_set() or cancel.is_set():
                return False
            if self._local_server is not None and self._local_server.poll() is None:
                return True
            model = model_file(self.config)
            self.writer.send({"type": "loading", "id": self._active_turn_id})
            # This directory is unique to this worker (mode 0700). Only remove
            # its own stale socket when recovering from a previous child exit.
            Path(self.config.host).unlink(missing_ok=True)
            cmd = [*_build_server_cmd(self.config, model), "--no-webui",
                   "--sleep-idle-seconds", str(SLEEP_SECONDS)]
            env = {k: v for k, v in os.environ.items() if not k.startswith("LLAMA_")}
            self._local_server = child = subprocess.Popen(
                cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
        deadline = time.monotonic() + 90
        while child.poll() is None and time.monotonic() < deadline and not cancel.wait(.15):
            if self.engine.backend.health_check():
                return True
        self._stop_local_server()
        if cancel.is_set():
            return False
        raise Unavailable("Couldn’t load the local model. Check the model files and available memory, then try again.")

    def _interrupt_stalled_read(self, cancel):
        # An interrupted stream normally stops at the next token. If model
        # loading or a socket read has wedged, unblock only that turn.
        with self._state_lock:
            if cancel is not self._cancel_event or not cancel.is_set():
                return
            with self._model_lock:
                child = self._local_server
                if child and child.poll() is None:
                    child.terminate()

    def _bound_cancel(self, cancel):
        timer = threading.Timer(2, self._interrupt_stalled_read, args=(cancel,))
        timer.daemon = True
        timer.start()

    def _submit_prompt(self, prompt, cancel, images):
        self._learnable = False
        terminal, self._terminal = self._terminal, ""
        if cancel.is_set():
            return TurnResult("Stopped.", usage=self.engine.usage, stop_reason="cancelled")
        if self._pane:
            if self._notes:
                reply = self._notes.remember(prompt)
                if prompt.strip().lower() == "/memory":
                    reply = self._notes.existing() or "No project notes yet."
                if reply:
                    # The next snapshot includes the saved notes. Avoid
                    # duplicating them or rejected secrets in the transcript.
                    return TurnResult(reply, usage=self.engine.usage)
            elif re.match(r"^(/memory|/remember|remember that)\b", prompt, re.I):
                return TurnResult("Use a project folder with Memory on to save or recall notes.")
            policy = ""
            if self.enabled:
                policy = ("\nFull access for this directory. Routine edits and local checks are automatic."
                          if self._full_access() else "\nAsk mode. Read and inspect freely. Edits require approval in the app.")
            self.engine.messages[0].content = self._base_system + policy + snapshot(
                self.project, prompt, terminal, self._notes)
        try:
            if not self._load(cancel) or cancel.is_set():
                return TurnResult("Stopped.", usage=self.engine.usage, stop_reason="cancelled")
        except Unavailable as exc:
            return TurnResult(str(exc), usage=self.engine.usage, stop_reason="error")
        expired = threading.Event()

        def expire():
            if not cancel.is_set():
                expired.set()
                cancel.set()
                self._bound_cancel(cancel)

        # The existing engine checks cumulative usage. Each user task gets
        # the same bounded allowance, including in a long-lived conversation.
        self.config.max_budget_tokens = self.engine.usage.total + self._turn_budget
        deadline = threading.Timer(TURN_SECONDS, expire)
        deadline.daemon = True
        deadline.start()
        try:
            result = super()._submit_prompt(prompt, cancel, images)
        finally:
            deadline.cancel()
        if expired.is_set():
            return TurnResult("The task reached its time limit.", usage=self.engine.usage, stop_reason="time_limit")
        if cancel.is_set() and result.stop_reason == "error":
            return TurnResult("Stopped.", usage=self.engine.usage, stop_reason="cancelled")
        if result.stop_reason == "error":
            self._stop_local_server()
            result.output = "Tether lost the local model connection. Send a message to reload it."
        self._learnable = result.stop_reason == "completed" and not cancel.is_set()
        return result

    def _learn_from_turn_async(self, engine):
        # The desktop bridge can write global notes. Shell conversations must
        # never do that. Limit background learning to one short, project-only
        # extraction and never pass a terminal snapshot or raw tool result.
        if not self._notes or not self._learnable or not self.config.memory_auto_update:
            return
        from .core.codebase_model.learn import learn_from_turn, turn_is_substantive

        notes = self._notes
        messages = [Message(role=m.role, content=m.content[:2400]) for m in engine.last_turn_messages()
                    if m.role in ("user", "assistant") and m.content and not m.tool_calls and not sensitive(m.content)]
        if (not messages or messages[0].role != "user" or notes.preference(messages[0].content)
                or not turn_is_substantive(messages) or (self._learning and self._learning.is_alive())):
            return
        # No second inference for routine questions or explanations.
        if not re.search(r"\b(?:remember|always|prefer|decided|decision|convention|from now on|keep in mind)\b",
                         messages[0].content, re.I):
            return
        self._learning = threading.Thread(
            target=learn_from_turn, args=(None, engine.backend, messages),
            kwargs={"notes": notes, "max_tokens": 512}, daemon=True, name="tether-project-notes")
        self._learning.start()

    def _request_approval(self, tool_name, arguments):
        if not self.enabled:
            return False
        if tool_name == "ask_user":
            return True
        if len(json.dumps(arguments).encode()) > 48 * 1024:
            return "This request was too large to review. Make a smaller change."
        if self._full_scope is not None and not self._full_access():
            self._full_scope = None
            return "The task folder changed. Stop and ask the user to select it again."
        if self.config.auto_approve_reads:
            if tool_name in ("job_list", "job_output"):
                return True
            if tool_name == "glob":
                try:
                    ordinary_path(self.project, arguments.get("path", "."))
                    pattern = Path(arguments.get("pattern", ""))
                    if not pattern.is_absolute() and not private_path(pattern):
                        return True
                except (OSError, RuntimeError, ValueError, TypeError):
                    pass
            if tool_name == "file_read":
                try:
                    if ordinary_path(self.project, arguments.get("file_path")).is_file():
                        return True
                except (OSError, RuntimeError, ValueError):
                    pass
        if self._full_access() and tool_name in ("file_write", "file_edit"):
            if routine_edit(self.project, self.engine.tools.get(tool_name), arguments):
                return self._automatic(tool_name, arguments["file_path"])
        if tool_name == "bash":
            try:
                timeout = float(arguments.get("timeout") or 120)
            except (TypeError, ValueError):
                timeout = 0
            if not 0 < timeout <= TURN_SECONDS:
                return "Use a command timeout of at most 900 seconds."
            if arguments.get("run_in_background") and not arguments.get("timeout"):
                arguments["timeout"] = TURN_SECONDS
            shell = self.engine.tools.get("bash")
            if isinstance(shell, ProjectShell):
                if (self._scope_key() and self.config.auto_approve_reads
                        and Path(shell._get_cwd()) == self.project):
                    direct = automatic_command(self.project, arguments, self._full_access())
                    if direct:
                        shell.authorize(arguments, direct)
                        return self._automatic(tool_name, arguments["command"])
        decision = super()._request_approval(tool_name, arguments)
        if decision is True:
            tool = self.engine.tools.get(tool_name)
            if isinstance(tool, ProjectShell):
                tool.authorize(arguments, None)
            elif isinstance(tool, ProjectWriter):
                tool.allow_once(arguments)
        return decision

    def _automatic(self, tool, label):
        self.writer.send({"type": "automatic_action", "id": self._active_turn_id, "tool": tool, "label": label})
        return True

    def _ask_clarifying_questions(self, questions):
        if len(json.dumps(questions).encode()) > 8192:
            return []
        return super()._ask_clarifying_questions(questions)

    def handle(self, message):
        kind = message.get("type")
        if message.get("v") != 1 or not isinstance(kind, str):
            raise ValueError
        if kind == "cancel":
            with self._state_lock:
                if "id" in message and str(message["id"]) != self._active_turn_id:
                    return True
                cancel = self._cancel_event
            if cancel and not cancel.is_set():
                super().handle(message)
                self._bound_cancel(cancel)
            return True
        if kind == "shutdown":
            result = super().handle(message)
            if not self._busy and self.codebase_model is not None:
                self.codebase_model.close()
                self.codebase_model = None
            return result
        if kind == "approval_response" and message.get("decision") in ("allow_once", "deny"):
            return super().handle(message)
        if kind == "questions_response" and isinstance(message.get("answers"), list):
            return super().handle(message)
        with self._state_lock:
            busy = self._busy
        if busy:
            self.writer.send({"type": "error", "message": "Stop the current task first."})
        elif kind == "pause":
            self.paused = True
            self._change_mode(False)
            self._stop_local_server()
            self.writer.send({"type": "paused"})
        elif kind == "resume":
            self.paused = False
            self.ready()
        elif self.paused:
            self.writer.send({"type": "error", "message": "Resume Tether first."})
        elif kind == "mode" and type(message.get("enabled")) is bool:
            self._change_mode(message["enabled"])
            self.ready()
        elif kind == "access":
            self._full_scope = None
            if not self.enabled or message.get("access") not in ("ask", "full"):
                raise ValueError
            self._bind_terminal(message.get("scope"))
            if message["access"] == "full":
                self._full_scope = self._scope_key()
                if not self._full_scope:
                    raise ValueError
            self.ready()
        elif kind == "submit":
            prompt, turn = message.get("prompt"), message.get("id")
            if (not isinstance(prompt, str) or not 0 < len(prompt.strip()) <= MAX_PROMPT
                    or message.get("enabled") is not self.enabled
                    or type(turn) is not int or not self._last_turn < turn <= 2**53 - 1):
                raise ValueError
            self._last_turn = turn
            if "scope" in message or self._pane:
                self._bind_terminal(message.get("scope"))
            access = message.get("access", "ask")
            if access == "ask":
                self._full_scope = None
            elif access != "full" or not self._full_access():
                self._full_scope = None
                self.writer.send({"type": "error", "message": "Folder or permissions changed. Check access and send again."})
                return True
            self._start_submit({"prompt": prompt, "id": str(turn)})
        elif kind in ("reset", "workspace"):
            self._full_scope = None
            if kind == "workspace":
                if not self.enabled or self._pane:
                    raise ValueError
                folder = message.get("folder")
                if not isinstance(folder, str) or (folder and not Path(folder).is_absolute()):
                    raise ValueError
                project = Path(folder or SCRATCH_WORKSPACE).resolve(strict=True)
                if project == self.project:
                    self.ready()
                    return True
                keep_chat = is_scratch_workspace(self.project)
                os.chdir(project)
                self.project = project
                if keep_chat:
                    self._rebind()
                    self.ready()
                    return True
            if kind == "reset":
                if "scope" in message:
                    self._bind_terminal(message["scope"])
                self.enabled = False
            self._reset()
            self.ready()
        else:
            raise ValueError
        return True

    def serve(self):
        try:
            self.ready()
            while not self._shutdown.is_set():
                line = self.input_stream.readline(MAX_FRAME + 1)
                if not line:
                    break
                if len(line) > MAX_FRAME or not line.endswith(b"\n"):
                    return 2
                try:
                    message = json.loads(line)
                    if not isinstance(message, dict):
                        raise ValueError
                    if not self.handle(message):
                        break
                except (ValueError, TypeError, RecursionError, OSError):
                    self.writer.send({"type": "error", "message": "Tether couldn’t accept this request."})
        finally:
            if not self._shutdown.is_set():
                super().handle({"type": "shutdown"})
        return 0


def run_assistant():
    # Keep diagnostic output, library warnings and terminal renderers off
    # the native protocol descriptor and avoid logging the user's chat.
    logging.disable(logging.CRITICAL)
    with os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", buffering=1) as output:
        with open(os.devnull, "wb") as null:
            os.dup2(null.fileno(), 1)
            os.dup2(null.fileno(), 2)
        try:
            SCRATCH_WORKSPACE.mkdir(mode=0o700, parents=True, exist_ok=True)
            if SCRATCH_WORKSPACE.is_symlink():
                raise OSError
            os.chdir(SCRATCH_WORKSPACE)
            with tempfile.TemporaryDirectory(prefix="tt-") as directory:
                config = local_config(TetherConfig.load(), str(Path(directory) / "agent.sock"))
                return Assistant(SCRATCH_WORKSPACE, config, output, sys.stdin.buffer).serve()
        except (OSError, TypeError, ValueError):
            AssistantWriter(output).send({"type": "unavailable", "message": "Couldn’t open the local workspace. Retry Tether."})
            return 2
