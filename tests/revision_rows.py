"""Exact-row assertions for tests of ledger history and internal joins."""

from typing import Any
from uuid import UUID

from purser import transaction_identity
from purser.api.transactions import _detail
from purser.db import get_sessionmaker
from purser.models import Transaction


def exact_revision(tx_id: str | UUID) -> dict[str, Any]:
    """Read a ledger revision without resolving it to the current transaction."""
    row_id = UUID(str(tx_id))
    with get_sessionmaker()() as session:
        row = session.get(Transaction, row_id)
        assert row is not None, tx_id
        detail = _detail(session, row_id).model_dump(mode="json")
        target = session.get(Transaction, row.superseded_by) if row.superseded_by else None
        return {
            **detail,
            "id": str(row.id),
            "reverses_id": str(row.reverses_id) if row.reverses_id else None,
            "superseded_by": str(row.superseded_by) if row.superseded_by else None,
            "superseded_by_transaction_id": str(target.stable_id) if target else None,
        }


def live_revision_id(tx_id: str | UUID, *, role: transaction_identity.Role = "transaction") -> str:
    """Translate a public ID for a test that is about an exact database join."""
    with get_sessionmaker()() as session:
        return str(transaction_identity.resolve(session, UUID(str(tx_id)), role=role))


def public_id(tx_id: str | UUID) -> str:
    """Identity carried by one exact revision."""
    with get_sessionmaker()() as session:
        row = session.get(Transaction, UUID(str(tx_id)))
        assert row is not None, tx_id
        return str(row.stable_id)
