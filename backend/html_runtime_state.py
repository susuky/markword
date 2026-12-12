"""Merge interactive HTML fields without reserializing authored HTML."""

from __future__ import annotations

import html
import json
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser

STATE = "data-markword-saved-state"
RESTORE = "data-markword-restore-state"
KEY = "data-markword-saved-key"
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
ATTRIBUTE = re.compile(r"""(?P<space>\s+)(?P<name>[^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?""")


@dataclass
class Element:
    tag: str
    attrs: dict[str, str | None]
    start: int
    open_end: int
    close_start: int
    end: int
    children: list["Element"] = field(default_factory=list)


class Source(HTMLParser):
    def __init__(self, source: str):
        super().__init__(convert_charrefs=False)
        self.source = source
        self.lines = [0, *(match.end() for match in re.finditer("\n", source))]
        self.elements: list[Element] = []
        self.stack: list[Element] = []
        self.feed(source)
        self.close()

    def position(self):
        line, column = self.getpos()
        return self.lines[line - 1] + column

    def handle_starttag(self, tag, attrs):
        start = self.position()
        end = start + len(self.get_starttag_text())
        node = Element(tag, dict(attrs), start, end, end, end)
        if self.stack:
            self.stack[-1].children.append(node)
        self.elements.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if self.stack and self.stack[-1].start == self.position():
            self.stack.pop()

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index].tag == tag:
                node = self.stack[index]
                node.close_start = self.position()
                node.end = self.source.find(">", node.close_start) + 1
                del self.stack[index:]
                break


def identity(state: dict) -> str:
    kind = "id" if state.get("id") else "key" if state.get("key") else "control"
    return json.dumps([state["tag"], kind, state.get(kind)], separators=(",", ":"), ensure_ascii=False)


def saved_states(source: str) -> dict[str, dict]:
    if STATE not in source:
        return {}
    result = {}
    parsed = Source(source)
    for element in parsed.elements:
        if element.tag == "script" and STATE in element.attrs:
            try:
                states = json.loads(source[element.open_end:element.close_start])
                for state in states:
                    if isinstance(state, dict) and isinstance(state.get("tag"), str):
                        result[identity(state)] = state
            except (ValueError, TypeError, KeyError):
                continue
    return result


def _attribute(raw: str, name: str, value: str | None) -> str:
    matches = [match for match in ATTRIBUTE.finditer(raw) if match["name"].lower() == name]
    replacement = "" if value is None else " " + name + '="' + html.escape(value, quote=True) + '"'
    if matches:
        for index, match in reversed(list(enumerate(matches))):
            raw = raw[:match.start()] + (replacement if index == 0 else "") + raw[match.end():]
    elif replacement:
        index = raw.rfind("/>") if raw.endswith("/>") else raw.rfind(">")
        raw = raw[:index] + replacement + raw[index:]
    return raw


def merge_runtime_fields(source: str, values: dict, previous: str = "") -> str:
    if STATE not in source:
        return source
    parsed = Source(source)
    state_nodes = [node for node in parsed.elements if node.tag == "script" and STATE in node.attrs]
    if not state_nodes:
        return source
    # Keep the editor's field and property order. A serialization-only change
    # would be sent back as a remote edit and reload the live preview.
    states = saved_states(source)
    for key, state in saved_states(previous).items():
        states.setdefault(key, state)
    for key, value in values.items():
        if value is None:
            states.pop(key, None)
        elif isinstance(value, str):
            state = json.loads(value)
            if not isinstance(state, dict) or identity(state) != key:
                raise ValueError("Invalid HTML runtime field")
            if states.get(key) != state:
                states[key] = state
        else:
            raise ValueError("Invalid HTML runtime field")

    edits: dict[tuple[int, int], str] = {}
    starts: dict[int, str] = {}

    def attribute(node: Element, name: str, value: str | None):
        raw = starts.get(node.start, source[node.start:node.open_end])
        matches = [match for match in ATTRIBUTE.finditer(raw) if match["name"].lower() == name]
        if len(matches) <= 1 and ((value is None and name not in node.attrs)
                                  or (value is not None and node.attrs.get(name) == value)
                                  or (value == "" and name in {"checked", "selected"} and name in node.attrs)):
            return
        starts[node.start] = _attribute(raw, name, value)

    def contents(node: Element, value: str):
        if node.end > node.open_end:
            edits[(node.open_end, node.close_start)] = value

    # Concurrent first saves can add the same generated key twice.
    for node in parsed.elements:
        raw = source[node.start:node.open_end]
        if KEY in node.attrs and sum(match["name"].lower() == KEY for match in ATTRIBUTE.finditer(raw)) > 1:
            attribute(node, KEY, node.attrs[KEY])

    for key, state in list(states.items()):
        target = next((node for node in parsed.elements if
                       (state.get("id") and node.attrs.get("id") == state["id"])
                       or (state.get("key") and node.attrs.get(KEY) == state["key"])), None)
        if state.get("source") is not None and (target is None or target.tag.upper() != state["tag"]):
            states.pop(key)
            continue
        if target is None:
            continue
        if target.tag in {"input", "textarea"}:
            if target.attrs.get("type") in {"file", "password"}:
                continue
            if "checked" in state:
                attribute(target, "checked", "" if state["checked"] else None)
            if "value" in state:
                if target.tag == "textarea":
                    contents(target, html.escape(str(state["value"]), quote=False))
                else:
                    attribute(target, "value", str(state["value"]))
        elif target.tag == "select" and "selected" in state:
            occurrences = {}
            options = [node for node in parsed.elements if node.tag == "option" and target.open_end <= node.start < target.close_start]
            for option in options:
                label = html.unescape(re.sub(r"<[^>]*>", "", source[option.open_end:option.close_start]))
                option_value = option.attrs.get("value", label)
                signature = (option_value, label)
                occurrence = occurrences.get(signature, 0)
                occurrences[signature] = occurrence + 1
                selected = any(item == {"value": option_value, "text": label, "occurrence": occurrence} for item in state["selected"])
                attribute(option, "selected", "" if selected else None)
        elif "html" in state and target.attrs.get("contenteditable") != "false" and "contenteditable" in target.attrs:
            contents(target, state["html"])
        elif "text" in state and not target.children and target.tag not in {"script", "style", "noscript", "template"}:
            contents(target, html.escape(str(state["text"]), quote=False))

    contents(state_nodes[0], json.dumps(list(states.values()), ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c"))
    for node in state_nodes[1:]:
        edits[(node.start, node.end)] = ""
    restore_nodes = [node for node in parsed.elements if node.tag == "script" and RESTORE in node.attrs]
    for node in restore_nodes[1:]:
        edits[(node.start, node.end)] = ""
    for node in parsed.elements:
        if node.start in starts:
            edits[(node.start, node.open_end)] = starts[node.start]
    # Larger edits own their nested markup, including contenteditable regions.
    selected = []
    for (start, end), value in sorted(edits.items(), key=lambda item: (item[0][0], -item[0][1])):
        if selected and start < selected[-1][1]:
            continue
        if source[start:end] != value:
            selected.append((start, end, value))
    for start, end, value in reversed(selected):
        source = source[:start] + value + source[end:]
    return source
