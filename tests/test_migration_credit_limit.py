"""A forward upgrade clears card floors and keeps cash floors (#1260)."""

from decimal import Decimal
from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config

from purser import crypto
from tests.conftest import TEST_ENCRYPTION_KEY


def test_upgrade_clears_and_audits_card_minimum(database_url, monkeypatch):
    from purser.config import get_settings

    monkeypatch.setenv("PURSER_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY)
    get_settings.cache_clear()
    admin = sa.create_engine(database_url, isolation_level="AUTOCOMMIT")
    with admin.begin() as conn:
        conn.execute(sa.text("CREATE DATABASE purser_upgrade_credit_limit"))
    admin.dispose()

    url = database_url.rsplit("/", 1)[0] + "/purser_upgrade_credit_limit"
    root = Path(__file__).resolve().parents[1]
    cfg = Config(str(root / "alembic.ini"))
    cfg.set_main_option("script_location", str(root / "migrations"))
    cfg.set_main_option("sqlalchemy.url", url)
    engine = sa.create_engine(url)
    try:
        command.upgrade(cfg, "0111")
        with engine.begin() as conn:
            conn.execute(
                sa.text("""
                INSERT INTO accounts (name, type, path, min_balance)
                VALUES ('Example Card', 'credit_card', 'liabilities.card', -500),
                       ('Example Checking', 'checking', 'assets.checking', 500)
            """)
            )
        command.upgrade(cfg, "0113")
        with engine.connect() as conn:
            rows = conn.execute(
                sa.text("""
                SELECT type, min_balance, credit_limit FROM accounts
                WHERE path IN ('assets.checking', 'liabilities.card') ORDER BY path
            """)
            ).all()
            assert rows == [("checking", Decimal("500"), None), ("credit_card", None, None)]
            (data, actor, account_ids, entity_id) = conn.execute(
                sa.text("""
                SELECT before_after_enc, actor_kind, account_ids, entity_id
                FROM audit_log WHERE action = 'account.update'
            """)
            ).one()
            assert actor == "system" and account_ids == [entity_id]
            assert crypto.decrypt_json(data) == {
                "before": {"min_balance": "-500.0000"},
                "after": {"min_balance": None},
            }
    finally:
        engine.dispose()
        get_settings.cache_clear()
