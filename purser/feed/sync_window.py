"""Order nightly forecast snapshots around import and post-sync matching."""

from collections.abc import Iterator
from contextlib import contextmanager
from time import sleep

from sqlalchemy import Connection, create_engine, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from purser.db import consistent_read, get_engine
from purser.ledger.errors import LedgerError

_LOCK = 0x7075727365720003  # ASCII "purser", then 0x0003


@contextmanager
def _connection() -> Iterator[Connection]:
    # Keep the lock across the import and matching commits without using a
    # slot from the pool those operations need. Disconnect releases it.
    engine = create_engine(
        get_engine().url, poolclass=NullPool, isolation_level="AUTOCOMMIT", hide_parameters=True
    )
    try:
        with engine.connect() as connection:
            yield connection
    finally:
        engine.dispose()


@contextmanager
def through_matching() -> Iterator[None]:
    with _connection() as connection:
        connection.execute(text("SELECT pg_advisory_lock_shared(:key)"), {"key": _LOCK})
        yield


class ForecastUpdating(LedgerError):
    """An import is still being matched, so its forecast is transient."""

    def __init__(self) -> None:
        super().__init__("The forecast is updating after a bank sync. Try again shortly.")


def start_forecast_snapshot(session: Session, *, wait: bool = False) -> None:
    consistent_read(session)
    with _connection() as connection:
        # Only the nightly job waits for background matching. Queueing an
        # exclusive lock would also queue new sync requests behind it.
        while not connection.scalar(text("SELECT pg_try_advisory_lock(:key)"), {"key": _LOCK}):
            if not wait:
                raise ForecastUpdating()
            sleep(0.25)
        session.execute(text("SELECT pg_current_snapshot()"))
