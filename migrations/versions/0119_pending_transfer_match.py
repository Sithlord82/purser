"""Keep a matched transfer's pending status for undo (#1297)."""

from alembic import op

revision = "0119"
down_revision = "0118"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE matches ADD COLUMN restore_expected_status TEXT")


def downgrade() -> None:
    op.execute("ALTER TABLE matches DROP COLUMN restore_expected_status")
