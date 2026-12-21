"""Automatic actions for the Mac resident agent. Unknown requests go to review."""
from __future__ import annotations

from contextlib import ExitStack
import os
from pathlib import Path
import re
import selectors
import shlex
import subprocess
import sys
import tempfile
import time

from ..core.models import ToolResult
from ..session.terminal_context import private_path, sensitive
from .bash import BashTool
from .file_write import FileWriteTool

# No bash, PATH search, inherited credentials, network, child processes or
# project writes for automated inspections and tests. The two creation tools
# get a write rule for the requested name(s) only. Parameters are data, not
# interpolated sandbox source. If the profile fails, never retry unsandboxed.
_SANDBOX = "/usr/bin/sandbox-exec"
_PROFILE = r"""(version 1)
(deny default)
(import "dyld-support.sb")
(allow sysctl-read file-read-metadata)
(allow process-exec (literal (param "EXE")))
(allow file-read* file-map-executable
  (subpath "/System/Library") (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib")
  (subpath "/usr/share") (subpath "/Library/Developer/CommandLineTools")
  (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt") (subpath "/opt/homebrew/lib")
  (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
  (subpath (param "ROOT")))
(allow file-write-data (literal "/dev/null"))
"""
# Seatbelt regexes do not implement Python's inline case-insensitive flag.
# Compile only this constant pattern, never folder names or agent input.
_PRIVATE = (r"/([.](env|ssh|aws|tether|gnupg|kube|netrc|npmrc|pypirc|docker|git-credentials)"
            r"|[^/]*(credential|secret|password|api[_-]?key)|id_(rsa|ed25519)"
            r"|[^/]*token($|/|_|-|[.](json|toml|yaml|yml|txt|ini|cfg|env|key|xml|csv|log|dat|db))"
            r"|[^/]*[.](pem|key|pfx|p12|kdbx))")
_PRIVATE = re.sub("[a-z]", lambda m: "[" + m[0] + m[0].upper() + "]", _PRIVATE)
_PROFILE += ('(deny file-read-data file-map-executable '
             '(require-all (subpath (param "ROOT")) (regex #"' + _PRIVATE + '")))\n')
_ENV = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "OPENSSL_CONF": "/dev/null",
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
        "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0"}
_TOOLS = Path("/Library/Developer/CommandLineTools/usr/bin")
_BIN = {"ls": "/bin/ls", "pwd": "/bin/pwd", "cat": "/bin/cat", "test": "/bin/test",
        "head": "/usr/bin/head", "tail": "/usr/bin/tail", "wc": "/usr/bin/wc",
        "mkdir": "/bin/mkdir", "touch": "/usr/bin/touch", "git": str(_TOOLS / "git")}
_GIT = {("status",), ("status", "-s"), ("status", "--short"), ("status", "--porcelain"),
        ("diff", "--stat"), ("diff", "--name-only"), ("diff", "--cached", "--stat"),
        ("branch", "--show-current"), ("rev-parse", "--show-toplevel"), ("ls-files",)}
_FORBIDDEN = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069&;|<>\x60$*?{}()!~\\\[\]]")


def ordinary_path(root: Path, value: str) -> Path:
    """Reject traversal, hidden files, links (including dangling ones) and devices."""
    if (not isinstance(value, str) or not value or value.startswith("~")
            or re.search(r"[\u200b-\u200f\r\n\t]", value)):
        raise ValueError
    path = root / value
    relative = path.relative_to(root)
    if private_path(relative) or path.resolve() != path or path.is_symlink():
        raise ValueError
    if path.exists() and not path.is_dir() and (not path.is_file() or path.stat().st_nlink != 1):
        raise ValueError
    return path


