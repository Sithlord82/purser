"""Book existing due schedule occurrences and hand entries (#1251)."""

from collections.abc import Sequence

from alembic import op
from sqlalchemy import text
from sqlalchemy.orm import Session

from purser import audit, balances
from purser.config import get_settings

revision: str = "0111"
down_revision: str | None = "0110"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with Session(bind=op.get_bind()) as session:
        today = session.execute(
            text("""
                SELECT (now() AT TIME ZONE COALESCE(
                    (SELECT value #>> '{}' FROM app_settings WHERE key = 'timezone'),
                    :default_zone
                ))::date
            """),
            {"default_zone": get_settings().timezone},
        ).scalar_one()
        booked = session.execute(
            text("""
                UPDATE transactions t SET status = 'pending'
                 WHERE t.status = 'expected' AND t.superseded_by IS NULL
                   AND t.date <= :today
                   AND (t.schedule_id IS NOT NULL OR t.origin IN ('human', 'agent'))
                   AND (SELECT count(DISTINCT p.account_id)
                          FROM postings p JOIN accounts a ON a.id = p.account_id
                         WHERE p.transaction_id = t.id AND NOT a.is_virtual) = 1
                 RETURNING t.date, t.schedule_id
            """),
            {"today": today},
        ).all()
        if booked:
            first = min(row.date for row in booked)
            balances.mark_dirty(session, first)
            session.execute(text("DELETE FROM net_worth_daily WHERE as_of >= :d"), {"d": first})
            audit.record(
                session,
                actor_token_id=None,
                action="transactions.due",
                entity_type="system",
                after={
                    "first_date": first.isoformat(),
                    "hand_entries": sum(row.schedule_id is None for row in booked),
                    "occurrences": sum(row.schedule_id is not None for row in booked),
                },
            )
            balances.recompute_running(session)
        session.flush()


def downgrade() -> None:
    """This data migration does not undo entries already recorded as pending."""
