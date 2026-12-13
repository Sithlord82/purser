"""Replace card minimums with an optional credit limit (#1260, decision 249)."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from purser import crypto

revision: str = "0113"
down_revision: str | None = "0111"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    crypto.ensure_key()
    op.add_column("accounts", sa.Column("credit_limit", sa.Numeric(20, 4)))
    bind = op.get_bind()
    cleared = bind.execute(
        sa.text("""
        UPDATE accounts AS account
        SET min_balance = NULL
        FROM accounts AS previous
        WHERE account.id = previous.id
            AND previous.type = 'credit_card' AND previous.min_balance IS NOT NULL
        RETURNING account.id, previous.min_balance
    """)
    ).all()
    for account_id, previous in cleared:
        bind.execute(
            sa.text("""
                INSERT INTO audit_log (
                    action, entity_type, entity_id, before_after_enc, detail_enc,
                    kind, actor_kind, channel, outcome, account_ids, data_types
                ) VALUES (
                    'account.update', 'account', :id, :change, :detail,
                    'change', 'system', 'system', 'changed', ARRAY[:id]::uuid[], ARRAY[]::text[]
                )
            """),
            {
                "id": account_id,
                "change": crypto.encrypt_json(
                    {
                        "before": {"min_balance": str(previous)},
                        "after": {"min_balance": None},
                    }
                ),
                "detail": crypto.encrypt_json({"identity": {"kind": "system", "name": "System"}}),
            },
        )


def downgrade() -> None:
    op.drop_column("accounts", "credit_limit")
