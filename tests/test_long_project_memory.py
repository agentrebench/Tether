"""Memory on long projects: work log, consolidation, refactor tracking, rule review."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.dirname(__file__))))

from tether.core.codebase_model.learn import learn_from_turn, render_turn
from tether.core.codebase_model.service import CodebaseModel
from tether.core.config import TetherConfig
from tether.core.models import Message
from tether.core.permissions import PermissionContext
from tether.engine.query_engine import QueryEngine
from tether.session import memory
from tether.tools.base import ToolRegistry


class FakeBackend:
    def __init__(self, reply: str):
        self.reply, self.calls = reply, []

    def chat_completion(self, messages, tools=None, max_tokens=0, **_):
        self.calls.append(messages)
        return Message(role="assistant", content=self.reply), {}


class Isolated(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.repo = Path(tempfile.mkdtemp()).resolve()
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        for p in (
            patch.object(memory, "CONFIG_DIR", self.tmp),
            patch.object(memory, "MEMORY_DIR", self.tmp / "memory"),
            patch("tether.engine.query_engine.CONFIG_DIR", self.tmp),
            patch("tether.engine.query_engine.MEMORY_FILE", self.tmp / "memory.md"),
            patch("os.getcwd", return_value=str(self.repo)),
        ):
            p.start()
            self.addCleanup(p.stop)

    def engine(self) -> QueryEngine:
        config = TetherConfig(codebase_model_enabled=False)
        return QueryEngine(config=config, tool_registry=ToolRegistry.build_default(),
                           permissions=PermissionContext.from_config(config))


TURN = [
    Message(role="user", content="The refund total is wrong for partial refunds, please fix billing/refunds.py."),
    Message(role="assistant", content=(
        "Found it: refund() rounded each line before summing, so partial refunds drifted by a cent. "
        "I now sum first and round once. " * 3)),
]


class WorkLogTests(Isolated):
    def test_extraction_records_an_episode_and_a_later_session_retrieves_it(self):
        reply = json.dumps([
            {"kind": "episode", "type": "bugfix",
             "summary": "Fixed partial refund totals drifting by a cent",
             "detail": "Symptom: totals off by 0.01. Cause: per-line rounding before summing. Fix: sum then round once.",
             "files": ["billing/refunds.py", "../outside.py"]},
            {"kind": "note", "scope": "project", "text": "Money is always rounded once, at the end.", "pin": True},
        ])
        report = learn_from_turn(None, FakeBackend(reply), TURN, notes=memory.NotesSink(self.repo))
        self.assertEqual(len(report["episodes"]), 1, report)
        entry = memory.WorkLog(self.repo).entries()[0]
        self.assertEqual((entry["type"], entry["files"]), ("bugfix", ["billing/refunds.py"]))
        self.assertIn("[decision] Money is always rounded once",
                      memory.project_memory_path(self.repo).read_text())

        # A brand-new session months later: headline in the system prompt …
        engine = self.engine()
        self.assertIn("Fixed partial refund totals", engine.messages[0].content)
        self.assertNotIn("per-line rounding", engine.messages[0].content)
        # … the full entry only when a request touches that file, and only once.
        first = engine._relevant_history("why does billing/refunds.py round like this?")
        self.assertIn("per-line rounding", first)
        self.assertEqual(engine._relevant_history("change billing/refunds.py again"), "")
        self.assertEqual(self.engine()._relevant_history("update the README wording"), "")

    def test_attached_history_is_not_learned_again(self):
        block = memory.HISTORY_MARKER + ": …]\n- (2026-01-01) [bugfix] old thing"
        rendered = render_turn([Message(role="user", content="fix it" + block)])
        self.assertNotIn("old thing", rendered)

    def test_log_is_bounded_deduped_and_survives_a_torn_line(self):
        log = memory.WorkLog(self.repo)
        log.append([{"type": "feature", "summary": "Added the export command"}])
        self.assertEqual(log.append([{"type": "feature", "summary": "added the export command"}]), [])
        with open(log.path, "a") as handle:
            handle.write('{"summary": "torn')
        self.assertEqual(len(log.entries()), 1)
        with patch.object(memory, "WORKLOG_MAX_ENTRIES", 5):
            for i in range(9):
                log.append([{"summary": f"Entry number {i} of the long project"}])
        summaries = [e["summary"] for e in log.entries()]
        self.assertEqual(len(summaries), 5)
        self.assertIn("Entry number 8 of the long project", summaries)
        self.assertEqual(log.append([{"summary": "has password = hunter2hunter2 inside"}]), [])


class ConsolidationTests(Isolated):
    def _full_file(self) -> Path:
        path = memory.project_memory_path(self.repo)
        memory.append_notes(path, ["Never vendor dependencies into the repo."],
                            max_chars=10_000, pinned={"Never vendor dependencies into the repo."})
        for i in range(30):
            memory.append_notes(path, [f"Fact {i}: the build step number {i} needs the cache warmed first."],
                                max_chars=10_000)
        return path

    def test_model_condenses_keeps_decisions_and_a_backup(self):
        path = self._full_file()
        before = path.read_text()
        backend = FakeBackend("- (2026-12-07) Build steps need the cache warmed first.")  # forgot the decision
        self.assertTrue(memory.consolidate_notes(path, backend, max_chars=len(before) + 100))
        after = path.read_text()
        self.assertLess(len(after), len(before))
        self.assertIn("[decision] Never vendor dependencies", after)   # restored verbatim
        self.assertEqual(path.with_suffix(".md.bak").read_text(), before)
        self.assertEqual(len(backend.calls), 1)

    def test_bad_output_and_small_files_change_nothing(self):
        path = self._full_file()
        before = path.read_text()
        for reply in ("", before + "\n- (2026-12-07) and it grew instead"):
            self.assertFalse(memory.consolidate_notes(path, FakeBackend(reply), max_chars=len(before) + 100))
        idle = FakeBackend("- x")
        self.assertFalse(memory.consolidate_notes(path, idle, max_chars=100_000))  # far from the cap
        self.assertEqual(idle.calls, [])
        self.assertEqual(path.read_text(), before)

    def test_fallback_eviction_never_drops_a_decision(self):
        path = self._full_file()
        for i in range(40):
            memory.append_notes(path, [f"Later fact {i} about something else entirely here."], max_chars=700)
        self.assertIn("[decision] Never vendor dependencies", path.read_text())


HELPER = "def compute_total(lines):\n    return round(sum(lines), 2)\n"


class RefactorTests(Isolated):
    def _model(self) -> CodebaseModel:
        (self.repo / "billing.py").write_text(HELPER + "\n\ndef other():\n    return 1\n")
        model = CodebaseModel(self.repo, db_path=self.tmp / "m.db")
        model.build()
        self.moves: list = []
        model.on_refactor = self.moves.extend
        model.record_belief("compute_total owns rounding of money totals",
                            justified_by=["billing.py @ compute_total"])
        model.record_invariant("Totals are rounded exactly once", justified_by=["billing.py @ compute_total"])
        model.record_decision(reason="Rejected per-line rounding", justified_by=["billing.py @ other"])
        return model

    def test_sync_follows_a_moved_symbol(self):
        model = self._model()
        (self.repo / "billing.py").write_text("def other():\n    return 1\n")
        (self.repo / "money.py").write_text(HELPER)
        result = model.sync()
        self.assertEqual(result["moved"], 1)
        self.assertEqual(self.moves, [{"symbol": "compute_total", "from": "billing.py", "to": "money.py"}])
        belief = model.beliefs.all()[0]
        self.assertTrue(belief.justified_by[0].startswith("money.py @ compute_total"))
        self.assertTrue(model.beliefs.reverify(belief.id, self.repo))   # survives instead of dying
        inv = model.store.all_invariants()[0]
        self.assertTrue(inv.justified_by[0].startswith("money.py @ compute_total"))
        self.assertFalse(inv.stale)

    def test_move_across_two_separate_edits_in_either_order(self):
        for add_first in (True, False):
            with self.subTest(add_first=add_first):
                self.setUp()
                model = self._model()
                steps = [("money.py", HELPER), ("billing.py", "def other():\n    return 1\n")]
                for name, text in steps if add_first else reversed(steps):
                    (self.repo / name).write_text(text)
                    model.on_edit(name)
                self.assertEqual([m["to"] for m in self.moves], ["money.py"])
                self.assertTrue(model.beliefs.all()[0].justified_by[0].startswith("money.py"))

    def test_deleted_evidence_flags_rules_for_review_and_restoring_clears_it(self):
        model = self._model()
        (self.repo / "billing.py").write_text("def other():\n    return 1\n")   # compute_total deleted
        model.sync()
        self.assertEqual([r.claim for r in model.stale_rules()], ["Totals are rounded exactly once"])
        self.assertEqual(len(model.store.all_invariants()), 1)   # flagged, never dropped
        (self.repo / "billing.py").write_text(HELPER + "\n\ndef other():\n    return 1\n")
        model.sync()
        self.assertEqual(model.stale_rules(), [])

    def test_a_rewritten_symbol_is_not_a_move(self):
        model = self._model()
        (self.repo / "billing.py").write_text("def other():\n    return 1\n")
        (self.repo / "money.py").write_text("def compute_total(lines):\n    return sum(lines)\n")
        self.assertEqual(model.sync()["moved"], 0)
        self.assertEqual(self.moves, [])


class ColdStartTests(Isolated):
    def test_summary_distinguishes_cold_from_warm(self):
        self.assertFalse(any(memory.memory_summary(self.repo).values()))
        memory.WorkLog(self.repo).append([{"summary": "Did the first real piece of work"}])
        memory.append_notes(memory.project_memory_path(self.repo), ["Use tabs here always."], max_chars=999)
        self.assertEqual(memory.memory_summary(self.repo),
                         {"notes": 1, "log": 1, "beliefs": 0, "rules": 0})


if __name__ == "__main__":
    unittest.main()
