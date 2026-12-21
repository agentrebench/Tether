# Native terminal Python boundary

The macOS host keeps the existing Python agent engine, tools, knowledge model,
sessions, and shell-theme support. Its private `tether native-app` command has
seven actions.

- `settings`: one JSON line containing protocol `1`, `shell`, `theme`, `font`,
  `theme_file`, `home`, and `themes` (`id`, `name`, `source`). No credentials or
  unrelated config is serialized. Output is limited to 1 MiB.
- `save-settings`: read one JSON line of at most 16 KiB, containing exactly the
  four string fields `shell`, `theme`, `font`, and `theme_file`. Reject duplicate
  or unknown keys and invalid values, save through the existing appearance
  helper, then return the settings object. It does not wait for input EOF.
- `shell [--theme ID] [--cwd PATH] [--tmux NAME]`: claim the supplied PTY, run a login shell
  in its own foreground process group, preserve existing startup files, and own
  the private theme directory until the shell exits. The theme override affects
  only that pane and never saves preferences. The host supplies bundled commands
  through PATH. HUP/TERM close the shell and its jobs; normal terminal Ctrl+C
  targets the foreground job. The native host must keep draining PTY output.
  With `--tmux NAME` the pane attaches to session `NAME` on Tether's private
  tmux server (`tmux -L tether`), creating it with the themed login shell when
  it does not exist. Names are 1–32 characters from `[A-Za-z0-9_-]`; anything
  else is rejected before tmux sees it. A hangup detaches the client and
  leaves the session running. The private server configuration (written to a
  temporary file, applied only when the server starts) keeps tmux's status line
  off, enables mouse mode, and forwards copies as OSC 52.
- `sessions`: one JSON line `{"protocol": 1, "tmux": bool, "sessions": [{"name", "cwd"}]}`
  listing live sessions on the private server (at most 64, foreign names
  filtered). `tmux` is false when the executable is missing. With `--tmux NAME`
  this returns `{"protocol":1,"pid":PID}` for the active pane instead. The host
  checks that the process is a shell launched by tmux and reads its directory
  with libproc. A missing pane fails the request.
- `end-session --tmux NAME`: kill that session; replies `{"protocol": 1, "ended": bool}`.
- `agent [--cwd PATH]`: claim the supplied PTY and enter the existing agent
  chooser followed by compact chat. Model selection, approvals, clarifying
  questions, cancellation, queueing, and persistence keep their existing behavior.
- `assistant` serves terminal conversations on a long-lived pipe, starting
  unbound with tools off. The initial process directory is a private scratch
  folder. The host binds a real terminal for each request.

Settings failures return `{ "protocol": 1, "error": "..." }` with exit code 2.
Shell and agent failures use their terminal's ordinary error display.

## Resident assistant protocol, version 1

One worker serves the app. The active client owns its replies, approvals and
cancellation until the turn ends. Other windows receive only the worker ID,
model label, mode and availability. Its UTF-8 NDJSON messages carry
`"v":1` and a string `type`. Each input frame is at most 60 KiB, including
the newline. The native host rejects writes outside its bounded C queue and
rejects raw terminal input for this session. WebKit decodes split UTF-8 and
JSON frames, caps incomplete frames at 512 KiB and retains up to 60 exchanges
per view. The native host supplies increasing IDs across all windows.

The page requests a host reading with `paneContext` and echoes the expected
path on `submit`, `access` or `reset`. AppKit checks the pane belongs to that window
and resolves the current shell directory again. It rejects stale paths and
constructs the worker's `scope` itself. A scope carries a positive `pane` ID,
canonical absolute `folder`, boolean `memory` and optional `terminal` string
of up to 4,096 characters. The host accepts no arbitrary workspace grant.
Worker bindings are immutable during a turn. The session cache keys on
pane, directory and memory setting, with eight inactive histories of up to
24 messages. Only bounded user and assistant text enters the cache.

