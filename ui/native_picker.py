"""Opt-in presentation for the native macOS provider chooser."""
from __future__ import annotations

import json
import os

from .native_activity import native_display_enabled
from .workspace import clean_label


class NativePicker:
    """Project the live picker into WebKit without a second provider catalog.

    Keyboard selection, setup checks, settings and launch all stay in the PTY.
    A click sends one fixed function key, never provider text or a command.
    """

    def __init__(self, picker, bindings, no_dialog, *, enabled=None, write=None):
        if enabled is None:
            enabled = native_display_enabled()
        self.enabled = enabled and len(picker.choices) <= 8
        if not self.enabled:
            return
        self.picker = picker
        self.write = write or (lambda data: os.write(1, data))
        self.last = None
        self.rows = [
            [clean_label(item.name)[:32], clean_label(item.model)[:90], item.status, bool(item.setup), item.icon]
            for item in picker.choices
        ]
        for index in range(len(self.rows)):
            bindings.add(f"f{13 + index}", filter=no_dialog)(
                lambda event, i=index: self.select(i))

    def select(self, index):
        self.picker.selected = index
        self.picker.message = ""
        self.picker.choose()

    def render(self, _app):
        if not self.enabled:
            return
        if self.picker.dialog is not None:
            self.emit("settings")
            return
        self.emit(json.dumps({
            "rows": self.rows,
            "selected": self.picker.selected,
            "message": clean_label(self.picker.message)[:200],
        }, ensure_ascii=True, separators=(",", ":")))

    def finish(self, provider):
        if self.enabled and provider is not None:
            index = next((i for i, item in enumerate(self.picker.choices) if item.provider == provider), None)
            if index is not None:
                self.emit(f"chosen;{index}")
        self.emit("closed")

    def emit(self, payload):
        if not self.enabled or self.last == payload:
            return
        self.last = payload
        data = f"\x1b]777;tether;1;picker;{payload}\x07".encode("ascii")
        if len(data) > 16384:
            payload = "closed"
            data = b"\x1b]777;tether;1;picker;closed\x07"
        try:
            self.write(data)
        except (OSError, ValueError):
            self.enabled = False
        if payload == "closed":
            self.enabled = False
