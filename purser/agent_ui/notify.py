"""Committed id and status notifications for the agent UI channels."""

from typing import Any

from sqlalchemy.orm import Session

from purser.agent_ui.live_listener import publish


def notify(session: Session, kind: str, payload: dict[str, Any]) -> None:
    publish(session, {"type": kind, **payload})
