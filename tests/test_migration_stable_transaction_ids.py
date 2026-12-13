"""0110 preserves revisions as inputs and the posted-row integrity guard."""

import os
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import Session

from purser import config, ledger, transaction_identity
from purser.admin import security
from purser.models import ApiToken, Transaction, User
from tests.conftest import TEST_ENCRYPTION_KEY, today

DATABASE = "purser_stable_id_upgrade"


@pytest.fixture
def scratch(database_url: str) -> Iterator[tuple[Config, sa.Engine]]:
    os.environ["PURSER_ENCRYPTION_KEY"] = TEST_ENCRYPTION_KEY
    config.get_settings.cache_clear()
    admin = sa.create_engine(database_url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.execute(sa.text(f"DROP DATABASE IF EXISTS {DATABASE} WITH (FORCE)"))
        connection.execute(sa.text(f"CREATE DATABASE {DATABASE}"))
    admin.dispose()
    url = database_url.rsplit("/", 1)[0] + f"/{DATABASE}"
    path = Path(__file__).resolve().parents[1]
    alembic = Config(str(path / "alembic.ini"))
    alembic.set_main_option("script_location", str(path / "migrations"))
    alembic.set_main_option("sqlalchemy.url", url)
    engine = sa.create_engine(url)
    command.upgrade(alembic, "0109")
    try:
        yield alembic, engine
    finally:
        engine.dispose()
        config.get_settings.cache_clear()


def test_upgrade_maps_former_replacements_and_preserves_guard(
    scratch: tuple[Config, sa.Engine],
) -> None:
    alembic, engine = scratch
    with engine.begin() as conn:
        cash = conn.execute(
            sa.text("""
            INSERT INTO accounts (name, type, path)
            VALUES ('Example deposit account', 'checking', 'assets.example') RETURNING id
        """)
        ).scalar_one()
        category = conn.execute(
            sa.text("""
            INSERT INTO accounts (name, type, path, is_virtual)
            VALUES ('Example category', 'category_expense', 'expenses.example', true) RETURNING id
        """)
        ).scalar_one()

        def row(previous: UUID | None, amount: str) -> UUID:
            made = conn.execute(
                sa.text("""
                INSERT INTO transactions (date, status, origin, reverses_id)
                VALUES (:date, 'posted', 'import', :previous) RETURNING id
            """),
                {"date": today(), "previous": previous},
            ).scalar_one()
            conn.execute(
                sa.text("""
                INSERT INTO postings (transaction_id, account_id, amount, currency)
                VALUES (:row, :cash, CAST(:amount AS numeric), 'USD'),
                       (:row, :cat, -CAST(:amount AS numeric), 'USD')
            """),
                {"row": made, "cash": cash, "amount": amount, "cat": category},
            )
            return made

        original = row(None, "-25.00")
        reversal = row(original, "25.00")
        old_id = row(reversal, "-23.00")
        newer_reversal = row(old_id, "23.00")
        current = row(newer_reversal, "-22.00")

    # Exercise the migrated IDs via today's ledger service and account schema.
    command.upgrade(alembic, "head")
    with Session(engine) as session:
        rows = session.scalars(sa.select(Transaction)).all()
        assert {row.stable_id for row in rows} == {original}
        assert transaction_identity.resolve(session, original) == current
        assert transaction_identity.resolve(session, old_id) == current
        assert transaction_identity.resolve(session, newer_reversal) == current
        user = User(email="upgrade@example.com")
        session.add(user)
        session.flush()
        _, token_hash = security.generate_token()
        caller = ApiToken(
            user_id=user.id, name="Upgrade check", token_hash=token_hash, scopes=["write"]
        )
        session.add(caller)
        session.flush()
        latest = transaction_identity.write(
            session,
            old_id,
            lambda exact: ledger.update_transaction(
                session, tx_id=exact, token=caller, description="Example revision after upgrade"
            ),
        )
        assert latest.id != current and latest.stable_id == original
        assert transaction_identity.resolve(session, old_id) == latest.id
        session.rollback()
        with pytest.raises(sa.exc.DBAPIError, match="posted transactions are immutable"):
            session.execute(
                sa.text("UPDATE transactions SET stable_id = id WHERE id = :id"), {"id": current}
            )

    command.downgrade(alembic, "0109")
    with engine.connect() as connection:
        assert connection.scalar(sa.text("SELECT count(*) FROM transactions")) == 5
        assert "stable_id" not in {
            column["name"] for column in sa.inspect(connection).get_columns("transactions")
        }


def test_upgrade_uses_only_surviving_unmatch_evidence(scratch: tuple[Config, sa.Engine]) -> None:
    alembic, engine = scratch
    with engine.begin() as connection:

        def row(status: str) -> UUID:
            return connection.execute(
                sa.text(
                    "INSERT INTO transactions (date, status, origin) "
                    "VALUES (:date, :status, 'system') RETURNING id"
                ),
                {"date": today(), "status": status},
            ).scalar_one()

        bank = row("posted")
        original = row("void")
        without_record = row("void")
        reopened = row("expected")
        unproven = row("expected")
        connection.execute(
            sa.text("UPDATE transactions SET superseded_by = :bank WHERE id IN (:a, :b)"),
            {"bank": bank, "a": original, "b": without_record},
        )
        match = connection.execute(
            sa.text(
                "INSERT INTO matches (expected_id, posted_id, score, state) "
                "VALUES (:e, :p, 1, 'rejected') RETURNING id"
            ),
            {"e": original, "p": bank},
        ).scalar_one()
        connection.execute(
            sa.text(
                "INSERT INTO audit_log (action, entity_type, entity_id, replacement_id) "
                "VALUES ('match.unmatch', 'match', :match, :reopened)"
            ),
            {"match": match, "reopened": reopened},
        )

    command.upgrade(alembic, "head")
    with Session(engine) as session:
        assert session.get(Transaction, reopened).stable_id == original
        assert transaction_identity.resolve(session, original) == reopened
        assert session.get(Transaction, unproven).stable_id == unproven
        assert transaction_identity.resolve(session, without_record) == bank
