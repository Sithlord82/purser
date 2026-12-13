"""Cross-process ownership of the one agent socket."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from purser.admin import security, service
from purser.agent_ui.live_listener import publish
from purser.db import get_sessionmaker
from purser.models import ApiToken, AppSetting

_OWNER_KEY = "agent_ui_socket_owner"


@dataclass(frozen=True)
class Owner:
    token_id: UUID
    generation: UUID


def _owner_row(session: Session) -> AppSetting | None:
    return session.scalar(select(AppSetting).where(AppSetting.key == _OWNER_KEY).with_for_update())


def active_agent(session: Session) -> UUID | None:
    return _active_agent(session, session.get(AppSetting, _OWNER_KEY))


def _active_agent(session: Session, state: AppSetting | None) -> UUID | None:
    if state is None or not state.value:
        return None
    owner = state.value
    now = datetime.now(UTC)
    if datetime.fromisoformat(owner["deadline"]) <= now:
        return None
    token = session.get(ApiToken, UUID(owner["token_id"]))
    if token is None or not service.token_is_live(token, now):
        return None
    return token.id


def admit(owner: Owner, pong_timeout: float) -> bool:
    """Serialize claims to the slot. The audited open announces the new owner."""
    with get_sessionmaker()() as session:
        session.execute(
            insert(AppSetting).values(key=_OWNER_KEY, value={}).on_conflict_do_nothing()
        )
        row = _owner_row(session)
        assert row is not None
        token_id = _active_agent(session, row)
        if token_id is not None and token_id != owner.token_id:
            return False

        row.value = {
            "token_id": str(owner.token_id),
            "generation": str(owner.generation),
            "deadline": _deadline(pong_timeout),
        }
        session.commit()
        return True


def owns_socket(session: Session, owner: Owner) -> bool:
    row = session.get(AppSetting, _OWNER_KEY)
    return (
        row is not None
        and row.value is not None
        and _is_owner(row, owner)
        and datetime.fromisoformat(row.value["deadline"]) > datetime.now(UTC)
    )


def _is_owner(row: AppSetting | None, owner: Owner) -> bool:
    return row is not None and (row.value or {}).get("generation") == str(owner.generation)


def _deadline(seconds: float) -> str:
    return (datetime.now(UTC) + timedelta(seconds=seconds)).isoformat()


def renew(owner: Owner, pong_timeout: float) -> bool:
    from purser.agent_ui import settings

    with get_sessionmaker()() as session:
        row = _owner_row(session)
        if row is None or row.value is None or not _is_owner(row, owner):
            return False
        if datetime.fromisoformat(row.value["deadline"]) <= datetime.now(UTC):
            return False
        row.value = {**row.value, "deadline": _deadline(pong_timeout)}
        token = session.get(ApiToken, owner.token_id)
        if token is not None:
            settings.hear(session, token, from_socket=True)
        session.commit()
        return True


def release(owner: Owner) -> None:
    with get_sessionmaker()() as session:
        row = _owner_row(session)
        if row is not None and _is_owner(row, owner):
            row.value = {}
            publish(session, {"type": "summary"})
            session.commit()


def authenticate(raw: str, *, browser: bool) -> ApiToken | None:
    with get_sessionmaker()() as session:
        token = service.authenticate_token(session, raw)
        if (
            token is None
            or (token.kind == "session") != browser
            or not security.can_read(token.scopes)
        ):
            return None
        session.commit()
        return token
