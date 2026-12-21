<img src="emote_assets/Tether_Sea_Mascot_Assets/squid.png" width="84" alt="Tether giant squid">

Tether
========

**Not another harness.**

Every coding agent ships the same loop: prompt → tools → model → repeat. Swap
the model, swap the shell, and you have a new product with the same weakness —
it wakes up every session as a first-day contractor. It greps and embeds its way
to a working theory of your repo, does the task, exits, and the theory
evaporates. Six months in, it knows nothing on Monday that it didn't know on
day one.

<p align="center">
  <img src="docs/assets/tether.png" alt="Tether desktop app: a project-scoped session with provider, model, latency profile, memory and plan-mode controls" width="900">
</p>

Tether keeps the loop and fixes the amnesia. The model is replaceable; the
project understanding stays **tethered to you**.

> ### The persistence model — why it matters
>
> Tether keeps a **persistent codebase mental model** per repository: a
> queryable store of what the agent has *concluded* about your code — what
> owns what, what a change affects, which patterns are allowed — with every
> conclusion **cited to a specific slice of the repo at a specific commit** so
> it can be re-checked instead of trusted.
>
> That is the difference between an assistant and a colleague. A colleague who
> has worked in your repo for six months answers "what does touching
> `RefundService.refund` break?" from memory and then glances at the code to
> confirm; a harness re-derives it from grep every time, inconsistently, and at
> full token cost. The model is consulted **before** retrieval, beliefs demote
> themselves as the code drifts, architectural rules compile to graph queries
> that return counterexamples, and the store's growth is bounded by the active
> surface of work — not by repo size or history. None of it lives in the model,
> so switching providers costs you nothing.
>
> Two runnable proofs, not a promise. (1) The retention test: delete the
> derived index, disable grep and embeddings, and the agent must still answer
> *affects / owns / allowed* from retained beliefs, re-fetching only the cited
> slices to verify — it passes. (2) The cost test
> ([`docs/persistence-benchmark.md`](docs/persistence-benchmark.md)): the same
> model answering the same questions about this repo, with and without the
> persistent model — **36% fewer tool calls, 32% fewer tokens, 20% faster,
> and 100% vs 92% recall**; an "is this allowed?" question drops from 14 tool
> calls to 4.5. Where the model has nothing recorded, consulting it costs a
> little — the store has to be load-bearing, so Tether learns automatically:
> after each substantive turn it records what the turn established, every
> claim cited to a real file at the current commit. Details below and in
> [`docs/codebase-mental-model/`](docs/codebase-mental-model/).

Local-first, model-flexible, terminal and desktop. Run fully offline with
`llama.cpp` and an open-weight GGUF, or point the same harness at DeepSeek,
Kimi, OpenAI, GLM, Anthropic, Codex, or any OpenAI-compatible endpoint. Nothing
about your project knowledge changes when the model does.


Why it is different
-------------------

Three things Tether does that a harness does not:

**1. It keeps conclusions, not transcripts.**
Underneath every interface is a persistent, queryable **codebase mental model**
([`core/codebase_model/`](core/codebase_model/), designed in
[`docs/codebase-mental-model/`](docs/codebase-mental-model/)). Two layers with
opposite cost models, kept strictly separate:

| | Derived substrate | Inferred layer |
|---|---|---|
| Produced by | parsers / static analysis | the model, while it works |
| Regenerable? | yes — a view of `HEAD`, rebuilt in `O(Δ)` | no — each belief cost an LLM call |
| Confidence? | none; it is ground truth | yes; defeasible, demoted as code drifts |
| Where bugs hide | nowhere (re-runnable) | here — so this layer is built to be *checked* |

The agent consults the model **before** retrieval — *what owns refunds, what
does this change affect, is this pattern allowed here* — and only then fetches
code. Grep and embeddings are the fallback, not the first move.

**2. Beliefs are checkable, not merely asserted.**
The design's one through-line: *maximize the fraction of the model that is
checkable; minimize the fraction that is asserted.* Every belief carries a
content-addressed citation into the repo itself
(`billing/refunds.py @ RefundService.refund @ commit abc123`), so it can be
re-fetched and re-verified long after whatever index produced it is gone.
Architectural rules are compiled to deterministic graph queries that return
counterexamples with a file and a line, not a confidence score. Conflict
resolution branches on belief type — derived facts refresh, descriptive beliefs
demote, prescriptive invariants raise a violation — so a rule the code breaks is
reported as a violation instead of being quietly "updated" away.

There is a runnable acceptance test for whether any of this is real: build the
model, **delete the entire derived substrate, disable grep and embeddings**, and
hand the agent a task. If it still answers *affects / owns / allowed* from
retained beliefs and re-fetches only the cited slices to verify before editing,
it learned. If it stalls, the beliefs were decoration. That test passes today
([doc 11](docs/codebase-mental-model/11-acceptance-test.md)). Drive it with
`/persistence` in the REPL.

**3. The system around the model compounds; the model is a commodity.**
The store fills as a by-product of work: after each substantive turn a small
extraction pass records durable, cited beliefs, invariants and decisions
(`codebase_model_auto_learn`), the substrate re-indexes edited files, and the
desktop builds the model in the background on first open. Skills, session
history, approvals, tool traces, task checklists, and
project-specific learning live in Tether and survive a provider switch. Growth is
bounded by the *active surface area of work*, not by repo size or history, so
the store stays small and honest as the code churns underneath it for years.
Switching models is cheap because nothing you have taught Tether about your
project is stored in the model.

