import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from prompt_toolkit.application.current import set_app
from prompt_toolkit.data_structures import Size
from prompt_toolkit.formatted_text import to_plain_text
from prompt_toolkit.input.defaults import create_pipe_input

from tether import cli
from tether.core.config import TetherConfig
from tether.ui import agent_picker
from tether.ui.agent_picker import AgentPicker, BouncingLight, agent_choices
from .test_terminal_workspace import PaintedOutput


def test_choices_show_provider_names_and_readiness_without_credentials(monkeypatch):
    monkeypatch.setattr(agent_picker.shutil, "which", lambda _: "/bin/codex")
    config = TetherConfig(provider="custom", api_model="my-model", api_key="private-secret",
                          api_keys={"anthropic": "another-secret"})
    choices = agent_choices(config)
    assert [c.name for c in choices] == ["Claude", "Codex", "GPT", "DeepSeek", "Kimi", "GLM", "Local", "Custom"]
    assert choices[0].status == "API key ready"
    assert choices[-1].model == "my-model" and not choices[-1].setup
    assert "private-secret" not in repr(choices) and "another-secret" not in repr(choices)


def test_light_moves_and_bounces_within_its_window():
    now = [0.0]
    light = BouncingLight(lambda: now[0])
    positions = []
    for second in (0, .3, 1, 3, 10, 60):
        now[0] = second
        x, y = light.position(54, 7)
        assert 0 <= x < 54 and 0 <= y < 7
        positions.append((x, y))
        frame = light.create_content(54, 7)
        assert sum(to_plain_text(frame.get_line(row)).count("●") for row in range(7)) == 1
    assert len(set(positions)) > 3


@pytest.mark.parametrize("rows,columns", [(44, 140), (24, 80), (20, 60)])
def test_picker_is_centered_and_paints_the_entire_terminal(rows, columns):
    async def render():
        with create_pipe_input() as pipe:
            output = PaintedOutput()
            output.size = Size(rows=rows, columns=columns)
            picker = AgentPicker(TetherConfig(provider="local"), input=pipe, output=output, clock=lambda: 0)
            with set_app(picker.app):
                picker.app.renderer.render(picker.app, picker.app.layout)
                screen = picker.app.renderer.last_rendered_screen
                lines = ["".join(screen.data_buffer[y][x].char for x in range(columns)) for y in range(rows)]
                title_row = next(i for i, line in enumerate(lines) if "Select your agent" in line)
                title_column = lines[title_row].index("Select your agent")
                assert abs(title_column + len("Select your agent") / 2 - columns / 2) <= 1
                assert "Enter start" in "\n".join(lines)
                top = next(i for i, line in enumerate(lines) if "TETHER" in line)
                bottom = next(i for i, line in enumerate(lines) if "Enter start" in line)
                assert abs(top - (rows - bottom - 1)) <= 1
                for position in ((0, 0), (columns - 1, rows - 1)):
                    assert output.cells[position][1].bgcolor == "101116"
                await picker.app.cancel_and_wait_for_background_tasks()
    asyncio.run(render())


def test_keyboard_selection_and_missing_key_stay_in_terminal(monkeypatch):
    monkeypatch.setattr(TetherConfig, "has_api_key", lambda self, provider=None: provider != "anthropic")
    monkeypatch.setattr(agent_picker.shutil, "which", lambda _: "/bin/codex")

    async def run():
        with create_pipe_input() as pipe:
            picker = AgentPicker(TetherConfig(provider="anthropic"), input=pipe, output=PaintedOutput())
            running = asyncio.create_task(picker.app.run_async())
            try:
                await asyncio.sleep(.05)
                pipe.send_text("\r")
                await asyncio.sleep(.1)
                assert not running.done()
                assert "ANTHROPIC_API_KEY" in picker.message
                pipe.send_text("\x1b[B\r")
                assert await asyncio.wait_for(running, 2) == "codex"
            finally:
                if not running.done():
                    picker.app.exit(result=None)
                    await running
    asyncio.run(run())


@pytest.mark.parametrize("keys", ["\x1b", "\x03", "\x04"])
def test_cancel_never_starts_a_chat(keys):
    async def run():
        with create_pipe_input() as pipe:
            picker = AgentPicker(TetherConfig(provider="local"), input=pipe, output=PaintedOutput())
            pipe.send_text(keys)
            assert await asyncio.wait_for(picker.app.run_async(), 2) is None
    asyncio.run(run())


