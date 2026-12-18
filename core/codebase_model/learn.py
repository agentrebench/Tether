"""Automatic learning: turn what the agent just did into durable, cited beliefs.

The design's third criterion for "learned" is *load-bearing*: a belief that no
task ever reads is decoration. That only works if the store fills up as a
by-product of ordinary work — the model cannot be relied on to remember to call
``model_record``. So after every substantive turn we make one small extraction
call: *what did this turn establish about the codebase that would still be
true and useful next week?* Each candidate must cite a slice of the repo; a
claim we cannot point at is discarded, because it could never be re-verified.

The same call also yields *notes* — things the user said or decided that no
file can be cited for (preferences, project decisions). Those go to the notes
memory (``session/memory.py``) rather than the model, at no extra model cost.

Cost model: at most one extra model call per turn, no tools, bounded prompt
(the turn's messages are clipped), and it runs off the hot path — callers
should invoke it in a background thread after the turn's result is delivered.
The gate and the call are provider-agnostic: nothing here depends on which
backend produced the turn or on whether it used engine-visible tool calls.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from ..models import Message
from .citations import format_citation, parse as parse_citation
from .model import BeliefKind

_SYSTEM = (
    "You extract durable knowledge from an AI coding agent's completed turn. "
    "Return ONLY a JSON array. Zero items is a fine answer: []"
)

_CODE_RULES = (
    "Codebase items: "
    '{"kind": "belief" | "invariant" | "decision", "claim": "<one sentence, '
    'stated in its own terms>", "citations": ["<repo-relative path> @ <symbol>", ...], '
    '"confidence": 0.0-1.0}. '
    "Record only facts about the code that will still matter in future sessions — "
    "ownership (what module/class owns what concern), architectural rules the "
    "code or the user enforces (invariant), patterns the user rejected or "
    "decisions made with a reason (decision), non-obvious invariants of the "
    "data flow. Every codebase item needs at least one citation to a file (and "
    "symbol when possible) that appears in the turn — read, edited, quoted or "
    "named. Do NOT record trivia, the task itself, transient state, or anything "
    "obvious from a file listing."
)

_NOTE_RULES = (
    "Note items: "
    '{"kind": "note", "scope": "project" | "user", "text": "<one self-contained sentence>", '
    '"pin": true | false}. '
    "A note is something the USER said or decided that a future session should "
    "know and could not learn from the code: standing preferences and "
    "corrections about how to work (scope user when it holds in every project), "
    "project goals, constraints, conventions, decisions and where things live "
    "(scope project). Set pin true only for an explicit decision or rule the "
    "user made that must outlive everything else. No citation needed. Do NOT note the task itself, progress "
    "or status, anything already in existing memory, or any credential, key, "
    "token or password."
)

_EPISODE_RULES = (
    "Episode items: "
    '{"kind": "episode", "type": "bugfix" | "refactor" | "attempt" | "feature", '
    '"summary": "<what happened, one sentence>", "detail": "<see below>", '
    '"files": ["<repo-relative path>", ...]}. '
    "An episode is a piece of work this turn actually finished or definitively "
    "concluded, worth knowing when someone touches the same code months later. "
    "detail for a bugfix: the symptom, the root cause, and the fix. For a "
    "refactor: what moved or was renamed, from where to where, and why. For an "
    "attempt: what was tried and why it failed or was abandoned. For a feature: "
    "what was added and any non-obvious design choice. At most 2 episodes; none "
    "for questions, exploration, or work still in progress."
)

_MAX_TURN_CHARS = 24_000
_MAX_MSG_CHARS = 2_500
_MAX_ITEMS = 6
_MIN_TOOL_CALLS = 2
_MIN_TALK_CHARS = 300
_MAX_NOTES = 4
_MAX_EPISODES = 2
_HISTORY_MARKER = "\n\n[Project history from Tether's work log"


def _clip(text: str, limit: int) -> str:
    text = text or ""
    return text if len(text) <= limit else text[: limit - 20] + "\n… (clipped)"


def render_turn(messages: list[Message]) -> str:
    """Compact transcript of one turn for the extractor: user prompt, the
    agent's prose, and each tool call with a clipped result. Tool arguments and
    outputs are what carry the citations, so they are kept (bounded)."""
    parts: list[str] = []
    for msg in messages:
        if msg.role == "system":
            continue
        if msg.role == "user":
            # Drop work-log history the engine attached: it is already recorded.
            said = (msg.content or "").split(_HISTORY_MARKER, 1)[0]
            parts.append(f"[user]\n{_clip(said, _MAX_MSG_CHARS)}")
        elif msg.role == "assistant":
            if msg.content:
                parts.append(f"[assistant]\n{_clip(msg.content, _MAX_MSG_CHARS)}")
            for tc in msg.tool_calls or []:
                try:
                    args = json.dumps(tc.arguments, ensure_ascii=False)
                except TypeError:
                    args = str(tc.arguments)
                parts.append(f"[tool call] {tc.name} {_clip(args, 600)}")
        elif msg.role == "tool":
            parts.append(f"[tool result: {msg.name}]\n{_clip(msg.content or '', 1_200)}")
    text = "\n\n".join(parts)
    return _clip(text, _MAX_TURN_CHARS)


def turn_is_substantive(messages: list[Message], min_tool_calls: int = _MIN_TOOL_CALLS,
                        min_talk_chars: int = _MIN_TALK_CHARS) -> bool:
    """Cheap deterministic gate before paying for an extraction call.

    Judged on what the turn contains, not on how the provider produced it: a
    backend that answers in plain text (no engine-visible tool calls) still
    yields a substantive turn once there is a real exchange to learn from.
    """
    calls = sum(len(m.tool_calls or []) for m in messages if m.role == "assistant")
    if calls >= min_tool_calls:
        return True
    said = sum(len((m.content or "").split(_HISTORY_MARKER, 1)[0]) for m in messages if m.role == "user")
    answered = sum(len(m.content or "") for m in messages if m.role == "assistant")
    return said > 0 and answered > 0 and said + answered >= min_talk_chars


_JSON_ARRAY = re.compile(r"\[.*\]", re.S)


def parse_items(text: str) -> list[dict[str, Any]]:
    """Tolerant JSON-array extraction: models wrap the array in prose or
    fences, and reasoning models sometimes run out of output budget mid-array —
    salvage every complete object rather than losing the whole batch."""
    if not text:
        return []
    start = text.find("[")
    if start < 0:
        return []
    candidate = text[start:]
    end = candidate.rfind("]")
    if end >= 0:
        try:
            data = json.loads(candidate[: end + 1])
            if isinstance(data, list):
                return [item for item in data if isinstance(item, dict)]
        except json.JSONDecodeError:
            pass
    # Truncated: decode objects one by one until the text runs out.
    items: list[dict[str, Any]] = []
    decoder = json.JSONDecoder()
    pos = 1
    while True:
        while pos < len(candidate) and candidate[pos] in " \t\r\n,":
            pos += 1
        if pos >= len(candidate) or candidate[pos] != "{":
            break
        try:
            obj, consumed = decoder.raw_decode(candidate, pos)
        except json.JSONDecodeError:
            break
        if isinstance(obj, dict):
            items.append(obj)
        pos = consumed
    return items


def _resolve_citations(model, raw_citations: Any) -> list[str]:
    """Keep only citations that point at a real file in the repo (symbol is
    optional but kept), stamped with the current commit so they survive drift.
    A claim with no surviving citation is not recorded — unverifiable claims
    are exactly the decoration the design forbids."""
    if not isinstance(raw_citations, list):
        return []
    root = Path(model.repo_root)
    try:
        commit = model.indexer.current_commit()
    except Exception:
        commit = ""
    kept: list[str] = []
    for raw in raw_citations[:6]:
        if not isinstance(raw, str) or not raw.strip():
            continue
        try:
            cit = parse_citation(raw.strip())
        except Exception:
            continue
        rel = cit.file.strip().lstrip("./")
        if not rel or ".." in Path(rel).parts:
            continue
        candidate = root / rel
        if not candidate.is_file():
            # The model sometimes cites an absolute path inside the repo.
            try:
                rel = Path(rel).resolve().relative_to(root.resolve()).as_posix()
                candidate = root / rel
            except (ValueError, OSError):
                continue
            if not candidate.is_file():
                continue
        kept.append(format_citation(rel, cit.symbol or "", commit))
    return kept


def learn_from_turn(model, backend, messages: list[Message], *, max_tokens: int = 3000,
                    notes=None) -> dict[str, Any]:
    """Extract and record durable knowledge from one completed turn.

    ``model`` (a CodebaseModel, or None) receives cited beliefs / invariants /
    decisions. ``notes`` (a ``session.memory.NotesSink``, or None) receives
    uncited notes about the user and the project. Both come from the same
    single extraction call.

    When the sink has a work log, finished work (bug fixes, refactors,
    abandoned attempts) is appended to it as ``episode`` entries.

    Returns ``{"recorded": [...ids], "notes": [...texts], "episodes":
    [...summaries], "skipped": n, "reason": str}``. Never raises — learning is an enhancement and must not
    disturb the session.
    """
    report: dict[str, Any] = {"recorded": [], "notes": [], "episodes": [], "skipped": 0, "reason": ""}
    try:
        worklog = getattr(notes, "worklog", None)
        if model is None and notes is None:
            report["reason"] = "nothing to learn into"
            return report
        if not turn_is_substantive(messages):
            report["reason"] = "turn too small"
            return report
        transcript = render_turn(messages)
        system = _SYSTEM
        if model is not None:
            system += " " + _CODE_RULES
        request = f"Turn transcript:\n\n{transcript}\n\n"
        if notes is not None:
            system += " " + _NOTE_RULES
            if not getattr(notes, "has_project", True):
                system += " There is no project here: use scope user only."
            if worklog is not None:
                system += " " + _EPISODE_RULES
            existing = notes.existing()
            if existing:
                request += f"Existing memory (do not repeat):\n{_clip(existing, 4_000)}\n\n"
        msg, _usage = backend.chat_completion(
            messages=[
                Message(role="system", content=system),
                Message(role="user", content=request + "JSON array:"),
            ],
            tools=None,
            max_tokens=max_tokens,
        )
        items = parse_items(msg.content or "")[:_MAX_ITEMS + _MAX_NOTES + _MAX_EPISODES]
        pending_notes: list[tuple[str, str]] = []
        pinned: set[str] = set()
        episodes: list[dict[str, Any]] = []
        code_items = 0
        for item in items:
            kind = str(item.get("kind") or "belief").strip().lower()
            if kind == "episode":
                if worklog is None or len(episodes) >= _MAX_EPISODES:
                    report["skipped"] += 1
                else:
                    episodes.append(item)
                continue
            if kind == "note":
                text = " ".join(str(item.get("text") or item.get("claim") or "").split())
                if notes is None or not text or len(pending_notes) >= _MAX_NOTES:
                    report["skipped"] += 1
                    continue
                scope = "user" if str(item.get("scope") or "").strip().lower() == "user" else "project"
                pending_notes.append((scope, text))
                if item.get("pin") is True:
                    pinned.add(text)
                continue
            if model is None or code_items >= _MAX_ITEMS:
                report["skipped"] += 1
                continue
            code_items += 1
            claim = " ".join(str(item.get("claim") or "").split())
            if len(claim) < 12:
                report["skipped"] += 1
                continue
            citations = _resolve_citations(model, item.get("citations"))
            if not citations:
                report["skipped"] += 1
                continue
            try:
                confidence = float(item.get("confidence", 0.6))
            except (TypeError, ValueError):
                confidence = 0.6
            confidence = min(0.9, max(0.3, confidence))  # inferred, never certain
            if kind == "invariant":
                inv = model.record_invariant(
                    claim, confidence=confidence, source="learned", justified_by=citations)
                report["recorded"].append(inv.id)
            elif kind == "decision":
                dec = model.record_decision(reason=claim, justified_by=citations)
                report["recorded"].append(dec.id)
            else:
                belief = model.record_belief(
                    claim,
                    confidence=confidence,
                    justified_by=citations,
                    source="learned",
                    kind=BeliefKind.DESCRIPTIVE,
                )
                report["recorded"].append(belief.id)
        if pending_notes:
            written = notes.add(pending_notes, pinned=pinned)
            report["notes"] = written
            report["skipped"] += len(pending_notes) - len(written)
        if episodes:
            logged = worklog.append(episodes)
            report["episodes"] = [entry["summary"] for entry in logged]
            report["skipped"] += len(episodes) - len(logged)
        if not items:
            report["reason"] = "nothing durable in this turn"
    except Exception as exc:  # never let learning break a session
        report["reason"] = f"learning skipped: {exc}"
    return report
