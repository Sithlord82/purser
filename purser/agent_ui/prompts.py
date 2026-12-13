"""Render repository templates, fencing every user-, agent- and ledger-sourced value."""

import hashlib
import json
import secrets
from importlib.resources import files
from string import Template
from typing import Any

from purser.agent_ui.kinds import KINDS, tools_for


def template(name: str) -> str:
    return files("purser.agent_ui").joinpath("prompts", f"{name}.md").read_text(encoding="utf-8")


def render(
    mode: str,
    anchors: list[dict[str, Any]],
    text: str,
    view: dict[str, Any] | None,
    earlier: list[tuple[str, str]],
) -> tuple[str, str]:
    used: dict[str, str] = {}
    nonce = secrets.token_hex(16)

    def fenced(value: str) -> str:
        return f"<<untrusted:{nonce}>>{value}<</untrusted:{nonce}>>"

    def apply(name: str, **values: str) -> str:
        if name not in used:
            used[name] = template(name)
        return Template(used[name]).substitute(values).rstrip()

    blocks = []
    seen_tools: set[str] = set()
    for anchor in anchors:
        tools = [tool for tool in tools_for(anchor) if tool not in seen_tools]
        seen_tools.update(tools)
        context = {key: value for key, value in anchor.items() if key not in ("label", "_facts")}
        context.update({key: value for key, value in anchor["_facts"].items() if value is not None})
        blocks.append(
            apply(
                KINDS[anchor["kind"]].template,
                label=fenced(anchor["label"]),
                context=fenced(json.dumps(context, ensure_ascii=False, sort_keys=True)),
                tools=", ".join(tools) or "See the tools named above.",
            )
        )
    view_text = "" if view is None else fenced(json.dumps(view, ensure_ascii=False, sort_keys=True))
    thread = (
        ""
        if not earlier
        else apply(
            "_thread",
            entries="\n".join(f"- {kind}: {fenced(body)}" for kind, body in earlier),
        )
    )
    preamble = apply(
        "_preamble",
        mode=apply(f"_mode.{mode}"),
        anchors="\n".join(blocks),
        view=view_text,
        text=fenced(text),
        thread=thread,
    )
    digest = hashlib.sha256()
    for name, source in sorted(used.items()):
        digest.update(name.encode())
        digest.update(b"\x00")
        digest.update(source.encode())
        digest.update(b"\x00")
    return preamble + "\n", digest.hexdigest()[:12]