def test_settings_keyboard_navigation_and_escape_return_to_welcome():
    async def run():
        with create_pipe_input() as pipe:
            picker = AgentPicker(TetherConfig(provider="local"), input=pipe, output=PaintedOutput())
            running = asyncio.create_task(picker.app.run_async())
            try:
                await asyncio.sleep(.05)
                pipe.send_text("\x1bOQ")  # F2
                await asyncio.sleep(.1)
                assert picker.dialog is not None and not running.done()
                selected = picker.selected
                pipe.send_text("\t")
                await asyncio.sleep(.05)
                assert picker.app.layout.has_focus(picker.dialog.theme)
                assert picker.selected == selected
                pipe.send_text("\x1b")
                await asyncio.sleep(.2)
                assert picker.dialog is None and not running.done()
                assert picker.app.layout.has_focus(picker.menu)
                pipe.send_text("\r")
                assert await asyncio.wait_for(running, 2) == "local"
            finally:
                if not running.done():
                    picker.app.exit(result=None)
                    await running
    asyncio.run(run())


def test_selection_applies_to_current_session_and_preserves_existing_model(monkeypatch):
    config = TetherConfig(provider="custom", api_model="custom-model", api_base_url="http://example.test",
                          api_key="custom-key")
    saved = deepcopy(config.__dict__)
    monkeypatch.setattr(AgentPicker, "run", lambda self: "custom")
    assert agent_picker.select_agent(config)
    assert config.__dict__ == saved
    monkeypatch.setattr(AgentPicker, "run", lambda self: "anthropic")
    monkeypatch.setattr(TetherConfig, "save", lambda self: pytest.fail("Menu must not change desktop's saved provider"))
    assert agent_picker.select_agent(config)
    assert config.provider == "anthropic" and config.api_model.startswith("claude-")
    assert config.api_keys["custom"] == "custom-key"


@pytest.mark.parametrize("plain,model,resume,tty,term", [
    (True, None, "", True, "xterm-256color"),
    (False, "model.gguf", "", True, "xterm-256color"),
    (False, None, "session", True, "xterm-256color"),
    (False, None, "", False, "xterm-256color"),
    (False, None, "", True, "dumb"),
])
def test_direct_launches_do_not_prompt(monkeypatch, plain, model, resume, tty, term):
    monkeypatch.setattr(cli.sys, "stdin", SimpleNamespace(isatty=lambda: tty))
    monkeypatch.setattr(cli.sys, "stdout", SimpleNamespace(isatty=lambda: tty))
    monkeypatch.setenv("TERM", term)
    monkeypatch.setattr(agent_picker, "select_agent", lambda config: pytest.fail("Unexpected picker"))
    args = SimpleNamespace(plain=plain, model=model, resume=resume)
    assert cli._select_terminal_agent(args, TetherConfig())


@pytest.mark.parametrize("argv", [["chat"], ["start"], ["run"]])
def test_cli_shows_menu_before_auth_or_server_start(monkeypatch, argv):
    monkeypatch.setattr(cli.sys, "stdin", SimpleNamespace(isatty=lambda: True))
    monkeypatch.setattr(cli.sys, "stdout", SimpleNamespace(isatty=lambda: True))
    monkeypatch.setenv("TERM", "xterm-256color")
    monkeypatch.setattr(cli, "setup_logging", lambda: None)
    monkeypatch.setattr(TetherConfig, "load", lambda: TetherConfig(provider="local"))
    pick = Mock(return_value=False)
    monkeypatch.setattr(agent_picker, "select_agent", pick)
    monkeypatch.setattr(cli, "server_is_running", lambda config: pytest.fail("Server started before selection"))
    assert cli.main(argv) == 0
    pick.assert_called_once()


@pytest.mark.parametrize("argv,compact", [
    (["chat"], True),              # a terminal chat looks like the native Agent pane
    (["chat", "--compact"], True),
    (["chat", "--workspace"], False),
])
def test_selected_provider_reaches_terminal_chat(monkeypatch, argv, compact):
    from tether.ui import repl

    monkeypatch.setattr(cli.sys, "stdin", SimpleNamespace(isatty=lambda: True))
    monkeypatch.setattr(cli.sys, "stdout", SimpleNamespace(isatty=lambda: True))
    monkeypatch.setenv("TERM", "xterm-256color")
    monkeypatch.setattr(cli, "setup_logging", lambda: None)
    config = TetherConfig(provider="anthropic", api_model="saved-model", api_keys={"openai": "test-key"})
    monkeypatch.setattr(TetherConfig, "load", lambda: config)
    monkeypatch.setattr(AgentPicker, "run", lambda self: "openai")
    chat = Mock()
    chat.return_value.run.return_value = 0
    monkeypatch.setattr(repl, "TetherREPL", chat)
    assert cli.main(argv) == 0
    assert config.provider == "openai" and config.api_model != "saved-model"
    if compact:
        chat.assert_called_once_with(config, plain=True, compact=True)
    else:
        chat.assert_called_once_with(config, plain=False)
    chat.return_value.run.assert_called_once_with(resume="")