Provider menus and a desktop shell make Tether accessible. The compounding,
model-independent project knowledge is the part that is hard to copy.


macOS app
---------

**[Download Tether 0.4.2 RC 1 for Mac](https://github.com/agentrebench/Tether/releases/download/macos-v0.4.2-rc.1/Tether-0.4.2-macos-arm64.zip)**
for Apple silicon and macOS 26 or later. The app is signed with Developer ID
and notarized by Apple. It includes the resident agent, Voice and Tether Light.
See [release notes and checksums](https://github.com/agentrebench/Tether/releases/tag/macos-v0.4.2-rc.1)
or [the stable 0.4.1 release](https://github.com/agentrebench/Tether/releases/tag/v0.4.1).

Follow the [Mac installation guide](docs/native-macos-app.md#install-on-a-new-mac)
to verify the ZIP and put Tether in Applications. To add the local
Qwen4 35B model, run this once in Terminal after installing the prerelease.

```sh
/Applications/Tether.app/Contents/Resources/bin/tether setup --qwen4
```

The 24.5 GB download resumes if interrupted. It includes a matching
llama.cpp runtime. Click **Retry** if Tether is open, then press **⌘1**.

The current source build under `native/` opens a real terminal. Type a
command and press **Return** to run it. At a zsh prompt, type a question and
use the **↑** button or **⌘Return** to send that line to Tether without
running it. **⌘1**, **Chat** or the squid opens an inline Tether prompt in
the same session. **Esc** returns to the terminal. The built-in assistant
uses the configured local GGUF, such as Qwen4 35B, and leaves your terminal
provider selection alone.

Use **Browse** or `cd` to change projects. Tether checks the active shell's
directory for each request, including voice input. It can explain a folder
from a sample of filenames, a relevant README excerpt and the last completed
zsh command. Click **Last output** to exclude the command and its output.
Turn on **Agent mode** and choose permissions beside the switch. **Ask**
reads ordinary files and runs safe inspections, then pauses before edits.
**Full access** also creates files, edits code and runs supported local checks
in the current folder. Both modes ask before destructive or sensitive actions.
Changing folders or panes returns to Ask.
See [the Mac guide](docs/native-macos-app.md) for scope and other shells.

With **Memory on**, Tether recalls project notes and recent work across
launches. Say “Remember that we use pnpm” or enter `/remember we use pnpm`.
Use `/memory` to review notes. **Memory off** opens a separate conversation.

Close the main window to leave Tether running. Use the squid in the menu bar
to reopen it, stop a task, pause the assistant or opt into **Open at Login**.
**⌘Q** ends the session. The microphone only starts when you request dictation.

**Terminal** opens a normal login shell, with resizable terminal, agent, and
monitor panes in one session, clickable zsh-theme settings,
live theme previews, a bundled Nerd Font, and btop included. A VS Code-style
Explorer shows expandable folders beside a read-only, syntax-highlighted file preview
and the live terminal. Drag the grip above Tether to resize the prompt, reply
or approval. Double-click to reset it. Replies support formatted lists, tables
and highlighted code with **Copy code**. **Settings → Appearance → Color theme**
includes Tether Dark and Tether Light, VS Code, Gruvbox, Dracula, and
Solarized palettes, independent of shell prompt themes. File browsing starts
closed. **Files** or **⌘B** toggles the browser and preview.
The squid shows when a Tether agent is thinking, working, waiting for
input, or finished replying. **⌘,** opens Settings.

**Voice** (⌥⌘V) types into the current shell, Claude Code, Codex or Tether
chat. Allow Microphone and Speech Recognition on first use. Start talking
when the level meter appears. Words appear at the cursor as you speak.
Pause or tap Voice again to finish. Esc cancels. Edit the line in place
and press Enter when ready to submit. Recognition runs on this Mac and
requires a supported on-device language. A remote agent receives submitted
text as usual.

Choose **Agents** in the left sidebar to open the optional provider picker
in a terminal pane. The underline marks the active
session tab. **Files**, **Terminal**, **Monitor** and **Settings** stay
available in the sidebar.

Right-click any pane or use its **···** menu to rename it or move it left, right, up, or down.
**＋** beside the tabs or **⌘T** opens a new tab. A tab running Claude Code or Codex is labelled
with that agent and its session title, so sessions are told apart without clicking through them.
Double-click a session tab to name it; the name becomes the window title.
The file tree follows the focused shell as you `cd`; turn that off in the Explorer's **···** menu.
Drag a pane's title bar onto another pane's edge to dock it there. Explorer's
**···** opens its folder, refresh, Open in Finder, hidden-file, collapse, and close actions;
right-click a file or folder to show it in Finder or copy its path. Folders use
colored Material-style icons, and the terminal scrollbar stays visible while
there is history to scroll.
Open more windows with **⌘N**. Highlighting text copies it, and ⌘C/⌘V, the Edit
menu, and the pane's right-click menu copy and paste regardless of focus. Turn on
**Keep shells running between launches** in Settings to run new terminals in
named tmux sessions that survive quitting the app and reattach on the next launch.
Hover at a terminal's right edge to reveal its scrollback bar. Claude Code and
Codex conversations can follow the app theme: recognized assistant prose uses
the accent color and human text uses the foreground color. The pane menu lets
you select the CLI or restore its original colors.

The agent engine and project knowledge remain in Python. C23 owns terminal
processes and the light game, with a small Cocoa/WebKit display adapter.
Build with `python scripts/build_macos_app.py --fetch`, then open
`dist/macos/Tether.app`. The current package targets Apple Silicon macOS 26+.
Create a local installer with `bash desktop/scripts/package_macos.sh --adhoc`;
the native app DMG and its SHA-256 checksum are written to `dist/macos/`.
See [native app usage, architecture, and verification](docs/native-macos-app.md).

Terminal workspace
------------------

Run `tether` in a project directory to open a **normal terminal** immediately.
No provider selection, sign-in, or model server is needed. Your login shell handles
commands, history, completion, Ctrl+C, Ctrl+D, Ctrl+W, and full-screen programs.
A single tab bar gives you **+** for another terminal, **Split** for a shell beside
the current one, **Agent** for an optional Tether chat, and **Settings** for themes.
Click tabs to switch and **×** to close a tab. Exiting the last shell exits Tether.
Small windows show one tab/pane at a time and keep the other processes running.
New terminals start in the directory where you launched Tether.

The **Explorer** sidebar shows folders first and loads them as you expand them.
Click **Files** or press **F3** to focus it; press F3 again while browsing to hide
it. Use **Up/Down** to select, **Left/Right** to collapse/expand, and **Enter** to
preview a file. Previews are read only, with line numbers and scrolling. **Esc**
returns focus to the shell. **F5** refreshes the explorer or preview; **.** toggles
hidden files while browsing. Click **Folder** or press **O** in the tree to choose
a different root. That folder becomes the starting directory for new terminals;
existing shells keep their own directories. Small terminals show the focused
tree, preview, or shell at full width; **F3**, **Tab**, and **Esc** switch focus.

**F2** opens Settings, **F4** opens a terminal, **F6** switches panes, **F7** switches
tabs, **F8** splits right, and **F9** opens an Agent tab. Normal shell key bindings
are passed through. Scroll the mouse wheel or press **Shift+PageUp** to browse
terminal history; **Esc** returns to the live prompt. `tether terminal` explicitly
opens this workspace.

The **Agent** tab shows the provider picker only when requested, then starts a
compact Tether chat. You can return to your shell at any time by clicking its tab.
**`tether chat`** (`tether start` and `tether run` also remain available) opens
that same compact chat in your own terminal, so the conversation looks the same
in a plain terminal window as it does in the native app's Agent pane: no framed
input box, no sidebar. Choose Claude, Codex, GPT,
DeepSeek, Kimi, GLM, or a local model with Up/Down and Enter, or click an entry.
The picker retains its Tether logo and animated light, shows credential
readiness, and includes configured custom providers. After selection, compact
chat uses a small session heading and an input that grows with your text, up to
eight rows. Its colors follow the terminal palette. Enter sends; Alt+Enter
adds a newline. Slash completion and input history remain available.
Add `--workspace` for the full conversation workspace described below.
Explicit model/resume options skip the picker. `--plain`, pipes, and `TERM=dumb`
retain the original scrolling prompt.

### Full conversation workspace

Run `tether chat --workspace` (or `tether start --workspace`, `tether run --workspace`).
A persistent left sidebar shows the host and its sub-agents with distinct provider marks
(Claude, GPT, Codex, DeepSeek, Kimi, GLM, and local models), model names, and live
status. Click an agent or use **Alt+Up/Down** to inspect its task, tool activity,
and result; **Esc** returns to the conversation. These are Tether's own agents,
not independently launched CLI processes. Sub-agents currently inherit the
host's provider and model.

The conversation streams alongside the sidebar while the composer stays
available. **Enter** sends, **Alt+Enter** adds a line, **PageUp/PageDown** scroll,
**Ctrl+End** follows new output, **Ctrl+C** interrupts work, and **Ctrl+D** exits
when the composer is empty. Type during a turn to queue a follow-up; approval
and clarification answers use the same composer. **Ctrl+B** toggles the sidebar,
which also hides automatically in terminals narrower than 72 columns.

Use `/effort` to choose the active model's reasoning level with **Up/Down** and
**Enter**, or set it directly with `/effort high`. The picker shows only supported
levels (or enabled/disabled for models with a thinking toggle), marks the current
setting, and saves your choice for the next request and future launches. The
conversation header and `/model stats` show the selected effort. `/effort list`
prints numbered choices; `/effort stats` shows the current setting. Selecting a
different model loads that model's default reasoning setting.

Use the toolbar's **← → ↑ ↓** buttons to split the active pane in that direction.
Each split is a regular login shell: run `claude`, `codex`, or any other installed
command. **Ctrl+W**, then an **arrow key**, creates a split; **F6** switches panes
and **Ctrl+W**, then **X**, closes the selected shell or file pane. Click a pane
to focus it. Ctrl+C and ordinary terminal keys go to the selected shell. Closing
a shell pane or exiting Tether terminates that shell and its foreground job.
On small windows, Tether shows the active pane; F6 still switches between them.

Click **⚙ Settings** (or **F2**) for a menu of **Shell & appearance**, **Project
folder**, **Model**, and **Reasoning effort**. Model and reasoning choices use the
same pickers as `/model` and `/effort`; finish or stop active work before changing
them. Local models stay loaded for the session, and models without reasoning
controls show an explanation.

Choose **Project folder** to browse and open a folder. Its expandable
file tree appears in the sidebar: click a folder to expand it or a file to preview
it. **F3** toggles the tree; use **Up/Down**, **Left/Right**, and **Enter** to browse,
and **F5** to refresh. Settings also offers a hidden-files toggle. Opening a folder
changes Tether's working directory and the starting directory for new shells;
existing shells keep their own directories. Finish or stop the current Tether task
before changing folders. File previews are read only.

Use `tether --plain` (or `tether start --plain`) for the original scrolling
REPL. Pipes and `TERM=dumb` select that mode automatically. Provider marks use
standard Unicode characters and text labels, so no Nerd Font is required.

### Zsh themes and Powerline fonts

Click **Settings** in the terminal tab bar. Search and scroll through **142 included
Oh My Zsh themes** from the [official collection](https://github.com/ohmyzsh/ohmyzsh/wiki/Themes),
including **agnoster**, **robbyrussell**, **af-magic**, **bira**, and **avit**. Your installed
themes and the built-in Minimal and Powerline prompts appear in the same list.
The catalog discovers `$ZSH`, `~/.oh-my-zsh`, custom themes, and common system
installations. The included themes work offline without an Oh My Zsh installation;
your installed/custom versions take precedence when names overlap.
Choose a theme and click **Preview** to try it in a real shell without changing
your saved preference. Click **Use theme** to keep that preview, or **Browse themes**
to try another. **Save** persists the selection and opens a terminal using it;
existing shells and running jobs are preserved. Cancel/Escape discards dialog edits.

The default **Existing shell theme** keeps your shell's own configuration.
**Custom file** loads a local zsh theme after normal startup. Common shells and
built-in prompt glyph modes are selectable. Font modes affect the built-in
Powerline prompt; installed themes use their own glyphs. Tether does not edit
`.zshrc` or install a shell framework. The agent picker and full conversation
workspace also offer this theme catalog (saved changes apply to new shells).

Terminal commands remain available as an alternative to the settings menu:

```bash
tether theme show
tether theme list
tether theme set agnoster       # included; no separate Oh My Zsh install needed
tether theme set powerline --shell zsh --font powerline
tether theme set powerline --font nerd
tether theme set custom --file ~/.config/zsh/my-theme.zsh
tether theme set inherit
```

Choose a Powerline-patched font or [Nerd Font](https://www.nerdfonts.com/) in your
terminal emulator's font settings to render those glyphs. Tether's terminal UI
uses the host terminal's font; it cannot select or install fonts for that app.
The **ascii** mode works with ordinary fonts and is the default. The `--font`
setting controls Tether's built-in prompt, not a custom or inherited theme.
Themes require zsh to be installed; the default inherited shell still works
without it. See [the shell implementation notes](docs/shell-themes.md).

### Runtime migration baseline

The first migration increment adds optional metadata-only Python tracing, a
versioned task/DAG contract, and an offline end-to-end edit/verification harness:

```bash
python scripts/runtime_bench.py --output /tmp/tether-baseline --repetitions 5
```

The output directory must be new. Each case records a pinned fixture commit,
patch hash, verification command, exit code, log, and elapsed time. The harness
uses deterministic model replay and real file tools; its simulated token counts
and timings do not establish real-model quality, latency, or cost improvements.
Set `runtime_trace_dir` to an absolute directory in Tether's config to trace
normal Python engine turns. It is disabled by default. See
[the runtime contracts and limits](docs/runtime-protocol.md).


Desktop app
-----------

The desktop app in `desktop/` (React, TypeScript, Tauri) is the same Tether,
scoped to one project. Pick a folder, and you get a multi-turn session with
streamed model and tool activity, tool cards, live sub-agent cards, a task
checklist, queued follow-ups, background shell jobs, and optional LSP
navigation — all running on the same Python engine and tools as the terminal.
The runtime sheet switches between local GGUF and any remote provider, with
model-specific reasoning controls and per-provider key setup.

Anything restricted asks first: **Allow once**, **Allow full session**, or
**No** — and a No ends the turn and hands control back to you.

First launch sets itself up: the app checks for the Tether engine and, if it's
missing, installs it for you (pipx, no sudo) and builds llama.cpp on request
for local models — all from a dialog with a live log. `tether doctor` shows
the same status from the terminal.

```bash
cd desktop
npm install
npm run desktop:dev                 # development
npm run dmg -- --legacy              # macOS: package this Tauri desktop app
npm run linux                       # Linux (experimental): dist/linux/*.{AppImage,deb,rpm}
```

macOS is the supported desktop platform. The **Linux port is experimental**:
it builds and packages in CI (AppImage/deb/rpm, needs `bubblewrap` for the
shell sandbox) but has not been exercised end to end yet — expect rough edges
around the window chrome and WebKitGTK rendering. See
[`docs/desktop-app.md`](docs/desktop-app.md) for the architecture, platform
requirements, packaging, and roadmap.

When moving the project to a fresh repository, use the sanitized export process
in [`docs/repository-handoff.md`](docs/repository-handoff.md).


Requirements
------------

- **Standalone CLI:** macOS or Linux on arm64 or x86_64; Python is bundled.
- **Source/development install:** Python 3.10 or newer.
- **For local mode:** a GGUF model file, plus enough VRAM to load it. CUDA / Metal acceleration is optional but expected. `llama.cpp` is built for you by `tether setup`.
- **For remote mode:** an API key for your chosen provider. Nothing else to install.
- `prompt_toolkit` and `pygments` are bundled in the binary or installed as package dependencies.


Install
-------

### Standalone binary

The release installer downloads the matching binary, verifies its SHA-256,
and installs it as `~/.local/bin/tether`. No Python environment or repository
checkout is needed to run it:

```bash
curl -fsSL https://raw.githubusercontent.com/agentrebench/Tether/main/install.sh | sh
# Open a new terminal if the installer added ~/.local/bin to PATH.
tether remote <provider>
tether
```

The installer adds the directory to zsh/bash startup files when needed and
prints the command to update the current shell. Other shells receive manual
PATH instructions. Set `TETHER_INSTALL_DIR` to choose another destination,
`TETHER_VERSION` to pin a release tag, or use `--no-modify-path` to manage PATH
yourself. Re-running the installer updates the executable and preserves config
and sessions. An existing pipx symlink is replaced without modifying its venv.

Release assets are produced by `.github/workflows/cli-binary.yml` on `v*` tags;
the download installer requires a release containing those assets. To install
the changes directly from this checkout before a binary release is published:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install '.[bundle]'
.venv/bin/python scripts/build_binary.py
./install.sh --binary ./dist/tether
tether
```

The build produces `dist/tether` plus a platform archive and checksum. It bundles
the interpreter, dependencies, and built-in skills, and excludes local config
and API keys. Build on each target OS/architecture; local GGUF mode still needs
`llama.cpp` (`tether setup`). Converting Hugging Face weights to GGUF additionally
requires a separate Python installation and the conversion dependencies.

### Editable source install

For development, keep an editable Python installation instead:

### Fast path — clone, seed config, install

The repo ships a sanitized `config/config.json.example` (empty key fields). The real `config/config.json` is gitignored — keys belong in the environment or in `~/.tether/config.json`, never in the repo.

```
git clone https://github.com/agentrebench/Tether.git Tether
cd Tether
./bin/tether-install-config           # seeds ~/.tether/config.json (0600) from config/config.json[.example]
pipx install -e .                        # or: pip install --user -e .
tether remote <provider>                 # pick a provider; it prompts for a key if none is set
tether start                             # terminal REPL
```

`tether-install-config` is idempotent: it refuses to clobber an existing `~/.tether/config.json` unless you pass `--force`. It prefers a local (gitignored) `config/config.json` if you keep one, and falls back to the tracked example. Any remote provider gets you a working REPL on first run with just an API key — no GGUF or llama.cpp build needed.

The config keeps `model_path` empty. Set it (or run `tether start` and use the interactive model selector) only when you want local-llama mode.

### Editable install with pipx

```
brew install pipx          # macOS  (or: sudo apt install pipx on Debian/Ubuntu)
pipx ensurepath            # adds ~/.local/bin to PATH; restart shell after

git clone https://github.com/agentrebench/Tether.git Tether
cd Tether
pipx install -e .
which tether             # ~/.local/bin/tether
```

pipx puts each CLI in its own isolated venv under `~/.local/pipx/venvs/tether/` and symlinks the entry point into `~/.local/bin/`. Editable mode is preserved — no reinstall after `git pull`.

To add an extra Python package later, use `pipx inject tether <pkg>` rather than activating the pipx venv directly.

### Fallback — `pip --user`

If you can't use pipx for some reason:

```
python3 -m pip install --user -e .
```

On macOS, the user-site binary directory can be
`~/Library/Python/<version>/bin/` rather than `~/.local/bin/`. If pip reports
that the script directory is not on `PATH`, add the exact directory it prints:

```
echo 'export PATH="$HOME/Library/Python/X.Y/bin:$PATH"' >> ~/.zshrc
source ~/.zshrc
which tether
```

Note: that path is version-pinned. If you ever upgrade the Python you installed against, update the export.

### Migrating from a venv-only install

If you originally ran `pip install -e .` inside an active venv, the entry point is locked to that venv. To go global, leave the venv first, then re-install via pipx:

```
deactivate
cd /path/to/tether
pipx install -e .
/path/to/old/venv/bin/pip uninstall tether   # optional cleanup
```


Using a remote API
------------------

The remote path doesn't need `llama.cpp`, a GGUF, or a GPU. Any built-in
provider works the same way — the model is a setting, not a harness.

```
tether remote                # list providers and show the current one
tether remote <provider>     # deepseek | kimi | openai | glm | anthropic | codex | custom
```

**1. Get a key** from the provider of your choice. Treat it like a password —
anyone holding it can spend money on your account. If it ever leaks (pasted in
chat, committed, screenshotted), rotate it immediately.

**2. Make the key visible to Tether.** Pick one:

**Option A — environment variable (preferred, never on disk).** Each provider
reads a conventional variable; `tether remote <provider>` prints the one it
expects, and `tether key` shows whether it's set:

```
echo 'export <PROVIDER>_API_KEY="...your-key..."' >> ~/.zshrc   # e.g. OPENAI_API_KEY, KIMI_API_KEY
source ~/.zshrc
```

Caveats:
- `~/.zshrc` is sourced for *interactive* zsh shells only. GUI launchers and cron read `~/.zshenv` instead — put it there if you ever invoke `tether` from one of those.
- If you sync dotfiles to GitHub, don't commit `.zshrc` with raw keys. Either gitignore it or move the export to `~/.zshrc.local` and `source` that from `.zshrc`.

**Option B — stored in config (convenient, plaintext on disk):**

```
tether remote <provider>
tether key set                                  # prompts; input is hidden
echo "...your-key..." | tether key set          # or pipe it in
```

Tether chmods `~/.tether/config.json` to `0600` on every save so other accounts on the box can't read it. Keys are stored per provider, so switching providers doesn't lose them. The env var still wins when both are set.

**3. Run:**

```
tether remote                                   # confirms: provider=<name>, api key=set
tether start
```

If neither key source is configured when you run `tether remote <provider>`, it offers to capture and store one inline. Inside the REPL, `/provider <name>` switches providers without restarting. `/model` opens a searchable picker for the active provider; use arrow keys and Enter, or `/model <model-id>` to select directly. `/model list` prints a numbered list, `/model <number>` selects from it, and `/model refresh` reloads the list. Codex reads its installed CLI catalog, including new models such as GPT-6 Astra, while API providers use their own model endpoints. If discovery is unavailable, Tether labels the fallback catalog. `/model stats` shows the active model and token usage.

**Custom OpenAI-compatible endpoint** (anything speaking `/v1/chat/completions`):

```
tether remote custom \
    --base-url https://api.example.com \
    --model <model-id> \
    --api-key-env MY_API_KEY
export MY_API_KEY="..."     # or: tether key set
tether start
```


Using a local GGUF model
------------------------

For Qwen4 35B on Apple silicon, [the Mac setup command](docs/native-macos-app.md#install-on-a-new-mac)
installs both the runtime and model. For other local models, follow the steps below.

**1. First-time setup** — clone llama.cpp and build llama-server:

```
tether setup
```

This is a one-time cost. `llama.cpp` is cloned into `~/.tether/llama.cpp` (or next to a git checkout of Tether if you develop from one; override with `TETHER_LLAMA_CPP_DIR`). Repeat the setup only if you delete that. The desktop app runs the same step from its Setup dialog.

**2. Get a model.** Two common paths:

- **Hugging Face CLI:** `huggingface-cli download <repo>` drops files in `~/.cache/huggingface/hub/` and Tether picks them up automatically.
- **Manual download:** drop `.gguf` files into a directory under one of these auto-discovered paths:
  - `~/Projects/*-GGUF/` (e.g. `~/Projects/Qwen3.6-35B-A3B-GGUF/`)
  - `~/Projects/models/`

Or register a custom location:

```
tether models                                    # show what's discovered
tether models add-dir /Volumes/External/ggufs    # remember across runs
tether models remove-dir /Volumes/External/ggufs # undo
tether start --gguf-dir /tmp/some-folder         # one-shot, no config write
```

For a split model such as [Qwen4-35B-A3B GGUF](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF),
keep all numbered shards of one quantization together in one directory.
The picker lists the set once all shards are present. Use a Qwen4-compatible
llama.cpp build. The server binds to the configured host (default
`127.0.0.1`). Allow memory for the operating system and context cache in
addition to the total file size.

**3. Make sure you're in local mode** (only if you came from a remote setup):

```
tether remote off
```

This restores the local `llama-server` provider and the previous `context_size`.

**4. Run it:**

```
tether start
```

An interactive selector lists every model found, with format / size / native context length. Tether auto-tunes `context_size`, `parallel_slots`, and KV cache type to fit your GPU memory, then launches `llama-server` in the background and drops you into the REPL.

Skip the selector when you know the path:

```
tether start --model ~/Projects/Qwen3.6-35B-A3B-GGUF/Qwen3.6-35B-A3B-Q8_0.gguf
tether stop                                      # kills the background llama-server
```


Switching between modes
-----------------------

State lives in `~/.tether/config.json` and persists across reboots:

```
tether remote <provider>  # remote mode (deepseek, kimi, openai, glm, anthropic, codex, custom)
tether remote off         # back to local llama-server
tether remote             # show current mode
```

Local model selection, KV-cache tuning, and context size are stashed when you switch to remote and restored when you switch back, so flipping doesn't lose the auto-tuned local settings.

For CI, portable installs, or managed environments, set `TETHER_CONFIG_DIR` to
redirect all runtime state without changing the process home directory.


CLI reference
-------------

```
tether start          # start server if needed, then open the REPL
tether run            # alias of start
tether serve          # run llama-server in the foreground
tether stop           # stop the background llama-server
tether setup          # clone llama.cpp + build llama-server (~/.tether/llama.cpp)
tether setup --qwen4  # pinned runtime and Qwen4 35B on Apple silicon (24.5 GB)
tether doctor         # what is installed: python, llama-server, provider (--json)
tether config         # print current config (api_key is masked)

tether remote                          # show current provider
tether remote <provider>               # switch to a built-in preset
tether remote custom --base-url … --model … --api-key-env …
tether remote off                      # back to local

tether key                             # show env var / stored key status
tether key set                         # prompt for key (hidden); pipeable
tether key clear                       # remove stored key

tether models                          # list built-in + user-added GGUF dirs
tether models add-dir <path>           # remember a directory
tether models remove-dir <path>

# common flags on start/run
--port <n>                # override server port
--model <path>            # skip the interactive selector
--gguf-dir <path>         # add an extra GGUF search dir for this run
```


REPL features
-------------

Startup status for model, runtime, workspace, tools, agent capacity. A live context bar showing estimated token usage. Approval prompts for restricted tools. Session saving, conversation compaction, summary snapshots, and persistent memory across sessions.

Slash commands:

```
/help
/clear                                  # clear context completely
/compact                                # summarize, save, then trim context
/history                                # show event history
/usage                                  # token usage
/context                                # context-window usage
/session                                # session id + cwd
/cd <path>                              # change working directory
/save                                   # save session to disk
/memory                                 # rewrite this project's notes from the conversation
/memory show                            # global + project notes
/memory log [query]                     # work log: past fixes, refactors, abandoned attempts
/memory clear                           # delete global + this project's notes
/selfcheck                              # quick compile/import smoke checks
/selfcheck deep                         # plus the unit suite
/selfcheck show                         # last saved selfcheck report
/summaries                              # list saved conversation summaries
/provider                               # show current model provider
/provider <name>                        # switch (e.g. openai, kimi, local)
/model                                 # choose a model for the active provider
/model <id or number>                   # switch within the active provider
/model list|refresh|stats               # list / refresh models / show usage
/effort                                # choose this model's reasoning effort
/effort <level or number>               # set a supported reasoning setting
/effort list|stats                      # list levels / show current effort
/persistence [status|build|…]           # the persistent codebase mental model
/skills                                 # list installed workflow skills
/learn                                  # capture project learning
/quit
```

`/selfcheck` runs a fast smoke test against the current `tether` codebase in a separate subprocess. The result is saved under `~/.tether/selfcheck/`, written into persistent memory, and injected back into the running session — so the agent can fix breakages it just introduced.

Notes memory updates on its own. After each substantive turn, the same
background extraction call that feeds the codebase model also returns short
notes — things you said or decided that no file can be cited for. Notes about
you (preferences, working style) go to `~/.tether/memory.md` and follow you
everywhere; notes about the repository go to `~/.tether/memory/<repo-hash>.md`
and are only ever loaded in that repository. Both are plain markdown you can
edit; automatic updates append dated bullets (deduplicated, size-capped,
credential-shaped text dropped) and never rewrite what is already there. This
works with every provider, since it reads only the finished turn. Set
`memory_auto_update` to `false` to change notes only through `/memory`.

Long projects get three more things. A per-project **work log**
(`~/.tether/memory/<repo-hash>.worklog.jsonl`) records finished work — a bug's
symptom, cause and fix; what a refactor moved and why; what was tried and
abandoned. It is never loaded whole: recent headlines go in the system prompt,
and full entries are attached to a request only when it names the same files or
topic. When a notes file nears its size cap it is **condensed** by one model
call rather than truncated (the previous file is kept as `.bak`, and lines
tagged `[decision]` are always preserved). And when code **moves between
files**, beliefs, invariants and decisions that cited it are re-pointed to the
new location and the move is logged; a rule whose cited code is gone entirely
is flagged for review in `/persistence`, never silently dropped. At startup the
terminal prints what it remembers about the project, or that it is starting
cold.

The desktop starts each launch with fresh context by default. Its **Memory**
switch, directly below Runtime, opts into disk-backed memory and project task
continuity across launches. Switching providers or models inside one live
session always keeps the active conversation, independently of that switch.
The adjacent **Plan mode** switch is session-only and starts off after a new
launch or New session.


What the agent can do
---------------------

Tools available to the model:

```
bash          Run shell commands with persistent working-directory state
file_read     Read files with line numbers
file_edit     Edit files using exact, line-based, insert, or append modes
file_write    Create or overwrite files
glob          Find files by pattern
grep          Search file contents with ripgrep / grep
ask_user      Ask 1-3 blocking clarification questions in the active client
todo_write    Replace the durable task checklist for multi-step work
job_list      List background commands owned by the current session
job_output    Read bounded output and status for a background command
job_kill      Stop a background command started by Tether
lsp           Definitions, references, hover, and symbols through an installed language server
agent         Launch sub-agents for parallel or scoped work
web_fetch     Fetch and reduce a web page (bounded size)
model_query   Ask the codebase mental model: affects / owns / allowed
model_record  Record a belief, invariant, or decision with a cited slice
model_check   Run compiled invariants against a diff and return counterexamples
```

Set `run_in_background=true` on `bash` for long-lived commands. Background
output is bounded in memory and remains available through the job tools until
the session ends. LSP navigation supports TypeScript/JavaScript, Python, Rust,
and Go when a compatible server (`typescript-language-server`,
`pyright-langserver`/`pylsp`, `rust-analyzer`, or `gopls`) is on `PATH`.

Desktop file tools canonicalize every path and reject absolute, relative, or
symlink escapes from the selected project. Before a desktop shell command is
launched, Tether also rejects explicit home-directory, parent-traversal, and
absolute user-data paths that resolve outside the project or temporary storage.
The command then runs under an OS write sandbox: macOS Seatbelt or Linux
bubblewrap. System toolchain reads and network access remain available so
compilers and package managers can work, while writes are limited to the
selected project and temporary directories. Linux desktop users must install
`bubblewrap`; Tether fails closed when the sandbox is unavailable. The terminal
client remains unrestricted unless embedded with an enforced workspace policy.

Built-in agent types:

```
explore       Fast codebase exploration with read/search tools
plan          Read-only planning and architecture work
general       Full tool access for complex implementation tasks
```

Sub-agents can be launched singly, repeated with a `count`, or fanned out across explicit `tasks`.


Configuration
-------------

Lives at `~/.tether/config.json` (mode `0600`).

Important fields and defaults:

Remote provider/model selections default to **1,000,000 context tokens**, including
discovered models and custom endpoints. This is Tether's configured context budget;
the service still enforces its own model limits. Saved explicit `context_size`
values remain in effect until a new model is selected. Local GGUF context continues
to follow model/GPU tuning (the local fallback below is 131072).

The Codex adapter forwards this budget through `model_context_window` and sizes
its bounded prompt serialization accordingly. `TETHER_CODEX_PROMPT_CHARS` can set
a smaller serialization cap. The old 60,000-character history and 8,000-character
per-message caps no longer discard otherwise in-budget context. Output-token
limits and cumulative cost budgets are separate settings.

```
host                      127.0.0.1
port                      8080
context_size              131072
gpu_layers                -1
gpu_memory_utilization    0.60
parallel_slots            4
max_turns                 50
max_budget_tokens         200000
compact_after_turns       20
temperature               0.7
top_p                     0.9
auto_approve_reads        true
auto_approve_edits        true
auto_approve_bash         false
provider                  local
api_base_url              ""
api_model                 ""
api_key_env               ""
api_key                   ""        # legacy single-key fallback
api_keys                  {}        # write-only per-provider keys from CLI/GUI
reasoning_effort          ""        # model-specific: none/low/medium/high/max/xhigh
thinking_mode             ""        # enabled/disabled for compatible APIs
gguf_dirs                 []        # extra dirs from `tether models add-dir`
codebase_model_enabled    true      # persistent codebase mental model (/persistence)
codebase_model_auto_learn true      # record cited beliefs after each substantive turn
memory_auto_update        true      # append notes to persistent memory after each substantive turn
```

By default Tether auto-approves read and file-edit operations so routine work doesn't get stuck behind repeated confirmation prompts. Shell commands and sub-agent launches still require approval unless you change the config.

When `provider` is anything other than `local`, the engine talks to `api_base_url` using the first configured provider environment variable (or that provider's entry in `api_keys`) instead of the local server. Reasoning effort and thinking controls are validated against the selected model; unsupported sampling fields are omitted automatically.

Model lists are not frozen: once a provider has a key, Tether asks its
`/models` endpoint what it actually serves and uses that list in the picker
(newest first, controls inherited from the provider's default model for new
IDs). Codex uses its CLI's model catalog and priority order. New releases
appear without a Tether update. Offline or without a key, the built-in catalog
is available as a labeled fallback.


How it works
------------

```
You <-> Tether REPL / desktop <-> Query Engine <-> [llama-server | remote API] <-> model
                                      |
                                      +-- tools, skills, approvals, sessions
                                      +-- persistent codebase mental model (SQLite, per repo)
```

The query engine runs an agentic loop. The model can inspect files, call tools,
review results, make edits, and keep iterating until the task is complete or a
budget limit is reached. Before it reaches for grep it can ask the codebase
model what a change affects, what owns a concept, or whether a pattern is
allowed — and the answers survive the session, the model, and the provider.


Development
-----------

The repository root *is* the `tether` package, so tests import it as
`tether.*`. Install editable, then run the suite:

```
pipx install -e .            # or: python3 -m pip install --user -e .
python3 -m pytest -q
```

Secrets never live in the repo: `config/config.json` is gitignored,
`config/config.json.example` ships with empty key fields, and `tether config`
masks keys when printing. Before publishing a fork, run the sanitized export in
[`docs/repository-handoff.md`](docs/repository-handoff.md).


Project layout
--------------

```
Tether/
    LICENSE                     MIT license
    pyproject.toml              Package metadata (used by pipx install -e .)
    cli.py                      CLI entrypoint and server lifecycle commands
    app_bridge.py               NDJSON bridge used by the desktop host
    desktop/                    React, TypeScript, and Tauri desktop app
    core/
        config.py               Config model, defaults, remote presets
        models.py               Message, tool, and usage data structures
        permissions.py          Tool approval and denial logic
        cache.py                Thread-safe TTL cache used by tools/engine
        logging.py              File + console logging setup
        skills.py               Reusable workflow skills (SKILL.md store)
        learning.py             Project-specific learning episodes
        codebase_model/         Persistent codebase mental model (see its README)
            store.py            SQLite source of truth (nodes, edges, beliefs, invariants)
            substrate*.py       Parser-derived ground truth, Python + generic languages
            beliefs.py          Defeasible belief cache: supersession, demotion, eviction
            invariants.py       Invariant compiler: rules → graph queries → counterexamples
            query.py            affects / owns / allowed / answer
            acceptance.py       The "delete the substrate, still answer" benchmark
    engine/
        backend.py              OpenAI-compatible client (local + remote)
        codex_backend.py        Codex CLI backend adapter
        query_engine.py         Agent loop, tool orchestration, memory, streaming
    tools/
        bash.py                 Shell execution
        file_read.py            File reads with line numbers
        file_edit.py            Multi-mode file editing with diff previews
        file_write.py           File creation and overwrite
        glob_tool.py            Path globbing
        grep_tool.py            Content search
        workspace.py            Canonical project paths + shell write sandbox
        jobs.py                 Background process registry and controls
        todo.py                 Durable task checklist
        lsp.py                  Narrow stdio LSP client
        agent_tool.py           Sub-agent runtime and fan-out execution
        codebase_model_tool.py  model_query / model_record / model_check
        skills_tool.py          Skill discovery and loading
        skill_manage.py         Create/update skills from a session
        web_fetch.py            Bounded web page fetch
        ask_user.py             Blocking clarification questions
    agents/
        base.py                 Shared sub-agent framework
        builtin.py              Built-in agent definitions
    session/
        store.py                Saved sessions
        history.py              Event log
        input_broker.py         Thread-safe interactive input handoff
        rationale.py            Rationale and evidence records
    ui/
        repl.py                 Terminal REPL
        banner.py               Startup banner
        colors.py               Terminal styling
        highlight.py            Inline syntax highlighting
        markdown.py             Streamed-prose renderer
    docs/
        codebase-mental-model/  Design spec for the persistence model (read 00 → 11)
        desktop-app.md          Desktop architecture, packaging, roadmap
        repository-handoff.md   Sanitized export process
    tests/                      pytest suite (needs the package importable as `tether`)
```
