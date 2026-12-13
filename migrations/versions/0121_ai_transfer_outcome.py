"""Record an AI transfer answer without changing the transaction."""

from collections.abc import Sequence

from alembic import op

revision: str = "0121"
down_revision: str | None = "0117"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CHECK = "ai_category_asks_outcome_check"
_TABLE = "ai_category_asks"
_PREVIOUS = "'applied', 'unchanged', 'below_confidence', 'no_answer', 'refused'"


def upgrade() -> None:
    op.drop_constraint(_CHECK, _TABLE, type_="check")
    op.create_check_constraint(_CHECK, _TABLE, f"outcome IN ({_PREVIOUS}, 'transfer')")


def downgrade() -> None:
    op.execute("UPDATE ai_category_asks SET outcome = 'refused' WHERE outcome = 'transfer'")
    op.drop_constraint(_CHECK, _TABLE, type_="check")
    op.create_check_constraint(_CHECK, _TABLE, f"outcome IN ({_PREVIOUS})")
