"""Record the category line that takes a split's amount difference (#1259)."""

import sqlalchemy as sa
from alembic import op

revision: str = "0112"
down_revision: str = "0113"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 0111 promotes due entries in the same upgrade transaction. Flush
    # its deferred ledger checks before altering the transactions table.
    op.execute("SET CONSTRAINTS ALL IMMEDIATE")
    op.execute("SET CONSTRAINTS ALL DEFERRED")
    op.add_column("transactions", sa.Column("split_line_date", sa.Date()))
    for table in ("postings", "schedule_lines"):
        op.add_column(
            table,
            sa.Column("takes_difference", sa.Boolean(), nullable=False, server_default=sa.false()),
        )


def downgrade() -> None:
    op.drop_column("transactions", "split_line_date")
    for table in ("schedule_lines", "postings"):
        op.drop_column(table, "takes_difference")