def routine_edit(root, tool, args):
    """Create new files and make bounded, non-empty edits. Review clobbers."""
    try:
        path = ordinary_path(root, args.get("file_path"))
        if tool.name == "file_write":
            return not path.exists() and isinstance(args.get("content"), str)
        if not path.is_file() or path.stat().st_size > 1024 * 1024:
            return False
        # Preview with the same edit semantics as FileEditTool. Do not expand
        # unrestricted batch replacements or allow a wipe through file_edit.
        edits = args.get("edits") or [args]
        if (not isinstance(edits, list) or len(edits) > 64 or
                any(not isinstance(e, dict) or e.get("replace_all") or not isinstance(e.get("new_string"), str)
                    or not e["new_string"].strip() for e in edits)):
            return False
        original = path.read_text(encoding="utf-8")
        updated, _ = tool._apply_edit(original, args)
        return bool(updated.strip()) and len(updated) * 2 >= len(original) and "\0" not in original
    except (ValueError, TypeError, AttributeError, IndexError, OSError, RuntimeError):
        return False


def _local_check(root, words):
    name, *rest = words
    if name == "node" and len(rest) == 2 and rest[0] in ("--check", "-c"):
        if ordinary_path(root, rest[1]).is_file() and not rest[1].startswith("-"):
            return ["/opt/homebrew/bin/node", *rest]
    if name == "pytest":
        rest = ["-m", "pytest", *rest]
    elif name not in ("python3", "python", ".venv/bin/python", ".venv/bin/python3"):
        return
    if rest[:2] not in (["-m", "pytest"], ["-m", "unittest"]):
        return
    for arg in rest[2:]:
        if arg in ("-q", "-v", "-vv", "-x", "discover"):
            continue
        if arg.startswith("-") or not ordinary_path(root, arg).exists():
            return
    python = root / ".venv/bin/python"
    if (root / ".venv").is_symlink():
        return
    if not python.is_file():
        if name.startswith(".venv/") or rest[1] == "pytest":
            return
        python = _TOOLS / "python3"
    if not str(python.resolve()).startswith(("/opt/homebrew/Cellar/", "/Library/Developer/CommandLineTools/")):
        return
    extra = ["-p", "no:cacheprovider", "--import-mode=importlib"] if rest[1] == "pytest" else []
    return [str(python), "-B", "-I", *rest, *extra]


def _literal_command(root, words, full):
    name, *args = words
    exe = _BIN.get(name)
    if not exe:
        return (_local_check(root, words) if full else None), []
    if name == "pwd" and not args:
        return [exe], []
    if name == "git" and tuple(args) in _GIT:
        if (root / ".git").is_dir() and not (root / ".git").is_symlink():
            return [exe, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                    "--no-pager", *args], []
        return None, []
    flags = []
    create = full and name in ("mkdir", "touch")
    if name in ("ls", "wc", "cat"):
        pattern = {"ls": r"-[1AadFghilnpStur]+", "wc": r"-[clmw]+", "cat": r"-[bnsv]+"}[name]
        while args and re.fullmatch(pattern, args[0]):
            flags.append(args.pop(0))
    elif name in ("head", "tail"):
        if args[:1] == ["-n"] and len(args) > 1 and re.fullmatch(r"[1-9]\d{0,3}", args[1]):
            flags = args[:2]
            args = args[2:]
    elif name == "test" and len(args) == 2 and args[0] in ("-f", "-d", "-e", "-s"):
        flags.append(args.pop(0))
    elif create:
        if name == "mkdir" and args[:1] == ["-p"]:
            flags.append(args.pop(0))
    else:
        return None, []
    if (not args and name != "ls") or any(arg.startswith("-") for arg in args):
        return None, []
    paths = [ordinary_path(root, arg) for arg in args]
    if create:
        if len(paths) != 1 or paths[0].exists() or not paths[0].parent.is_dir():
            return None, []
    elif name not in ("ls", "test") and any(not p.is_file() for p in paths):
        return None, []
    return [exe, *flags, *args], paths if create else []


