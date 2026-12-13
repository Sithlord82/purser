"""Agent display settings, icon downloads and the polling presence window."""

import re
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID
from xml.etree import ElementTree as ET

import anyio
import httpx
from pydantic import BaseModel, StringConstraints
from sqlalchemy import DateTime, cast, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from purser import inert
from purser.agent_ui.errors import RequestError
from purser.agent_ui.notify import notify
from purser.agent_ui.schemas import Agent
from purser.models import ApiToken, AppSetting, AuditLog

PRESENTATION_KEYS = (
    "agent_ui_enabled",
    "agent_ui_name",
    "agent_ui_icon",
    "agent_ui_expire_days",
)
ICON_SVG = "agent_ui_icon_svg"
LAST_HEARD = "agent_ui_last_heard"
SERVER_KEYS = (ICON_SVG, LAST_HEARD)
ALL_KEYS = (*PRESENTATION_KEYS, *SERVER_KEYS)

type MaterialIcon = Annotated[str, StringConstraints(pattern=r"^[a-z0-9_]{1,64}$")]
ICON_PATH = "/agent-ui/icon.svg"
ICON_URL = (
    "https://fonts.gstatic.com/s/i/short-term/release/"
    "materialsymbolsoutlined/{name}/default/24px.svg"
)
ICON_LIMIT = 64 * 1024
ICON_TIMEOUT = 10
SVG_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    "Cache-Control": "private, no-store",
}
_MINUTE = timedelta(minutes=1)
_CONNECTED = timedelta(minutes=5)
_AGENT_CALLS = {
    "GET /agent-requests",
    *(
        f"POST /agent-requests/{{id}}/{action}"
        for action in ("claim", "activity", "answer", "release")
    ),
    "mcp.list_agent_requests",
    "mcp.claim_agent_request",
    "mcp.post_agent_activity",
    "mcp.answer_agent_request",
    "mcp.release_agent_request",
}


class SettingsOut(BaseModel):
    agent_ui_enabled: bool = True
    agent_ui_name: str = ""
    agent_ui_icon: MaterialIcon | None = None
    agent_ui_expire_days: int = 7


def _rows(session: Session, *keys: str) -> dict[str, Any]:
    return {
        key: value
        for key, value in session.execute(
            select(AppSetting.key, AppSetting.value).where(AppSetting.key.in_(keys))
        )
    }


def presentation(session: Session) -> SettingsOut:
    values = _rows(session, *PRESENTATION_KEYS)
    if inert.active():
        values["agent_ui_icon"] = None
    return SettingsOut.model_validate(values)


def icon(session: Session) -> str | None:
    if inert.active():
        return None
    return _rows(session, ICON_SVG).get(ICON_SVG)


def lock_presentation(session: Session) -> None:
    # Save/reset modify a pair of settings. Serialize first saves too, when
    # neither key has a row to lock yet.
    session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('agent_ui.settings', 0))"))


def hear(
    session: Session,
    token: ApiToken,
    *,
    now: datetime | None = None,
    from_socket: bool = False,
) -> bool:
    if token.kind != "api":
        return False
    now = now or datetime.now(UTC)
    value = {"token_id": str(token.id), "at": now.isoformat(), "from_socket": from_socket}
    statement = insert(AppSetting).values(key=LAST_HEARD, value=value, updated_at=now)
    updated = session.scalar(
        statement.on_conflict_do_update(
            index_elements=[AppSetting.key],
            set_={"value": statement.excluded.value, "updated_at": statement.excluded.updated_at},
            where=cast(AppSetting.value["at"].astext, DateTime(timezone=True)) <= now - _MINUTE,
        ).returning(AppSetting.key)
    )
    if updated is not None:
        notify(session, "summary", {})
    return updated is not None


def _last_contact(
    session: Session,
    now: datetime,
) -> tuple[datetime | None, str | None, datetime | None]:
    stored = _rows(session, LAST_HEARD).get(LAST_HEARD)
    if not stored:
        return None, None, None
    at = datetime.fromisoformat(stored["at"])
    token_id = UUID(stored["token_id"])
    poll_at = None if stored.get("from_socket") else at
    # A call can start within the throttle window and finish after it. Its
    # audit row is the most recent contact until the next checkpoint.
    latest = session.execute(
        select(AuditLog.at, AuditLog.actor_token_id)
        .where(
            AuditLog.at > (poll_at if poll_at is not None else min(at, now - _CONNECTED)),
            AuditLog.actor_kind == "api",
            AuditLog.action.in_(_AGENT_CALLS),
            AuditLog.outcome != "denied",
        )
        .order_by(AuditLog.at.desc(), AuditLog.id.desc())
        .limit(1)
    ).first()
    if latest is not None:
        poll_at = latest.at
        if latest.at > at:
            at, token_id = latest.at, latest.actor_token_id
    opened = session.execute(
        select(AuditLog.at, AuditLog.actor_token_id)
        .where(AuditLog.at > at, AuditLog.action == "agent_ui.socket_open")
        .order_by(AuditLog.at.desc(), AuditLog.id.desc())
        .limit(1)
    ).first()
    if opened is not None:
        at, token_id = opened.at, opened.actor_token_id
    name = session.scalar(select(ApiToken.name).where(ApiToken.id == token_id))
    return at, name, poll_at


