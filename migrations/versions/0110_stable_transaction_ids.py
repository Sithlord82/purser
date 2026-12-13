"""Store public transaction identity alongside exact ledger revisions (#1246)."""

from collections.abc import Sequence
from itertools import batched
from uuid import UUID

import sqlalchemy as sa
from alembic import op
from cryptography.fernet import InvalidToken
from sqlalchemy.dialects.postgresql import BYTEA, JSONB

from purser import crypto, lineage
from purser.models import AuditLog, Event, Match, Transaction

revision: str = "0110"
down_revision: str | None = "0109"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _roots(parents: dict[UUID, UUID], ids: list[UUID]) -> dict[UUID, UUID]:
    """Resolve the graph in linear time, even when a chain exceeds the read cap."""
    roots: dict[UUID, UUID] = {}
    for row_id in ids:
        path: set[UUID] = set()
        root = row_id
        while root in parents and root not in roots:
            if root in path:
                raise ValueError("cycle in transaction identity backfill")
            path.add(root)
            root = parents[root]
        root = roots.get(root, root)
        roots[row_id] = root
        for member in path:
            roots[member] = root
    return roots


def _backfill(bind: sa.Connection) -> None:
    rows = bind.execute(sa.select(Transaction.id, Transaction.reverses_id)).all()
    parents = {row_id: prior for row_id, prior in rows if prior is not None}
    # Determine reversal roles solely from the surviving correction links.
    # A root starts on the real row's side of the reversal/replacement pair.
    roles = {row_id: False for row_id, prior in rows if prior is None}
    for row_id in parents:
        path: dict[UUID, None] = {}
        pending = row_id
        while pending not in roles:
            if pending in path:
                raise ValueError("cycle in transaction correction history")
            path[pending] = None
            pending = parents[pending]
        for child in reversed(path):
            roles[child] = not roles[pending]
            pending = child
    reopen = bind.execute(
        sa.select(AuditLog.replacement_id, Match.expected_id)
        .join(Match, Match.id == AuditLog.entity_id)
        .join(Transaction, Transaction.id == AuditLog.replacement_id)
        .where(AuditLog.action == "match.unmatch", AuditLog.entity_type == "match")
    ).all()
    reopened = {copy: prior for copy, prior in reopen if copy is not None}
    parents.update(reopened)

    # Existing bank-line successions include unlink clones and posted successors.
    # A posted successor already committed before the sweep keeps its own ID.
    sightings, _, _ = lineage._sightings()
    links = bind.execute(sightings).all()
    if links:
        # Unlink/unsplit clones carry the same source fetch, while a posted
        # successor usually comes from a separate fetch.
        evidence = {
            (prior, current)
            for prior, current in bind.execute(
                sa.text("""
                SELECT old.id, successor.id FROM transactions old
                JOIN transactions successor ON successor.id = old.superseded_by
                WHERE old.source_fetch_id IS NOT DISTINCT FROM successor.source_fetch_id
            """)
            ).all()
        }
        evidence.update(
            bind.execute(
                sa.text("""
            SELECT a.entity_id, successor.id
            FROM audit_log a
            JOIN transactions old ON old.id = a.entity_id
            JOIN transactions successor ON successor.id = old.superseded_by
            WHERE a.at = successor.created_at
              AND a.action IN ('transaction.void', 'transaction.void_posted', 'transaction.restore')
            UNION
            SELECT old.id, successor.id
            FROM transactions old
            JOIN transactions successor ON successor.id = old.superseded_by
            JOIN audit_log a ON a.entity_id = successor.superseded_by
            WHERE old.content_hash IS NULL AND a.at = successor.created_at
              AND a.action = 'transfer.absorb'
        """)
            ).all()
        )
        for prior, current in links:
            if (prior, current) in evidence and current not in parents:
                parents[current] = prior

    # The event identifies the exact outgoing revision even if later
    # corrections or an unlink moved its original supersession.
    originals = {row_id for row_id, _ in rows}
    for transfer, encrypted in bind.execute(
        sa.select(Event.entity_id, sa.type_coerce(Event.payload, BYTEA))
        .where(Event.type.in_(("transfer.confirmed", "transfer.auto_linked")))
        .order_by(Event.at, Event.id)
    ):
        if transfer not in originals or transfer in parents:
            continue
        try:
            raw = crypto.decrypt_json(bytes(encrypted)).get("outgoing_id")
            outgoing = UUID(raw) if isinstance(raw, str) else None
        except (InvalidToken, ValueError):
            continue
        if outgoing in originals and outgoing != transfer:
            assert outgoing is not None
            parents[transfer] = outgoing

    roots = _roots(parents, [row_id for row_id, _ in rows])
    bind.execute(sa.text("ALTER TABLE transactions DISABLE TRIGGER transactions_posted_immutable"))
    bind.execute(sa.text("UPDATE transactions SET stable_id = id"))
    updates = (
        {"row": row_id, "root": root, "reopened": reopened.get(row_id), "reversal": roles[row_id]}
        for row_id, root in roots.items()
        if row_id != root or row_id in reopened
    )
    change = sa.text("""
        UPDATE transactions SET stable_id = patch.root, reopened_from_id = patch.reopened,
                                is_reversal = patch.reversal
        FROM unnest(CAST(:rows AS uuid[]), CAST(:roots AS uuid[]), CAST(:reopened AS uuid[]),
                    CAST(:reversals AS boolean[])) AS patch(id, root, reopened, reversal)
        WHERE transactions.id = patch.id
    """)
    for batch in batched(updates, 4000):
        bind.execute(
            change,
            {
                "rows": [item["row"] for item in batch],
                "roots": [item["root"] for item in batch],
                "reopened": [item["reopened"] for item in batch],
                "reversals": [item["reversal"] for item in batch],
            },
        )
    bind.execute(sa.text("ALTER TABLE transactions ENABLE TRIGGER transactions_posted_immutable"))


def upgrade() -> None:
    op.add_column("transactions", sa.Column("stable_id", sa.Uuid()))
    op.add_column(
        "transactions",
        sa.Column("is_reversal", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("transactions", sa.Column("reopened_from_id", sa.Uuid()))
    op.add_column("events", sa.Column("transaction_refs", JSONB()))
    _backfill(op.get_bind())
    op.alter_column("transactions", "stable_id", nullable=False)
    op.create_index("transactions_stable_id", "transactions", ["stable_id"])
    op.create_index(
        "transactions_reopened_from",
        "transactions",
        ["reopened_from_id"],
        postgresql_where=sa.text("reopened_from_id IS NOT NULL"),
    )
    op.execute("""
        CREATE FUNCTION transactions_seed_stable_id() RETURNS trigger AS $$
        BEGIN
            NEW.stable_id := COALESCE(NEW.stable_id, NEW.id);
            RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER transactions_seed_stable_id BEFORE INSERT ON transactions
        FOR EACH ROW EXECUTE FUNCTION transactions_seed_stable_id()
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER transactions_seed_stable_id ON transactions")
    op.execute("DROP FUNCTION transactions_seed_stable_id()")
    op.drop_column("events", "transaction_refs")
    op.drop_column("transactions", "reopened_from_id")
    op.drop_column("transactions", "is_reversal")
    op.drop_column("transactions", "stable_id")