def automatic_command(root: Path, args: dict, full: bool) -> list[str] | None:
    """Build the exact argv to execute, or return None to require approval."""
    command = args.get("command")
    if (sys.platform != "darwin" or not Path(_SANDBOX).is_file() or args.get("run_in_background")
            or set(args) - {"command", "timeout", "run_in_background"} or not isinstance(command, str)
            or len(command) > 1000 or _FORBIDDEN.search(command) or sensitive(command)):
        return None
    try:
        words = shlex.split(command)
        if not 1 <= len(words) <= 24:
            return None
        direct, create = _literal_command(root, words, full)
        if not direct:
            return None
        executable = Path(direct[0]).resolve(strict=True)
        profile = _PROFILE
        parameters = ["-D", f"ROOT={root}", "-D", f"EXE={executable}"]
        if executable.name.startswith("python"):
            # A framework build re-execs its bundled interpreter at startup.
            interpreter = executable.parents[1] / "Resources/Python.app/Contents/MacOS/Python"
            parameters.extend(["-D", f"PYTHON={interpreter}"])
            profile += ('(allow process-exec (literal (param "PYTHON")))\n'
                        '(allow file-read* file-write* (subpath (param "TEMP")))\n')
        if create:
            parameters.extend(["-D", f"TARGET={create[0]}"])
            profile += '(allow file-write-create file-write-data file-write-times (literal (param "TARGET")))'
        return [_SANDBOX, *parameters, "-p", profile, *direct]
    except (ValueError, OSError, RuntimeError):
        return None


class ProjectWriter(FileWriteTool):
    """Only the reviewed call may overwrite. An automatic create uses O_EXCL."""

    _reviewed = None

    def allow_once(self, arguments):
        self._reviewed = arguments

    def execute(self, arguments):
        reviewed, self._reviewed = self._reviewed, None
        return self._write(arguments, create_only=reviewed is not arguments)


class ProjectShell(BashTool):
    """Bind each review decision to one call, on the engine's executing thread."""

    def authorize(self, args, direct):
        self._local.approved = (args.copy(), self._get_cwd(), direct)

    def execute_with_cancel(self, arguments, cancel_event=None):
        approved = getattr(self._local, "approved", None)
        self._local.approved = None
        if not approved or approved[:2] != (arguments, self._get_cwd()):
            return ToolResult(name=self.name, content="Command needs new approval.", is_error=True)
        _, cwd, direct = approved
        if direct is None:
            return super().execute_with_cancel(arguments, cancel_event)
        if cancel_event is not None and cancel_event.is_set():
            return ToolResult(name=self.name, content="Command cancelled.", is_error=True)
        # No shell interpreter, cwd marker or inherited stdin for automatic calls.
        # Bound even a noisy test process before its output reaches the agent.
        deadline = time.monotonic() + min(120, float(arguments.get("timeout") or 120))
        data = bytearray()
        error = ""
        try:
            with ExitStack() as stack:
                env = _ENV
                if any(arg.startswith("PYTHON=") for arg in direct[:7]):
                    scratch = stack.enter_context(tempfile.TemporaryDirectory(prefix="tether-check-"))
                    temp = str(Path(scratch).resolve())
                    direct = [direct[0], "-D", f"TEMP={temp}", *direct[1:]]
                    env = dict(_ENV, TMPDIR=temp, HOME=temp)
                proc = stack.enter_context(subprocess.Popen(
                    direct, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT, start_new_session=True))
                events = stack.enter_context(selectors.DefaultSelector())
                events.register(proc.stdout, selectors.EVENT_READ)
                try:
                    while True:
                        if cancel_event is not None and cancel_event.is_set():
                            error = "Command cancelled."
                            break
                        if time.monotonic() >= deadline or len(data) >= 128 * 1024:
                            error = "Command exceeded the local time or output limit."
                            break
                        if events.select(.1):
                            chunk = os.read(proc.stdout.fileno(), 8192)
                            if not chunk and proc.poll() is not None:
                                break
                            data.extend(chunk)
                finally:
                    if proc.poll() is None:
                        self._terminate_group(proc)
                code = proc.wait()
        except OSError:
            return ToolResult(name=self.name, content="Unable to run this local check safely.", is_error=True)
        output = data.decode("utf-8", errors="replace").strip()
        return ToolResult(name=self.name, content=f"{error or output}\n(exit code: {code})\n[cwd: {cwd}]",
                          is_error=bool(error or code), display_kind="terminal",
                          metadata={"cwd": cwd, "exit_code": code})