@pytest.mark.parametrize("argv,expected", [
    (["chat"], {"plain": False}),                       # pipes keep the classic prompt
    (["run"], {"plain": False}),
    (["chat", "--plain"], {"plain": True}),
    (["chat", "--compact"], {"plain": True, "compact": True}),  # explicit opt-in still wins
])
def test_chat_without_a_terminal_keeps_the_classic_prompt(monkeypatch, argv, expected):
    from tether.ui import repl

    monkeypatch.setattr(cli.sys, "stdin", SimpleNamespace(isatty=lambda: False))
    monkeypatch.setattr(cli.sys, "stdout", SimpleNamespace(isatty=lambda: False))
    monkeypatch.setattr(cli, "setup_logging", lambda: None)
    config = TetherConfig(provider="anthropic", api_model="saved-model", api_keys={"anthropic": "test-key"})
    monkeypatch.setattr(TetherConfig, "load", lambda: config)
    monkeypatch.setattr(AgentPicker, "run", lambda self: pytest.fail("picker shown without a terminal"))
    chat = Mock()
    chat.return_value.run.return_value = 0
    monkeypatch.setattr(repl, "TetherREPL", chat)
    assert cli.main(argv) == 0
    chat.assert_called_once_with(config, **expected)


@pytest.mark.parametrize('rows,columns', [(8, 30), (12, 40), (16, 40), (19, 60)])
@pytest.mark.parametrize('message', ['', 'API key needed'])
def test_picker_remains_selectable_in_short_split_panes(rows, columns, message):
    async def render():
        with create_pipe_input() as pipe:
            output = PaintedOutput()
            output.size = Size(rows=rows, columns=columns)
            picker = AgentPicker(TetherConfig(provider='anthropic'), input=pipe, output=output, clock=lambda: 0)
            picker.move(1)
            picker.message = message
            with set_app(picker.app):
                picker.app.renderer.render(picker.app, picker.app.layout)
                screen = picker.app.renderer.last_rendered_screen
                text = '\n'.join(''.join(screen.data_buffer[y][x].char for x in range(columns)) for y in range(rows))
                assert 'TETHER' in text and '●' in text
                assert 'Codex' in text and 'Window too small' not in text
                assert not message or message in text
                await picker.app.cancel_and_wait_for_background_tasks()
    asyncio.run(render())


def test_native_picker_emits_only_bounded_display_labels_and_deduplicates():
    import json
    from prompt_toolkit.filters import Condition
    from prompt_toolkit.key_binding import KeyBindings
    from tether.ui.native_picker import NativePicker

    config = TetherConfig(provider="custom", api_model="model\x07\x1b]52;bad" + "x" * 2000,
                          api_key="secret-one", api_keys={"anthropic": "secret-two"})
    picker = SimpleNamespace(choices=agent_choices(config), selected=7, dialog=None, message="", choose=Mock())
    data = []
    bindings = KeyBindings()
    adapter = NativePicker(picker, bindings, Condition(lambda: True), enabled=True, write=data.append)
    adapter.render(None)
    adapter.render(None)
    assert len(data) == 1 and len(data[0]) < 16384
    assert b"secret-" not in data[0]
    assert data[0].count(b"\x1b") == data[0].count(b"\x07") == 1
    payload = json.loads(data[0].decode().removeprefix("\x1b]777;tether;1;picker;").removesuffix("\x07"))
    assert payload["selected"] == 7 and len(payload["rows"]) == 8
    assert payload["rows"][0][0] == "Claude"
    assert len(payload["rows"][-1][1]) == 90
    assert all(c not in payload["rows"][-1][1] for c in "\x1b\x07")
    picker.dialog = object()
    adapter.render(None)
    assert data[-1].endswith(b";settings\x07")
    picker.dialog = None
    picker.message = "m" * 3000
    adapter.render(None)
    assert data[-1].count(b"m" * 200) == 1
    adapter.select(6)
    picker.choose.assert_called_once_with()
    assert picker.selected == 6 and not picker.message
    adapter.finish("local")
    assert data[-2].endswith(b";chosen;6\x07") and data[-1].endswith(b";closed\x07")
    adapter.render(None)
    assert len(data) == 5


def test_native_picker_disabled_and_closed_output_leave_terminal_available():
    from prompt_toolkit.filters import Condition
    from prompt_toolkit.key_binding import KeyBindings
    from tether.ui.native_picker import NativePicker

    for enabled in (False, True):
        picker = SimpleNamespace(choices=agent_choices(TetherConfig()), selected=0, dialog=None, message="")
        bindings = KeyBindings()
        broken_pipe = Mock(side_effect=BrokenPipeError)
        adapter = NativePicker(picker, bindings, Condition(lambda: True), enabled=enabled, write=broken_pipe)
        adapter.render(None)
        adapter.finish(None)
        assert broken_pipe.call_count == int(enabled)
        assert not adapter.enabled
        assert len(bindings.bindings) == (len(picker.choices) if enabled else 0)