The worker refreshes a directory sample and a filtered last-command excerpt
at submission. The snapshot is untrusted evidence. Project notes and work
history come from `session.memory`. The codebase model is opened lazily in
tool mode at Git roots when enabled. A first model query refreshes up to
16 visible top-level source files within a 2 MiB input budget. Approved file
edits update the corresponding source entry when automatic memory is on.
There is no home directory index or import of global last-session summaries.

| Request | Contract |
| --- | --- |
| `mode` | A boolean `enabled` switches the tool registry only while idle. History stays in memory. |
| `access` | With tools enabled and idle, select `ask` or `full` in the `access` field. Requires a host-validated scope. |
| `workspace` | Legacy unbound worker clients only. The native host never forwards this operation. |
| `submit` | A strictly increasing positive integer `id`, host `scope`, current `enabled` flag, expected `access` (defaults to `ask`) and nonempty `prompt` up to 8,192 characters. One active task and no queue. |
| `cancel` | Interrupts the matching turn and releases pending questions and approvals. |
| `approval_response` | The pending `request_id` and either `allow_once` or `deny`. A response is consumed at most once. |
| `questions_response` | The pending `request_id` and a list of `question` and `answer` pairs. An empty list skips the questions. |
| `reset` | Clears the conversation and turns off tools for the supplied scope. Project notes remain. |
| `pause`, `resume` | Release the model and tool registry, or recheck availability. |
| `shutdown` or EOF | Cancel work, release waiters, stop the owned server and close tools. |

`ready` identifies the local model, the granted folder (empty for scratch)
and the effective switch state. A Full access acknowledgement also echoes
`access: "full"` and `pane`. The caller waits for that acknowledgement.
Submission alone cannot elevate permissions. The grant is memory-only,
bound to a pane, directory path and identity, and the memory setting.
Omitted access on a legacy submit drops the grant. A stale Full access
request fails before starting inference. No grant enters the history cache
or the state shared with other windows.
Setup failures emit `unavailable`. An optional `setup: "qwen4"` indicates
that no model is configured. The app offers to copy a fixed setup command
on click. The protocol never supplies executable text for setup.
A turn emits `turn_started`, optional
`loading`, `turn_delta`, `automatic_action`, `approval_required` or `questions_required`, then
`turn_completed` or `turn_failed`. The turn ID is echoed as a decimal string.
Wait for `bridge_idle` before submitting again. Deltas carry answer text,
tool names and phases. Completed edits and shell calls include `ok`, with
an optional `exit_code` or `background` for commands. The UI pairs this status
with the arguments already reviewed or an `automatic_action` notice naming
the tool and a bounded command or filename label. Only the final tool result
determines success. Raw tool output, private reasoning and
diagnostic fields are excluded. Approval requests carry the actual
tool arguments for review. The UI renders untrusted values as text nodes.

The worker copies the terminal configuration in memory, clears provider
credentials and starts its own llama.cpp process on a private Unix socket.
It uses one slot and caps context at 32,768 tokens. A task has a 90-second
load deadline, then a 15-minute turn deadline. The engine checks a ceiling of
24 iterations and 100,000 cumulative inference tokens per task between calls,
respecting lower configured limits. Approved background commands have a
timeout of at most 15 minutes. Conversation state does not survive a worker
restart. The client never resends interrupted prompts.

## Native zsh link

For a new plain zsh pane, AppKit supplies a per-pane `TETHER_SHELL_LINK` path
inside a private directory. The launcher consumes the variable and sources
the hook after the user's login setup. Every gesture has one request slot
and a bound ZLE key (`ESC [ 777 ; 1 ~`). `C` followed by an absolute path
from the native chooser calls the shell's `builtin cd --` with that literal
argument. `L` followed by a one-use 32-digit hex identifier takes an editable
line up to 8,192 characters, clears the buffer and answers the requesting pane.
Neither operation sends Return. The host expires an unread slot after two
seconds and cleans the private directory on exit.

