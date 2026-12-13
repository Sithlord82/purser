"""Schedule payment lines from loan terms (#1292, decision 301)."""

import sqlalchemy as sa
from alembic import op

revision = "0118"
down_revision = "0121"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "schedule_lines",
        sa.Column("from_loan_terms", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("schedule_lines", "from_loan_terms")
