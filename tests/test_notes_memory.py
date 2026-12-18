"""Notes memory: automatic, per-project, provider-agnostic, and bounded."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(__file__))))

from tether.core.codebase_model.learn import learn_from_turn, turn_is_substantive
from tether.core.codebase_model.service import CodebaseModel
from tether.core.config import TetherConfig
from tether.core.models import Message
from tether.core.permissions import PermissionContext
from tether.engine.query_engine import QueryEngine
from tether.session import memory
from tether.tools.base import ToolRegistry

REPO = Path(__file__).resolve().parent.parent

# A turn as a text-only backend produces it: no engine-visible tool calls.
TEXT_TURN = [
    Message(role="user", content=(
        "From now on always run the suite with uv run pytest, never bare pytest. "
        "Also in this repo we decided notes memory is keyed on the git toplevel.")),
    Message(role="assistant", content=(
        "Understood. I will use uv run pytest. core/codebase_model/beliefs.py holds "
        "BeliefManager, which owns demotion and eviction of descriptive beliefs. " * 2)),
]

EXTRACTION = json.dumps([
    {"kind": "note", "scope": "user", "text": "Always run tests with uv run pytest, never bare pytest."},
    {"kind": "note", "scope": "project", "text": "Notes memory is keyed on the git toplevel."},
    {"kind": "note", "scope": "project", "text": "The deploy password = hunter2hunter2"},
    {"kind": "belief", "claim": "BeliefManager owns demotion and eviction of descriptive beliefs",
     "citations": ["core/codebase_model/beliefs.py @ BeliefManager"], "confidence": 0.8},
    {"kind": "invariant", "claim": "tools/ must not import ui/", "citations": ["tools/base.py"]},
    {"kind": "decision", "claim": "Rejected a whole-file LLM rewrite for automatic notes",
     "citations": ["core/codebase_model/learn.py @ learn_from_turn"]},
])


class FakeBackend:
    def __init__(self, reply: str = EXTRACTION):
        self.reply, self.calls = reply, []

    def chat_completion(self, messages, tools=None, max_tokens=0, **_):
        self.calls.append(messages)
        return Message(role="assistant", content=self.reply), {}


class Isolated(unittest.TestCase):
    """Point every memory path at a temp dir; never touch ~/.tether."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        patches = [
            patch.object(memory, "CONFIG_DIR", self.tmp),
            patch.object(memory, "MEMORY_DIR", self.tmp / "memory"),
            patch("tether.engine.query_engine.CONFIG_DIR", self.tmp),
            patch("tether.engine.query_engine.MEMORY_FILE", self.tmp / "memory.md"),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def engine(self, **kwargs) -> QueryEngine:
        config = TetherConfig(codebase_model_enabled=False)
        return QueryEngine(config=config, tool_registry=ToolRegistry.build_default(),
                           permissions=PermissionContext.from_config(config), **kwargs)


class GateIsProviderAgnostic(unittest.TestCase):
    def test_text_only_turn_is_substantive(self):
        self.assertTrue(turn_is_substantive(TEXT_TURN))

    def test_trivial_turns_are_not(self):
        self.assertFalse(turn_is_substantive([Message(role="user", content="hi")]))
        self.assertFalse(turn_is_substantive([
            Message(role="user", content="thanks"), Message(role="assistant", content="Welcome.")]))