def agent(session: Session) -> Agent:
    from purser.agent_ui.live_presence import active_agent

    now = datetime.now(UTC)
    values = _rows(session, *PRESENTATION_KEYS, ICON_SVG)
    at, name, poll_at = _last_contact(session, now)
    connected = active_agent(session) is not None or (
        poll_at is not None and poll_at > now - _CONNECTED
    )
    shown_icon = (
        values.get("agent_ui_icon") if values.get(ICON_SVG) and not inert.active() else None
    )
    return Agent(
        state="connected" if connected else "never" if at is None else "disconnected",
        name=values.get("agent_ui_name") or "Agent",
        icon_url=f"{ICON_PATH}?v={shown_icon}" if shown_icon else None,
        last_heard_at=at,
        token_name=name,
    )


_SVG_NS = "http://www.w3.org/2000/svg"
_GEOMETRY = {
    "svg": {"viewBox", "width", "height"},
    "g": set(),
    "path": {"d"},
    "circle": {"cx", "cy", "r"},
    "rect": {"x", "y", "width", "height", "rx", "ry"},
    "polygon": {"points"},
}
_NUMBERS = re.compile(r"[-+eE0-9., \t\r\n]+")
_PATH = re.compile(r"[-+eE0-9., \t\r\nMmZzLlHhVvCcSsQqTtAa]+")


class _GeometryTree(ET.TreeBuilder):
    def doctype(self, name: str, pubid: str | None, system: str | None) -> None:
        raise ValueError("the SVG has a document type")


def sanitize_svg(data: bytes) -> str:
    root = ET.fromstring(data, parser=ET.XMLParser(target=_GeometryTree()))

    def clean(source: ET.Element, target: ET.Element) -> None:
        # Use an explicit stack so a deeply nested SVG cannot exhaust Python's stack.
        pending = [(source, target)]
        while pending:
            original, new = pending.pop()
            tag = original.tag.removeprefix(f"{{{_SVG_NS}}}")
            for name, value in original.attrib.items():
                pattern = _PATH if name == "d" else _NUMBERS
                if name in _GEOMETRY[tag] and pattern.fullmatch(value):
                    new.set(name, value)
            for child in original:
                child_tag = child.tag.removeprefix(f"{{{_SVG_NS}}}")
                if child_tag in _GEOMETRY and child_tag != "svg":
                    pending.append((child, ET.SubElement(new, child_tag)))

    if root.tag not in ("svg", f"{{{_SVG_NS}}}svg"):
        raise ValueError("the response is not an SVG")
    result = ET.Element("svg", {"xmlns": _SVG_NS})
    clean(root, result)
    if not any(element.tag in {"path", "circle", "rect", "polygon"} for element in result.iter()):
        raise ValueError("the SVG has no supported shapes")
    try:
        return ET.tostring(result, encoding="unicode")
    except RecursionError:
        raise ValueError("the SVG is nested too deeply") from None


async def _download(name: str) -> str:
    with anyio.fail_after(ICON_TIMEOUT):
        async with (
            httpx.AsyncClient(
                follow_redirects=False,
                timeout=ICON_TIMEOUT,
                headers={"Accept": "image/svg+xml", "Accept-Encoding": "identity"},
            ) as http,
            http.stream("GET", ICON_URL.format(name=name)) as response,
        ):
            if response.status_code == 404:
                raise RequestError(422, f"No Material icon is named '{name}'")
            if response.status_code != 200:
                raise ValueError(f"Google returned HTTP {response.status_code}")
            data = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=8192):
                data.extend(chunk)
                if len(data) > ICON_LIMIT:
                    raise ValueError("the SVG exceeds 64 KiB")
            return sanitize_svg(bytes(data))


def download_icon(name: str) -> str:
    if inert.active():
        raise RequestError(409, "This copy makes no outbound requests")
    try:
        return anyio.run(_download, name)
    except TimeoutError:
        raise RequestError(422, "Couldn't download the icon: the download timed out") from None
    except httpx.HTTPError:
        raise RequestError(422, "Couldn't download the icon: the connection failed") from None
    except (ValueError, ET.ParseError) as exc:
        raise RequestError(422, f"Couldn't download the icon: {exc}") from None