The shell sends `OSC 777;tether;1;shell;EVENT BEL`. Events are `editing`,
`left`, `begin`, `end;STATUS`, `moved`, `failed`, `long`, or
`line;ID;BASE64`. The view accepts a line only for a pending user gesture and
matching ID. OSC cannot grant paths or approve actions. Command markers let
the renderer sample up to 2,400 characters from the last completed command
in the normal buffer. Moving directories and alternate screens clear it.
Other shells and tmux use the explicit inline Tether prompt and the same
host-side cwd checks.

## Activity OSC

The agent action enables `TETHER_NATIVE_ACTIVITY=1`. Only an opted-in TTY emits:

```
ESC ] 777 ; tether ; 1 ; SEQUENCE ; PHASE BEL
```

The decimal sequence increases for each changed phase in one emitter/PTY.
Valid phases are `thinking`, `reasoning`, `working`, `waiting`, `success`, and `idle`.
`thinking` starts at an actual model request; `reasoning` starts when the provider
reports its private reasoning channel. Text/tool activity clears the orb.
`waiting` covers approvals and questions. Only an active turn with stop
reason `completed` emits `success`. The display treats this as a brief reply
completion indicator and forwards `idle` to the light game. Cancellation,
errors, and cleanup go straight to `idle`. Subagent snapshots expose an additive enum
`phase` so concurrent model work can contribute without exposing model content.
The messages never contain reasoning text, prompts, tool arguments, or secrets.
They are UI metadata, never an approval, authentication, or execution channel.

The host consumes OSC 777 only for its agent pane, validates the small enum and
sequence, and discards activity on PTY exit. The interactive light may be visible
only for `thinking` or `reasoning`. Waiting for a user's answer must take priority.
Existing terminals, plain pipes, and the separate NDJSON desktop bridge remain
usable without this extension.

## Native agent chooser

An opted-in Agent PTY displays its normal terminal chooser and emits the
following presentation messages in the alternate screen.

```
ESC ] 777 ; tether ; 1 ; picker ; JSON BEL
ESC ] 777 ; tether ; 1 ; picker ; settings BEL
ESC ] 777 ; tether ; 1 ; picker ; chosen ; INDEX BEL
ESC ] 777 ; tether ; 1 ; picker ; closed BEL
```

The ASCII-escaped JSON contains up to eight `rows`, a zero-based `selected`
index and a short setup `message`. Each row contains a display name, model
label, setup status, Boolean setup flag and terminal glyph. The settings row
has index `len(rows)`. The entire message is capped at 16 KiB. Identical
renders are deduplicated. The host renders labels as text. A click emits one
fixed key (F13–F20 for providers or F2 for settings). All provider and
credential checks stay in Python. The settings dialog temporarily restores
the PTY view. A successful selection updates the tab name. Closing the
chooser or entering the composer permanently disables the view for this PTY.
No shell text, model output, keys or commands are sent through this protocol.

## Compact composer resize

The opted-in compact composer also emits bounded, content-free OSC 777 messages:

```
ESC ] 777 ; tether ; 1 ; input ; ready|prepared|closed BEL
```

`ready` advertises the active prompt's resize binding; `closed` withdraws it.
Before changing this pane's terminal grid, the display sends `ESC [ 24 ; 2 ~`
(F24 / Shift-F12). The prompt temporarily suspends rendering through
prompt_toolkit's `in_terminal`, erases the composer at the old grid size, and
emits `prepared`. The display then resizes xterm and the PTY together. Once the
PTY size changes, the prompt redraws at the new size and advertises `ready`.
This prevents normal-buffer reflow from shifting the live prompt before its
old contents can be erased. Transcript lines and the input buffer are retained.

At most one preparation is pending per pane. The Python wait is bounded to
500 ms; the display falls back after 750 ms if no acknowledgement arrives.
Raw input remains queued without echo during preparation; cancellation unwinds
the prompt_toolkit context. Closing the pane cancels its display timer.
No binding or OSC is installed for non-native/non-compact prompts. The existing
activity sequence is independent of these composer messages.