class AutomaticNotes(Isolated):
    def test_one_call_fills_both_stores_without_tool_calls(self):
        model = CodebaseModel(REPO, db_path=self.tmp / "m.db")
        backend = FakeBackend()
        sink = memory.NotesSink(REPO)
        report = learn_from_turn(model, backend, TEXT_TURN, notes=sink)

        self.assertEqual(len(backend.calls), 1)
        self.assertEqual(len(report["recorded"]), 3, report)
        self.assertEqual(len(report["notes"]), 2, report)
        self.assertIn("uv run pytest", (self.tmp / "memory.md").read_text())
        project = memory.project_memory_path(REPO).read_text()
        self.assertIn("git toplevel", project)
        self.assertNotIn("hunter2", project)  # credential-shaped notes never land
        # invariants and decisions keep the citations that justified them
        self.assertTrue(model.store.all_invariants()[0].justified_by[0].startswith("tools/base.py"))
        self.assertTrue(model.store.all_decisions()[0].justified_by[0].startswith(
            "core/codebase_model/learn.py @ learn_from_turn"))

    def test_notes_work_with_no_codebase_model(self):
        report = learn_from_turn(None, FakeBackend(), TEXT_TURN, notes=memory.NotesSink(REPO))
        self.assertEqual(report["recorded"], [])
        self.assertEqual(len(report["notes"]), 2)

    def test_next_session_sees_notes_and_other_projects_do_not(self):
        learn_from_turn(None, FakeBackend(), TEXT_TURN, notes=memory.NotesSink(REPO))
        system = self.engine().messages[0].content or ""  # a brand-new session, cwd = this repo
        self.assertIn("uv run pytest", system)
        self.assertIn("git toplevel", system)

        other = Path(tempfile.mkdtemp())
        with patch("os.getcwd", return_value=str(other)):
            elsewhere = self.engine().messages[0].content or ""
        self.assertIn("uv run pytest", elsewhere)      # user scope follows the user
        self.assertNotIn("git toplevel", elsewhere)    # project scope stays put

    def test_disabled_context_neither_reads_nor_writes(self):
        learn_from_turn(None, FakeBackend(), TEXT_TURN, notes=memory.NotesSink(REPO))
        engine = self.engine(persistent_context_enabled=False)
        self.assertNotIn("git toplevel", engine.messages[0].content or "")

        engine.backend = FakeBackend(json.dumps([{"kind": "note", "scope": "user", "text": "Should not be saved at all."}]))
        engine.messages.extend(TEXT_TURN)
        report = memory.auto_learn(engine, TetherConfig(), None, messages=TEXT_TURN, cwd=REPO)
        self.assertEqual(report["reason"], "learning disabled")
        self.assertEqual(engine.backend.calls, [])

    def test_auto_update_flag_and_general_sessions(self):
        engine = SimpleNamespace(backend=FakeBackend(), persistent_context_enabled=True,
                                 general_session=True)
        off = memory.auto_learn(engine, TetherConfig(memory_auto_update=False), None,
                                messages=TEXT_TURN, cwd=REPO)
        self.assertEqual(off["reason"], "learning disabled")
        report = memory.auto_learn(engine, TetherConfig(), None, messages=TEXT_TURN, cwd=REPO)
        self.assertEqual(len(report["notes"]), 1)  # user note only: no project in a general session
        self.assertFalse((self.tmp / "memory").exists())


class AppendIsSafe(Isolated):
    def test_dedupes_keeps_hand_edits_and_caps_oldest_first(self):
        path = self.tmp / "memory" / "p.md"
        path.parent.mkdir(parents=True)
        path.write_text("# My notes\nhand written line\n- Use tabs in Makefiles only.\n")
        added = memory.append_notes(path, ["use tabs in makefiles only", "Prefer rg over grep here."],
                                    max_chars=10_000)
        self.assertEqual(added, ["Prefer rg over grep here."])

        for i in range(40):
            memory.append_notes(path, [f"Distinct durable fact number {i} about this project."],
                                max_chars=600)
        text = path.read_text()
        self.assertLessEqual(len(text), 601)
        self.assertIn("# My notes", text)
        self.assertIn("hand written line", text)
        self.assertIn("number 39", text)
        self.assertNotIn("number 0 ", text)
        self.assertEqual([p.name for p in path.parent.iterdir() if p.suffix == ".tmp"], [])

    def test_old_databases_gain_the_citations_column(self):
        import sqlite3
        db = self.tmp / "old.db"
        conn = sqlite3.connect(db)
        conn.executescript(
            "CREATE TABLE invariants (id TEXT PRIMARY KEY, claim TEXT, check_sexpr TEXT, "
            "enforcement TEXT, confidence TEXT, on_conflict TEXT, counterexample TEXT, "
            "source TEXT, created REAL);"
            "INSERT INTO invariants(id, claim, enforcement, confidence, on_conflict) "
            "VALUES('old', 'an old rule', 'soft', '0.5', 'raise');"
            "CREATE TABLE decisions (id TEXT PRIMARY KEY, status TEXT, detector TEXT, "
            "accepted_pattern TEXT, reason TEXT, created REAL, archived INTEGER);")
        conn.commit(); conn.close()
        model = CodebaseModel(REPO, db_path=db)
        self.assertEqual(model.store.get_invariant("old").justified_by, [])
        inv = model.record_invariant("a new rule", justified_by=["tools/base.py"])
        self.assertEqual(model.store.get_invariant(inv.id).justified_by, ["tools/base.py"])


if __name__ == "__main__":
    unittest.main()
