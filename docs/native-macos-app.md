# Tether for macOS

The main window opens a login shell with Tether, **Voice** and the send arrow
along the bottom. **Terminal** opens another shell. **Agents** opens the
optional provider chooser. **Monitor** opens btop. The terminal works even
when the local model is unavailable.

## Install on a new Mac

1. On an Apple silicon Mac running macOS 26 or later, download the
   [Tether ZIP](https://github.com/agentrebench/Tether/releases/download/macos-v0.4.2-rc.1/Tether-0.4.2-macos-arm64.zip)
   and its [SHA-256 checksum](https://github.com/agentrebench/Tether/releases/download/macos-v0.4.2-rc.1/Tether-0.4.2-macos-arm64.zip.sha256).
   In Terminal, run `cd ~/Downloads && shasum -a 256 -c Tether-0.4.2-macos-arm64.zip.sha256`.
   Stop if the check fails.
2. Double-click the ZIP, drag **Tether** into **Applications**, then
   launch it from there. The app has a Developer ID signature and a stapled
   Apple notarization ticket. If you downloaded the earlier ad hoc build
   of RC 1, download the signed copy again. The [Mac prerelease](https://github.com/agentrebench/Tether/releases/tag/macos-v0.4.2-rc.1)
   also offers a disk image with the same signed app. The disk image has
   no separate signature.
3. To add Qwen4, click **Copy setup command** in a fresh Tether window.
   Paste the following command into Terminal and press Return.

   ```sh
   /Applications/Tether.app/Contents/Resources/bin/tether setup --qwen4
   ```

4. When setup reports that Qwen4 is ready, click **Retry** in Tether or
   reopen the app. Press **⌘1** to chat. You can also change to a project
   directory, type “Explain this directory” and press **⌘Return**.

Allow 26 GB of free space for setup. The two model files total 24.47 GB.
For comfortable use, plan for at least 32 GB of unified memory. Actual
memory use depends on the context and other apps. The terminal works without
the download. Installing the model requires no separate Python, package
manager, compiler, API key or subscription.

The bundled command downloads the two [Qwen4 35B UD-IQ2_XS files](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/tree/3260a77d6f04ad2a5b227b1915b6a1d148140fad/UD-IQ2_XS)
and the [llama.cpp b13581 Apple silicon runtime](https://github.com/ggml-org/llama.cpp/releases/tag/b13581).
It verifies SHA-256 checksums before installing the runtime or selecting
the local model. On a new Mac it stores weights in
`~/.tether/models/Qwen4-35B-A3B-GGUF/` and llama-server in
`~/.tether/llama.cpp/build/bin/`. You can also copy both original GGUF
files into that models folder before running setup to skip their download.
Leave their filenames unchanged. The setup command checks existing files,
preserves other provider settings and leaves incompatible runtimes in place.

Press **Control-C** to stop. Run the same command again to resume partial
downloads. If a checksum fails, move the named file aside first. Project
notes, shell history, credentials and provider sign-ins stay on the original
Mac. Set up any additional providers separately.

## Talk to Tether in a terminal

| At the keyboard | What happens |
| --- | --- |
| Type at the shell prompt and press **Return** | Your shell runs the line as usual. |
| Type a question at the zsh prompt and click **↑** or press **⌘Return** | Tether takes the editable line directly from zsh and answers above the controls. The shell keeps focus. |
| Click the squid, **Chat**, **Tether** or press **⌘1** | An inline Tether prompt opens in the current terminal. **Return** sends, **Shift+Return** adds a line and **Esc** returns to the shell. |
| Click **Voice** or press **⌥⌘V** | Dictation fills the focused input for review. At an idle integrated zsh prompt with **Agent mode** on, it opens the Tether prompt. In Codex and Claude Code the text goes to that CLI. |

Try `cd` into a project and type “Explain this directory” at the next zsh
prompt. Click **↑**. Use **⌘1** for other shells, saved tmux sessions, or a
zsh configuration without Tether's editing hook. When there is no line to
pick up, the arrow opens the Tether prompt. The optional zsh hook loads after
normal login files in a private startup directory. It leaves your startup
files unchanged.

**Browse** in the footer and **Open folder…** in Files change the current
zsh directory with the shell's built-in `cd`, preserving your draft. If a
program owns the terminal or the editor hook is unavailable, Tether opens
a new tab in the chosen folder. The original pane keeps running. The footer
always shows the focused shell's directory, even if Files is pinned.

### macOS folder access

macOS manages [Files and Folders access](https://support.apple.com/guide/mac-help/control-access-to-files-and-folders-on-mac-mchld5a35146/mac)
by app and protected location. For example, the system remembers a
[Documents decision](https://developer.apple.com/documentation/bundleresources/information-property-list/nsdocumentsfolderusagedescription)
for the contents of Documents. Ordinary subfolders share that grant. Desktop
and Downloads each have their own decision. Tether does not request Full Disk
Access or open a permission dialog on each `cd` or `ls`. You can review access
in System Settings → Privacy & Security → Files and Folders.

Side-by-side copies with the same bundle ID and different ad hoc signatures
can cause repeated prompts. Use the isolated development build described
below. Granting a top-level macOS permission leaves Tether's narrower
per-request working directory and tool approvals in effect.

### What Tether can see and do

For each request, macOS checks the shell's working directory. The local
model receives a sample of up to 64 visible entries. Folder questions can
also include up to 1,200 characters of a README. In an integrated zsh pane
**Last output** includes an excerpt of the last completed command and its
output in that directory. Click it to exclude that excerpt from future
requests. Changing folders or entering a full-screen program clears the
excerpt. Filtering skips common credential patterns and sensitive filenames
but cannot identify every secret. Avoid sharing sensitive terminal output.
Text already sent may remain in the current conversation.

With **Agent mode** off the model can discuss this context and draft code.
Turn it on to inspect files and act in the current folder. The home directory,
filesystem root and protected credential folders have tools and project
memory disabled. Choose a project first. Click the permission name beside
**Agent mode** while idle to switch between the two modes.

| Mode | Runs automatically | Needs your approval |
| --- | --- | --- |
| **Ask** (default) | Ordinary file reads, filenames and simple inspections such as `pwd`, `ls -la src`, `cat README.md`, `wc -l main.py` and `git status --short` at a Git root | File changes, tests and other commands |
| **Full access** | All Ask inspections, creating files, targeted edits, creating a directory or empty file, and supported local checks | Destructive or sensitive actions and anything outside the automatic rules |

Full access is temporary. Changing the active folder, pane or memory setting,
starting a new chat, switching off tools, pausing or restarting returns to Ask.
The choice applies to Tether in this terminal. It leaves other CLIs and
macOS folder permissions alone. Stricter read preferences still apply.

Automatic inspections and checks run the exact selected executable in a Mac
sandbox without shell expansion, inherited credentials or network access.
Supported checks include `node --check app.js`, `python3 -m unittest` and
`pytest -q` with a supported local Python environment in `.venv`. Python
checks have a disposable temporary folder. The project is read-only during
these checks. Tests that need extra processes or writes may fail in this mode.
Tether reports the failure without retrying outside the sandbox.

Both modes pause for deletion, overwriting existing files with `file_write`,
sensitive paths, broad content searches, web access, shell redirects, command
chains, background tasks and commands outside the supported set. Inspect
the exact request before choosing **Allow once**. **Decline** stops that
course of action. A command you approve uses a separate workspace-scoped
Bash process. Interactive zsh aliases, unsaved shell variables and virtual
environment activation do not transfer to that process.

A task keeps its original directory through approval and completion. Check the
folder above the conversation before approving if you have since moved.
The thread shows the affected filename or command status. The stop square
or **Stop Task** in the menu bar interrupts work. Earlier changes remain.
Turning off Agent mode closes the tool registry and its managed jobs.

Drag the centered grip above Tether up or down, even before sending the first
message or while reviewing a request. Focus it and press ↑ or ↓ for smaller
steps. Double-click to reset. The prompt and conversation remember separate
heights. Expand the conversation to use the entire pane and restore it to
return to the split. Replies format headings, lists, tables and code blocks
after streaming. **Copy code** copies only the code. Wide tables and code
scroll independently. HTML, images and links in replies remain inert.

### Project memory

**Memory on** recalls Tether's project notes and relevant work log entries
for typed and dictated requests. Folders in the same Git repository share
these notes. Outside Git, each directory has its own notes. Tool access
stays rooted in the current folder. Say “Remember that our mascot is
Cuttlefish” or type `/remember our mascot is Cuttlefish`. Review notes with
`/memory`. These commands work without loading the model. Notes use Tether's
existing limit of 8,000 characters per project. Older unpinned notes can
expire. Automatic updates record short preferences and successful file edits
when enabled. At a Git root, Agent mode can query Tether's persistent codebase
model and update its index for edited source files.

**Memory off** switches to a separate conversation without project notes,
work history or the codebase model. The directory and **Last output** controls
still apply. Turning memory back on restores the project conversation while
it remains cached. **New chat** requires a second click, clears the current
conversation and turns off tools. Project notes survive new chats and quits.
The app keeps a bounded in-memory history per pane, folder and memory setting.
It does not archive a transcript of the shell.

Tether uses the configured local GGUF and llama.cpp installation.
The tested runtime supports Unix sockets and `--sleep-idle-seconds`. The first
message starts the private model server. After five minutes without inference
it can release the weights and wake on demand. A missing runtime or model
shows a setup message. Retry after restoring it. The agent never falls back to
a remote provider or changes the terminal's saved model selection.

Closing the main window keeps the current chat, draft, tabs and active task
available. Reopen with the Dock icon or **Show Tether** in the squid menu.
**Pause Tether** unloads the model and switches off tools. **Resume Tether**
restores chat. **Open at Login** is optional and uses the macOS login item
setting. Closing the window does not enable listening or schedule work.
**Quit Tether** (⌘Q) ends the worker and its model. Chat history is in memory
and ends on quit. An unexpected disconnect can start a fresh worker once per
minute, with tools off and a visible break in the thread. No task is replayed.

## Everyday use

- **Voice** (⌥⌘V or Edit → Toggle Dictation) types directly at the cursor.
  Focus Claude Code, Codex, another CLI or a Tether prompt. Click Voice once
  and start talking when the listening meter appears. Provisional words
  appear inline. Pause for about 2.4 seconds, tap the button again or press
  Enter to finish. Tether inserts one editable line. Press Enter when ready
  to submit. Esc, typing or switching panes cancels pending dictation.
  Voice stays disabled in Monitor and the provider picker.
- Allow Microphone and Speech Recognition when asked. If denied, check
  System Settings → Privacy & Security. Choose the mic under Sound → Input.
  The Mac needs on-device speech support for the current locale. Check
  Keyboard → Dictation if it is unavailable. While Bluetooth audio changes
  format, Tether waits for real samples before showing the meter and retries
  a stalled input once. Capture stops on window blur or after 55 seconds.
  Only one window can dictate at a time. Tether does not store audio, write
  the clipboard or send a Return key. Inserted text is ordinary terminal
  input and follows the receiving program's history and provider settings.
- **Agents** opens a list of providers, models and setup status in the pane.
  Click a row, or use the arrow keys and Enter. **Local** runs a GGUF model
  on this Mac. A single available GGUF loads automatically with one progress
  line. When several models are available, choose from the list in the pane.
  F2 opens shell settings and Esc closes the chooser. Chat has
  a compact input that grows up to eight rows and a model/effort/context
  caption. Enter sends. Alt+Enter adds a newline. Slash completion, history,
  cancellation and approvals retain their existing behavior. Chat colors
  follow the app palette.

- **Tabs.** **＋** beside the tabs at the top (or **Shell → New Tab**, **⌘T**)
  opens a new session tab with its own shell; the other tabs keep running.
  **⇧⌘]** and **⇧⌘[** switch tabs. An unnamed tab is labelled by the agent
  running in it: **Claude** or **Codex** when that CLI is the foreground
  program of one of its panes (the focused pane first), followed by the
  session title the CLI sets, for example *Claude · Fix login bug*. A Tether
  Agent tab shows the chosen provider. A thin underline marks the active tab.
  Untitled tabs running the same agent are numbered
  (*Claude*, *Claude 2*). The label returns to the current folder when the agent exits,
  and a name you give the tab always takes precedence.
- **Files follow the terminal.** Changing directory, switching tabs or
  focusing a pane moves the Explorer to the focused shell's folder. A build
  or subshell such as `(cd build && make)` leaves the tree in place. Turn off
  **Follow terminal directory** in the Explorer's **···** menu to pin the tree.
  Each window follows its own panes. The app checks the active tmux pane's
  shell on attachment and again before a request. The most recent explicit
  Browse choice sets the startup folder for the next launch.
- **Terminal**, **Agents**, and **Monitor** open resizable panes in the
  current session. Terminals and agents split beside the focused pane when it is
  wide, or below it when it is narrow. Monitor docks below the session to give
  its dashboard more room. **⌘D** explicitly splits right; the split menu
  also splits down. Drag a divider to resize. Each pane has a title, **□** to
  maximize/restore, and **×** to close only that pane. Double-click its title to
  maximize/restore. Opening another pane restores the split layout first.
  Right-click a pane or click **···** in its title bar for **Move left/right/up/down**;
  these place the running pane at that edge of the session. Drag a title bar
  onto another pane's edge to dock beside it; the highlighted region previews
  the destination. Moving preserves the process, scrollback, and unfinished input.
  During divider dragging the text grid stays stable; it fits the new space on
  release. App-window resizing settles for 120 ms before resizing the PTY.
  Click a pane to focus it; **⌘W** closes the focused pane. The session's top
  close button closes all of its panes.
- **Naming.** Double-click a session tab, or right-click it and choose
  **Rename session…**, to name the session inline; Enter saves, Escape
  cancels, and an empty name restores the automatic label. The active session's name
  becomes the window title, so named windows are told apart in Mission
  Control and the Window menu. **Rename pane…** in a pane's **···** or
  right-click menu names that pane; the title keeps its kind icon and the
  footer shows the name beside the pane's role. Names are plain text up to 40
  characters and never reach the PTY. Saved tmux shells remember their names
  across launches; other names last for the session. Shell history, completion, job control, Ctrl+C, terminal editors,
  and fullscreen programs run through a real PTY.
  In small panes the Agent list scrolls and hides secondary details. btop's full dashboard needs at least 80 columns × 24 rows;
  maximize its pane or enlarge the app window if it shows a size message.
- **New Window (⌘N)** in the Shell menu, or **New window** in the split menu,
  opens another Tether window with its own session and panes. Windows share
  the default starting folder, settings and the thinking light. One resident worker serves all windows, one request at a time.
  Conversations and approvals stay with their originating panes. Closing a
  secondary window normally closes its panes. A window with an active
  request stays available until the task finishes.
- **Copying.** Highlighting text in a pane copies it to the pasteboard (turn
  this off in Settings with *Copy text when you highlight it*). ⌘C, the Edit
  menu, and the pane's right-click menu also copy, and ⌘V, Edit ▸ Paste, or
  the right-click menu paste into the focused pane, even when keyboard focus
  has drifted to a title bar or divider. Programs that own the mouse (tmux,
  vim) take drag events; hold **⌥** while dragging to select locally instead.
  Programs that set the clipboard with OSC 52 (tmux copy mode, vim, ssh
  sessions) reach the pasteboard too.
- **Saved shells (tmux).** Settings ▸ *Keep shells running between launches*
  starts every new terminal pane inside a named session on Tether's private
  tmux server (socket `tether`, not your own tmux). Quit the app or close a
  window and those shells keep running; reopening Tether reattaches each one
  in its own tab. Closing a pane with **×** or `exit` ends its session. tmux's
  status line is off because Tether draws the panes; its prefix (Ctrl-B) and
  mouse scrolling still work. Theme previews, Agent, and Monitor panes are
  never saved. Requires tmux on the PATH (`brew install tmux`).
- **⌘,** or the gear opens Settings. Search 142 included Oh My Zsh themes, your
  installed/custom themes, and the
  built-in prompts. **Preview theme** creates a disposable live shell pane without
  changing preferences. **Use theme** saves that selection. **Save & open**
  saves the selected shell/theme/glyph mode and creates a terminal pane. Existing
  panes and jobs stay running. Custom themes accept a local file path.
  The included collection works offline on a fresh install; local themes with
  the same names take precedence. agnoster, robbyrussell, af-magic, bira, and avit
  are included. Choosing a zsh theme automatically selects zsh for new panes.
- **Settings → Appearance → Color theme** changes the entire workbench immediately.
  Choose Tether Dark, Tether Light, VS Code Dark/Light, Gruvbox Dark/Light,
  Dracula, or Solarized Dark. Tether Light keeps the mint controls and uses
  a deeper green for readable text on pale surfaces.
  These are built-in palettes, independent of zsh prompt themes. Chrome, file
  previews, native window appearance, and running terminals update together;
  app theme selection persists without opening or restarting a shell. Importing
  VS Code extension/theme files is not currently supported.
- Drag the divider beside Explorer, above the terminal, or between any nested
  terminal splits to resize panes. The position menu in the file preview header
  docks the file **Top**, **Right**, **Bottom**, or **Left** of the terminal and
  remembers the choice. Moving the preview keeps shells and file contents intact. Focus a divider and use arrow keys for small
  adjustments, Home/End for its limits, or double-click to reset. Explorer width
  and preview height are remembered; terminal split sizes last for that tab.
- Font family and text size are app preferences. A Fira Code Nerd Font is
  bundled, including Powerline glyphs, with Menlo/Monaco and installed mono
  fonts also selectable. No system font installation is needed.
- The footer folder button changes the active shell directory or opens a
  new shell when another program is running.
- File browsing starts closed and does not list folders until requested.
  **Files** or **⌘B** opens the Explorer sidebar; pressing it again closes the
  sidebar and any file preview, giving the space back to the terminal.
  Explorer's **···** opens a menu with Open folder, Refresh files, Open in
  Finder (the root), Show hidden files, Collapse folders, and Close Files.
  Right-click any row, or press Shift+F10 on the selected row, for **Show in
  Finder** (files) or **Open in Finder** (folders), Open preview or
  Expand/Collapse folder, **Copy path**, and **Copy relative path**. The host
  resolves the path before Finder sees it and refuses links or traversal that
  leave the selected folder; nothing is opened with another application.
  Escape dismisses either menu and returns focus to the row or button.
  Folders use Material-style icons: well-known names (`src`, `tests`, `docs`,
  `node_modules`, `.git`, `build`, `scripts`, `config`, `assets`, …) are
  colored like editor icon themes and switch to an open shape when expanded.
  Click a folder to expand it,
  or a file to open its read-only preview above the terminal. Arrow keys navigate
  the tree; Right expands or enters a folder, Left collapses or returns to its
  parent, and Enter opens the selection. The preview supports text selection,
  copying, line numbers, scrolling, and syntax highlighting for Python, C/C++,
  JavaScript/TypeScript, shell, HTML/CSS, JSON, Rust, Go, and other source files.
  Language labels/icons use filenames; extensionless scripts also use shebangs.
  Unknown files fall back to plain text; its **×** closes it. Escape returns to
  the shell (and closes the preview when focused there).
- Source paths in terminal output (such as `src/main.py:12:3`) are clickable
  and open the file preview. Relative paths resolve from the selected Explorer
  root; absolute paths must be inside it. Paths outside that root, parent
  traversal, and symbolic links remain blocked. Plain terminal output retains
  the colors supplied by the running program.
- The terminal scrollbar shows a faint thumb whenever the pane has scrollback,
  becomes fully visible while viewing history or when the pointer reaches its
  right edge, and its thumb can be dragged through scrollback. Fullscreen
  programs on the alternate screen have no history and show no thumb.
  Conversation colors are applied after each render rather than on the scroll
  event, so rows no longer flash the previous viewport's colors mid-scroll.
  Explorer and file-preview scrollbars appear on hover. Fullscreen CLI
  applications can own their own scrollback; the terminal bar represents only
  the history those applications leave in the terminal buffer.
- Running the native `claude` or `codex` executable in a shell pane automatically
  enables conversation colors. Recognized assistant prose uses the app accent
  (green in Tether Dark); human questions use the text color. Explicit ANSI
  error, diff, and syntax colors remain intact. This is a display-only heuristic
  based on the CLI's visible speaker markers, not access to model message roles.
  Unknown layouts and continuations more than 240 rows from a speaker marker
  may retain their original colors. Per-pane **··· → Conversation colors…**
  selects Automatic, Claude Code, Codex, or Original CLI colors. Choose a CLI
  explicitly for shell wrappers, Node launchers, or remote sessions that cannot
  be identified from the local foreground process. No CLI config is rewritten.
- Explorer's folder button chooses a root; **↻** refreshes and **···** opens
  the Explorer action menu, including Show hidden files. **F5** also refreshes while the tree has focus. The root is shared
  across terminal tabs and sets the starting directory for new shells. Refresh
  after files change; the explorer does not watch the filesystem. Binary and
  non-UTF-8 files show an explanation instead of a text preview. Symbolic links
  are displayed but not followed; choose their target as the root to browse it.
- The toolbar squid and footer describe the focused pane. In a split
  layout, each Tether Agent chat also has its own squid. Thinking, reasoning, working and waiting
  reflect engine signals. The brief celebration means a reply finished.
  Independent terminal programs do not send these signals.
- The thinking light appears while an agent is making a model request or
  receiving reasoning events. Click it to score; **Catch the light** is also
  keyboard accessible. It clears during tool execution, user approvals,
  completion, cancellation, and agent exit. Disable it in Settings or use its
  close button. macOS Reduce Motion stops its movement. Terminal keys continue
  going to the terminal.

  Existing `tether`, `tether chat`, `tether theme list`, and theme commands remain
available. The app shares the existing shell preferences but does not rewrite
`.zshrc`, `.zprofile`, or global shell configuration.

## Implementation boundary

| Component | Implementation |
| --- | --- |
| Agent loop, providers, tools, sessions, codebase knowledge, theme discovery | Existing Python |
| PTYs, bounded queues, child supervision, cancellation, activity/game state | C23 |
| Lazy local directory listings and bounded file reads | C23, off the UI thread |
| macOS window, menus, WebKit lifecycle, directory chooser | Small Objective-C Cocoa adapter |
| Voice capture and transcription | AVFoundation and Apple Speech with on-device recognition required |
| Terminal emulation and display | Existing xterm.js dependency and local HTML/CSS/JavaScript |

The native app does not use the legacy Tauri/Rust host. That source remains
available under `desktop/`; this change does not discard working Python or
rewrite the renderer. btop is an unmodified third-party C++ executable.
This is the native terminal foundation, not the durable DAG scheduler/journal
described in the longer-term runtime mission. No speedup claims are made.

The Python boundary is documented in [native-python-protocol.md](native-python-protocol.md).
Provider labels, activity phase, monotonic sequence and compact composer
resize readiness cross the OSC metadata channel. It excludes private reasoning. PTY lifecycle and limits are documented in
[native/README-runtime.md](../native/README-runtime.md). Rendering acknowledges
output after xterm consumes it; C limits outstanding output to 256 KiB per pane.
The UI allows 14 panes per window. One of the 16 shared runtime slots belongs
to the built-in agent. Other slots serve panes and short settings jobs. Scrollback
is bounded to 5,000 lines per pane. Native navigation is restricted to bundled
local content, and terminal output is never interpreted as host JavaScript.

File browsing uses an independent serial queue (at most eight pending host
requests), so it does not consume terminal process slots. Reads stay within the
selected root using descriptor-relative paths without following symlinks.
Listings stop at 500 visible entries or 5,000 examined entries per directory;
the display caps its cache at 128 folders, depth at 30, and visible rows at 2,000.
Previews stop at 256,000 bytes or 2,000 lines. The locked highlight.js dependency
runs in a cancellable worker; highlighting is limited to 64,000 characters and
2 seconds, with plain-text fallback. Generated markup is reconstructed using
only text nodes and span classes; file content cannot create executable DOM.
Tree selection reuses existing rows, and terminal fitting is coalesced to one
animation frame. Delayed
responses cannot replace a newer selection or reopen a closed preview.

## Build

This packaging target is **Apple Silicon macOS 26 or later**, matching the
pinned btop bottle. Other architecture/OS packages need an appropriate btop
build and a reviewed deployment target; do not reuse this bottle for them.
The resulting app embeds the Python executable and its unpacked runtime, and needs no Python, Node,
Homebrew, or network connection to open a shell or btop on the target Mac.
The app uses PyInstaller's directory layout so opening a terminal, Agent tab,
or settings does not extract Python libraries into a temporary directory each
time. The standalone CLI download remains a single executable.

Build dependencies: modern Apple Clang (tested with 21), CMake 3.25+, Python
with `.[bundle,dev]`, and the locked npm packages in `desktop/`. Ninja is used
when available; Unix Makefiles is the documented fallback.

```sh
cd desktop && npm ci && cd ..
python scripts/build_macos_app.py --fetch
open dist/macos/Tether.app
```

`--fetch` downloads missing assets. The font, licenses, and btop archive are
pinned and SHA-256 checked. Later offline builds omit `--fetch`.
`--reuse-engine` is intended only after running `python scripts/build_binary.py
--onedir` to rebuild `dist/native-engine/tether/` from current Python source.
The app packages the entire directory, including `_internal` and framework
symlinks. `python scripts/build_binary.py` still builds the standalone CLI at
`dist/tether`. Bundled licenses and btop's source URL/SBOM are in
`Contents/Resources/licenses`.

The default ad hoc source build uses `ai.tether.desktop.local`. The DMG
packager passes `--distribution` to keep the installed app's
`ai.tether.desktop` ID. An ad hoc signature is specific to a build, so
macOS can ask again after it changes. [Apple's guide to code
identity](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)
explains how the system recognizes an update.

For ongoing local testing alongside an installed copy, use the same
Apple Development signing identity each time. With one matching identity
in Keychain, run

```sh
APPLE_SIGNING_IDENTITY="Apple Development" python scripts/build_macos_app.py --development
open dist/session/Tether.app
```

This signs the native host once, with no network timestamp, and leaves
the helpers ad hoc signed. Its ID is `ai.tether.desktop.development`. With
no identity specified, `--development` uses `ai.tether.desktop.preview` and
an ad hoc signature. The variants have independent macOS preferences and
privacy decisions. They use the same Tether configuration and project memory.
Quit the specific copy you plan to rebuild before replacing its files.

For a distribution build, `APPLE_SIGNING_IDENTITY` signs the app and embedded
libraries with the distribution identity. The app build script alone does
not notarize, publish or release anything.

### Disk image installer

From the repository root, build a fresh app and local installer with:

```sh
bash desktop/scripts/package_macos.sh --adhoc
```

The equivalent command from `desktop/` is `npm run dmg -- --adhoc`. Native
terminal packaging is the default; `--legacy` explicitly selects the older
Tauri desktop app. `--fetch` allows missing pinned native assets to download.
The packager uses `.venv/bin/python`, falling back to `python3`; set
`TETHER_BUILD_PYTHON` to choose another build environment.

The version comes from the built app's Info.plist. For version 0.4.2 the outputs
are `dist/macos/Tether-0.4.2.dmg` and `Tether-0.4.2.dmg.sha256`. Open the DMG and
drag **Tether** onto **Applications**. It contains the bundled Python engine,
btop, terminal renderer, font, and licenses. Apple Silicon macOS 26+ is required.

Packaging verifies the image, mounts it read-only, checks the app's signature
and version, compares its executables with the build, and runs both bundled
helpers before replacing the output DMG. Earlier versions remain available.
Verify the downloaded image from its directory with
`shasum -a 256 -c Tether-0.4.2.dmg.sha256`.

`--adhoc` creates a local build without accessing signing credentials or sending
anything to Apple's notarization service. Omit it to use the existing Developer
ID signing/notarization flow when configured. An ad-hoc build is not notarized
for distribution to other Macs. Packaging does not upload a GitHub release or
replace the installed application.

Test an existing app's bundled engine and web assets without substituting
development code (the harness adds test instrumentation to a temporary copy):

```sh
.venv/bin/python scripts/test_native_explorer.py --build dist/macos --packaged \
  --startup --output build/release-check/startup
.venv/bin/python scripts/test_native_explorer.py --build dist/macos --packaged \
  --panes --output build/release-check/panes
```

Each output directory must be new. For a mounted installer, set `--build` to
the volume containing `Tether.app`. The harness checks the source bundle's
signature first, uses isolated shell settings, and makes no model requests.

For a distribution build, configure the `tether-notary` Keychain profile with
`xcrun notarytool store-credentials tether-notary` using its secure interactive
prompts (keep passwords out of shell arguments and environment variables), then
run `bash desktop/scripts/package_macos.sh` without `--adhoc`. The packager
discovers a Developer ID Application identity (or uses `APPLE_SIGNING_IDENTITY`)
and passes it to PyInstaller so the embedded Python libraries are signed before
being archived. The app and helpers use the hardened runtime and secure
timestamps. After Apple's acceptance, the packager staples both the app and
DMG and checks Gatekeeper. `TETHER_NOTARY_PROFILE` selects a different existing
Keychain profile. If Apple returns HTTP 403 about an agreement, the team's
Account Holder must review the pending agreement in their Apple Developer
account before notarization can continue.

```sh
python -m pytest -q
cmake -S native -B build/native/sanitize -DCMAKE_BUILD_TYPE=Debug \
  -DTETHER_SANITIZERS=ON -DTETHER_MACOS_APP=OFF
cmake --build build/native/sanitize
ctest --test-dir build/native/sanitize --output-on-failure
```

The app has an opt-in integration harness: set `TETHER_APP_SMOKE_REPORT` to an
absolute writable JSON report path when launching its executable. Use a private
`TETHER_CONFIG_DIR`, `ZDOTDIR`, and `XDG_CONFIG_HOME`. The test exercises real
shell I/O, Ctrl+C, split resizing, theme discovery/preview, bundled btop and
agent startup, and light activation/scoring/cleanup. It makes no model calls;
activity input is explicitly simulated and Python event mapping is tested
separately. The app writes the report plus a WebKit snapshot and exits.

For the Explorer alone, a development harness stages a temporary app with the
current Python environment and locked xterm assets. It opens a real macOS window
and zsh PTY using fixture files and isolated shell/config directories. It does
not need bundled btop, a frozen engine, or a provider account:

```sh
python scripts/test_native_explorer.py --build build/native/sanitize \
  --output /tmp/tether-explorer-wide
python scripts/test_native_explorer.py --build build/native/sanitize \
  --output /tmp/tether-explorer-small --small
```

Build with `TETHER_MACOS_APP=ON` for these tests. Output directories must be new.
Reports include native reads, inert HTML, hidden files, keyboard browsing,
binary/large files, a running shell beside the preview, and delayed-response
races, plus the row context menu: Finder paths resolved by the host (smoke runs
verify the resolved path without opening Finder), refusal of symlinks, parent
traversal, absolute and missing paths, Copy path through the pasteboard,
Shift+F10, and open/closed material folder icons. Each run saves `report.json.explorer.png` for visual review.

## Workbench checks

Run `node --test native/tests/workbench_unit.cjs` after installing the locked
desktop dependencies. `python scripts/test_native_explorer.py --build
build/native/release --engine dist/native-engine/tether --workbench --output <new-directory>`
opens an isolated test app, exercises real zsh PTYs, syntax highlighting,
keyboard/pointer-event resizing, nested pane removal, and app themes. Add
`--small` for a 680 × 440 viewport. Pointer geometry uses synthetic events with
capture stubbed; normal native pointer capture is used in the shipping app.
The JSON report records five samples of 80 arrow-key selections through a
350-file fixture. This is a tree navigation measurement, not an overall app
performance benchmark.

The agent layout is checked with `--agent-ui` in the same native test harness.
It follows the actual native Agent launch, provider selection and compact
REPL with an isolated executable that only answers `login status`. It checks
keyboard and pointer selection, settings, input height, multiline paste, slash completion,
local commands, light/dark palettes, and clean exit. `--engine dist/native-engine/tether`
exercises this route in the frozen engine as well. No model requests are made;
live provider responses are outside this display test.

For repeatable pane startup measurements, run:

```sh
python scripts/test_native_explorer.py --startup \
  --engine dist/native-engine/tether --output /tmp/tether-startup
```

The report contains five sequential samples each for shell and Agent panes,
from the open request to a visible prompt or provider picker in xterm, plus
native pane creation time, median and maximum latency. It also verifies shell
input and clean pane exit. The shell uses isolated startup files; user shell
plugins and provider authentication may add latency outside this measurement.
`--engine` also accepts a single executable for comparisons with older builds.

`--resize` runs divider regression checks through Cocoa mouse events delivered
into WebKit, including native hit testing and pointer capture. It covers the
expanded grab area, horizontal/vertical nested panes, Explorer and docked file
previews, and continued dragging after capture is released. These checks use
Cocoa-injected events and real WebKit pointer capture. A transparent
background window receives the test events. It cannot take keyboard focus
or accept physical clicks. The test harness leaves the system pointer alone.
They also verify that Files starts closed and that its button closes both the
browser and preview. The host accepts test mouse input only with the explicit
`TETHER_APP_SMOKE_REPORT` test environment enabled.

`--script NAME` runs any file from `native/tests` as the smoke, for one-off
diagnostics without adding a flag.

`--windows` writes a token to the pasteboard through the host and reads it
back, highlights a printed line and checks that copy-on-select put exactly that
text on the pasteboard, dispatches a paste event at the document and waits for
the pasted command to run in the shell, then opens a second window and confirms
the first window's shell still answers. Saved tmux sessions are covered by
`tests/test_native_app.py`, which starts, detaches, lists, reattaches, and ends
a session on a private socket without touching the user's tmux server.

`--pane-controls` exercises native Cocoa right-clicks and title-bar drags,
movement of existing Terminal/Agent/Monitor processes to all four edges,
Explorer menu actions, and a native right-click on a file row. It opens a
Monitor pane, so the build directory's app needs `Contents/Resources/bin/btop`
(copy it from a packaged build or use `--packaged`). An isolated Codex authentication fixture enters the real
compact REPL without making a model request. It checks that repeated divider
resizes cause one grid change per release, retain the draft without ghost
copies, preserve command input, and keep the grid inside its visible box. Run
with `--small` as well to check the minimum window size. Python handshake bounds,
duplicate preparation, cancellation, and opt-in behavior are covered by
`tests/test_native_resize.py`.

`--conversation --script tabs_smoke.js` covers tabs: the new-tab button's
position and behavior, the New Tab and Next/Previous Tab commands, labels
following the foreground-process fixture, a simulated OSC session title,
numbering, manual-name precedence, and the label clearing when the fixture exits.

`--script follow_smoke.js` covers the Explorer following a real shell: `cd` in
and out, an idle shell and a subshell job leaving the tree alone, per-tab
folders, a new tab starting in the followed folder, and the menu switch.

`--script rename_smoke.js` covers session and pane naming: the inline field
opened by double-click and by both context menus, Enter/Escape, trimming and
control-character removal, default restoration on an empty name, the footer and
close-button labels, name persistence for saved tmux shells, and that no rename
keystroke reaches the shell.

`--conversation` checks native foreground-process detection with an isolated
PTY fixture, resting/hover/history scrollbar visibility and thumb dragging, theme switching, the per-pane color
override, alternate-screen rendering, and returning to the shell. It also
replays conversation paint captured from Claude Code 2.1.307 and Codex 0.160.0
resuming generated local transcripts. The captures and tests make no model
requests. Run with `--small` to check the minimum window size, and run
`node --test native/tests/conversation_unit.cjs` for message classification and
ANSI-color preservation. The color adapter targets the locked xterm DOM
renderer; repeat these checks when updating xterm or supported CLI layouts.

### Built-in agent, voice and squid verification

After building the native app, run the following with a fresh output directory.
Repeat with `--small` for the minimum viewport.

```sh
.venv/bin/python scripts/test_native_explorer.py --packaged --build dist/macos \
  --assistant --output build/assistant-check
.venv/bin/python scripts/test_native_explorer.py --packaged --build dist/macos \
  --agent-ui --script voice_smoke.js --output build/voice-check
```

The assistant test uses an isolated Unix socket fixture and the packaged
engine to exercise mode changes, cancellation, approved project writes, decline,
questions, session ownership, restart and pause. The smoke host blocks
microphone access. The voice test injects speech results and
activity events into WebKit and checks real zsh and compact chat input.
It verifies that partial results never reach the PTY, a final result arrives
once without control characters, and switching destinations cancels speech.

Run the assistant check with `--script shell_assistant_smoke.js` to cover
zsh handoff, pinned Files, Browse, directory changes during approvals, project
memory, a worker restart and the fallback for a running program. The same
harness accepts `saved_assistant_smoke.js` for an isolated tmux server,
`window_assistant_smoke.js` for two-window ownership and
`controls_assistant_smoke.js` for native resizing, formatted replies,
Tether Light, scoped permission changes and real file effects. Add `--small` to
exercise a 680 × 440 window. Give each run a separate output directory.

Run `scripts/test_native_dictation.sh` separately on a Mac with Samantha
and on-device English speech recognition installed. It uses synthetic 24 kHz
audio and the app's recognition and teardown code under ASan/UBSan. It
checks automatic finish, one retry on missing input, manual stop, cancellation
and window focus. The test never opens the microphone. For a live check,
allow both permissions, dictate a sentence and pause. Verify that the line
is editable in the original prompt and remains unsent. Start again and press
Esc to confirm the prompt is unchanged.
