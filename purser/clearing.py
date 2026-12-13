"""Read the bank evidence on each side of a register row (#1247, #1248)."""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import ColumnElement, and_, or_, select
from sqlalchemy.orm import Session, aliased, load_only, selectinload

from purser import hand_entries, lineage, voids
from purser.db import id_in
from purser.models import (
    Account,
    AccountReconciliation,
    BrokerageTrueUp,
    Event,
    Posting,
    RawFetch,
    Transaction,
)

ClearingStatus = Literal["cleared", "pending", "not_cleared"]
SideKey = tuple[uuid.UUID, uuid.UUID]
COUNTED = ("posted", "pending")

# These queries do not need descriptions, notes or payees. The long-history
# read also leaves obvious posted feed rows in SQL.
_POSTINGS = (
    selectinload(Transaction.postings)
    .load_only(Posting.id, Posting.transaction_id, Posting.account_id, Posting.amount)
    .selectinload(Posting.account)
)
_LEDGER_FIELDS = load_only(
    Transaction.id,
    Transaction.status,
    Transaction.date,
    Transaction.origin,
    Transaction.source_fetch_id,
    Transaction.content_hash,
    Transaction.created_at,
    Transaction.entered_on,
    Transaction.schedule_id,
    Transaction.split_account_id,
    Transaction.superseded_by,
)


@dataclass(frozen=True)
class ClearingMark:
    status: ClearingStatus
    date: date


@dataclass(frozen=True)
class Side:
    mark: ClearingMark
    amount: Decimal

    def in_not_cleared(self, basis: str) -> bool:
        return self.mark.status == "not_cleared" or (
            self.mark.status == "pending" and basis == "posted_only"
        )


def synced_account(account: Account) -> bool:
    from purser.feed.drift import checked_type

    return (
        not account.is_virtual
        and account.closed_at is None
        and account.connection_id is not None
        and account.external_id is not None
        and checked_type(account.type, feed_balance_is_cash=account.feed_balance_is_cash)
    )


def _real_ids(row: Transaction) -> set[uuid.UUID]:
    return {p.account_id for p in row.postings if not p.account.is_virtual}


def _file_origin(origin: str, source_fetch_id: uuid.UUID | None) -> bool:
    # A correction can move the hash, so the original need not still hold it.
    return origin == "import" and source_fetch_id is None


def file_history_ids(session: Session, ids: Collection[uuid.UUID]) -> set[uuid.UUID]:
    """Find register rows whose first revision was imported from a file."""
    roots = lineage.correction_roots(session, ids)
    if not roots:
        return set()
    file_roots = {
        row_id
        for row_id, origin, source_fetch_id in session.execute(
            select(Transaction.id, Transaction.origin, Transaction.source_fetch_id).where(
                id_in(Transaction.id, set(roots.values()))
            )
        )
        if _file_origin(origin, source_fetch_id)
    }
    return {row_id for row_id, root in roots.items() if root in file_roots}


def _rows(session: Session, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, Transaction]:
    if not ids:
        return {}
    return {
        row.id: row
        for row in session.scalars(
            select(Transaction).where(id_in(Transaction.id, ids)).options(_LEDGER_FIELDS, _POSTINGS)
        )
    }


def locally_posted_clause() -> ColumnElement[bool]:
    """A local Post writes the posted event after the bank row's creation.

    Imported posted rows write it in their creation transaction. Events
    survive audit retention, including the Post of an imported pending.
    """
    return (
        select(Event.id)
        .where(
            Event.entity_type == "transaction",
            Event.entity_id == Transaction.id,
            Event.type == "transaction.posted",
            Event.at > Transaction.created_at,
        )
        .exists()
    )


def _inherited_fetch() -> ColumnElement[bool]:
    """Resurrection moves the identity and carries the same source fetch."""
    original = aliased(Transaction)
    return (
        select(original.id)
        .where(
            original.superseded_by == Transaction.id,
            original.status == "void",
            original.source_fetch_id == Transaction.source_fetch_id,
        )
        .exists()
    )


def _posted_sightings(
    session: Session, rows: list[tuple[Transaction, str | None]]
) -> dict[uuid.UUID, date]:
    """The date the bank first posted each locally posted pending.

    Use recorded transfer evidence first. For the remaining ledger rows,
    the archive keeps the bank's actual status when import skips a duplicate.
    """
    from purser.feed import envelope, providers

    if not rows:
        return {}
    posted = {
        receipt_id: date.fromisoformat(payload["date"])
        for receipt_id, payload in session.execute(
            select(Event.entity_id, Event.payload).where(
                Event.type == "transfer.bank_posted",
                id_in(Event.entity_id, {row.id for row, _ in rows}),
            )
        )
    }
    hashes = {
        identity: row
        for row, identity in rows
        if row.id not in posted and row.source_fetch_id is not None and identity is not None
    }
    if not hashes:
        return posted
    origin_ids = {row.source_fetch_id for row in hashes.values() if row.source_fetch_id is not None}
    origins = {
        raw_id: (connection, at)
        for raw_id, connection, at in session.execute(
            select(RawFetch.id, RawFetch.connection_id, RawFetch.fetched_at).where(
                id_in(RawFetch.id, origin_ids)
            )
        )
    }
    by_connection: dict[uuid.UUID, dict[str, Transaction]] = {}
    for identity, row in hashes.items():
        origin = origins.get(row.source_fetch_id) if row.source_fetch_id is not None else None
        if origin is not None and (connection_id := origin[0]) is not None:
            by_connection.setdefault(connection_id, {})[identity] = row
    for connection_id, wanted in by_connection.items():
        earliest = min(
            origins[row.source_fetch_id][1] for row in wanted.values() if row.source_fetch_id
        )
        fetches = session.scalars(
            select(RawFetch)
            .where(
                RawFetch.connection_id == connection_id,
                RawFetch.fetched_at >= earliest,
            )
            .order_by(RawFetch.fetched_at, RawFetch.id)
            .execution_options(yield_per=4)
        )
        try:
            for fetch in fetches:
                provider = providers.of_fetch(fetch)
                for account in envelope.load(fetch).get("accounts") or []:
                    if not isinstance(account, dict) or not account.get("transactions"):
                        continue
                    for bank_row, identity in zip(
                        account["transactions"], provider.row_identities(account), strict=True
                    ):
                        source_row = wanted.get(identity)
                        if (
                            source_row is not None
                            and source_row.source_fetch_id is not None
                            and fetch.fetched_at >= origins[source_row.source_fetch_id][1]
                            and not bank_row.get("pending")
                        ):
                            posted[source_row.id] = envelope.row_time(bank_row).date()
                            del wanted[identity]
                if not wanted:
                    break
        finally:
            fetches.close()
    return posted


def _rows_with_inherited_fetch(session: Session, rows: list[Transaction]) -> set[uuid.UUID]:
    source_ids = {row.id for row in rows if row.source_fetch_id is not None}
    if not source_ids:
        return set()
    return set(
        session.scalars(
            select(Transaction.id).where(id_in(Transaction.id, source_ids), _inherited_fetch())
        )
    )


def bank_marks(session: Session, rows: list[Transaction]) -> dict[SideKey, ClearingMark]:
    """Read the closest bank sighting of each side, including linked originals."""
    marks, _ = _bank_evidence(session, rows)
    return marks


def _bank_evidence(
    session: Session, rows: list[Transaction]
) -> tuple[dict[SideKey, ClearingMark], set[SideKey]]:
    """Read bank marks and sides whose history begins in a file import."""
    from purser import transfers

    multi = {row.id: _real_ids(row) for row in rows}
    transfers_by_id = {
        row.id: row for row in rows if len(multi[row.id]) > 1 and row.split_account_id is None
    }
    inherited = _rows_with_inherited_fetch(session, rows)
    ancestry = lineage.ancestry(
        session,
        [
            row.id
            for row in rows
            if not row.source_fetch_id or row.id in transfers_by_id or row.id in inherited
        ],
    )
    owners: dict[uuid.UUID, list[uuid.UUID]] = {}
    for row_id in transfers_by_id:
        for ancestor in [row_id, *ancestry.get(row_id, [])]:
            owners.setdefault(ancestor, []).append(row_id)
    children = (
        list(
            session.scalars(
                select(Transaction)
                .where(
                    id_in(Transaction.superseded_by, owners.keys()),
                    Transaction.status == "void",
                    transfers.linked_original_clause(),
                )
                .options(_LEDGER_FIELDS, _POSTINGS)
            )
        )
        if owners
        else []
    )
    parent_statuses = transfers.linked_original_statuses(session, owners.keys()) if children else {}
    inherited_children = _rows_with_inherited_fetch(session, children)
    child_ancestry = lineage.ancestry(
        session,
        [row.id for row in children if not row.source_fetch_id or row.id in inherited_children],
    )
    ancestry.update(child_ancestry)
    ancestor_ids = {item for chain in ancestry.values() for item in chain}
    ancestors = _rows(session, ancestor_ids)

    def is_file_history(row: Transaction) -> bool:
        chain = ancestry.get(row.id)
        original = ancestors.get(chain[-1], row) if chain else row
        return _file_origin(original.origin, original.source_fetch_id)

    file_sides = {
        (row.id, account_id) for row in rows if is_file_history(row) for account_id in multi[row.id]
    }
    bank_rows = {
        row.id: row for row in [*rows, *children, *ancestors.values()] if row.source_fetch_id
    }
    converted = [
        row
        for row in bank_rows.values()
        if row.split_account_id is None and len(_real_ids(row)) > 1
    ]
    converted_sides = (
        transfers._own_sides(session, converted, {row.id: _real_ids(row) for row in converted})
        if converted
        else {}
    )
    locally_posted = (
        set(
            session.scalars(
                select(Transaction.id).where(
                    id_in(Transaction.id, bank_rows.keys()), locally_posted_clause()
                )
            )
        )
        if bank_rows
        else set()
    )

    def sighting(row: Transaction) -> tuple[Transaction, str | None] | None:
        sources = [
            bank_rows[row_id]
            for row_id in [row.id, *ancestry.get(row.id, [])]
            if row_id in bank_rows
        ]
        if not sources:
            return None
        fetch_id = sources[0].source_fetch_id
        same_fetch = [source for source in sources if source.source_fetch_id == fetch_id]
        identity = next((source.content_hash for source in same_fetch if source.content_hash), None)
        return same_fetch[-1], identity

    sightings = {
        row.id: found for row in [*rows, *children] if (found := sighting(row)) is not None
    }
    posted_dates = _posted_sightings(
        session, [found for found in sightings.values() if found[0].id in locally_posted]
    )

    def evidence(row: Transaction, status: str) -> dict[uuid.UUID, ClearingMark]:
        found = sightings.get(row.id)
        if found is None:
            return {}
        source, _ = found
        bank_status = source.status if source.status in COUNTED else status
        bank_date = source.date
        if source.id in locally_posted:
            bank_status = "posted" if source.id in posted_dates else "pending"
            bank_date = posted_dates.get(source.id, bank_date)
        real_ids = _real_ids(source)
        if source.split_account_id is not None:
            own = {source.split_account_id}
        else:
            own = converted_sides.get(source.id, real_ids if len(real_ids) == 1 else set())
        mark = ClearingMark("pending" if bank_status == "pending" else "cleared", bank_date)
        return dict.fromkeys(own, mark)

    marks = {
        (row.id, account_id): mark
        for row in rows
        for account_id, mark in evidence(row, row.status).items()
    }
    for child in children:
        assert child.superseded_by is not None
        for head in owners[child.superseded_by]:
            if is_file_history(child):
                file_sides.update((head, account_id) for account_id in _real_ids(child))
            for account_id, mark in evidence(
                child, parent_statuses.get(str(child.id), transfers_by_id[head].status)
            ).items():
                key = (head, account_id)
                if key not in marks or mark.status == "cleared":
                    marks[key] = mark
    return marks, file_sides


def classify(
    session: Session,
    rows: list[Transaction],
    today: date,
    *,
    coverage: dict[uuid.UUID, date | None] | None = None,
) -> dict[SideKey, Side]:
    """Classify listed sides once for the register, the filter and the sum."""
    from purser import merges
    from purser.ledger.accounts import BALANCE_ADJUSTMENTS_PATH, OPENING_PATH, is_securities_trade

    starts = dict(coverage) if coverage is not None else {}
    eligible: dict[SideKey, Decimal] = {}
    dated: dict[uuid.UUID, Transaction] = {}
    for row in rows:
        if row.date > today or row.superseded_by is not None:
            continue
        if row.status not in COUNTED and not hand_entries.is_hand_entry(row):
            continue
        if any(p.account.path in (OPENING_PATH, BALANCE_ADJUSTMENTS_PATH) for p in row.postings):
            continue
        for posting in row.postings:
            account = posting.account
            if not synced_account(account):
                continue
            if account.id not in starts:
                starts[account.id] = merges.coverage(session, account).start
            start = starts[account.id]
            if start is not None and row.date < start:
                continue
            key = (row.id, account.id)
            eligible[key] = eligible.get(key, Decimal(0)) + (
                posting.amount if row.status in COUNTED else Decimal(0)
            )
            dated[row.id] = row
    if not dated:
        return {}

    voided = voids.voided_ids(session, dated.keys())
    superseded = set(
        session.scalars(
            select(Transaction.reverses_id).where(id_in(Transaction.reverses_id, dated.keys()))
        )
    )
    # A reconciliation adjustment stays a bookkeeping row after recategorization.
    corrections = lineage.correction_ancestry(
        session, [row.id for row in dated.values() if not row.source_fetch_id]
    )
    roots = {row_id: chain[-1] if chain else row_id for row_id, chain in corrections.items()}
    adjustments = (
        set(
            session.scalars(
                select(AccountReconciliation.adjustment_tx_id)
                .where(id_in(AccountReconciliation.adjustment_tx_id, set(roots.values())))
                .union_all(
                    select(BrokerageTrueUp.transaction_id).where(
                        id_in(BrokerageTrueUp.transaction_id, set(roots.values()))
                    )
                )
            )
        )
        if roots
        else set()
    )
    sources = [
        row
        for row in dated.values()
        if row.id not in voided
        and row.id not in superseded
        and roots.get(row.id) not in adjustments
    ]
    marks, file_sides = _bank_evidence(session, sources)
    unbacked = {
        row.id: ClearingMark("not_cleared", hand_entries.entered_on(row))
        for row in sources
        # A trade's own cash books the proceeds on a sweep feed that may
        # never send a sale receipt. Keep any bank marks a linked trade has.
        if not is_securities_trade(row.postings)
    }
    sides = {}
    for key, amount in eligible.items():
        mark = marks.get(key)
        if mark is None and key not in file_sides:
            mark = unbacked.get(key[0])
        if mark is not None:
            sides[key] = Side(mark, amount)
    return sides


def balance_sides(
    session: Session,
    accounts: list[Account],
    today: date,
) -> dict[SideKey, Side]:
    """Only sides that could explain part of the comparison, including bank pendings."""
    from purser import merges

    if not accounts:
        return {}
    starts = {account.id: merges.coverage(session, account).start for account in accounts}
    by_start: dict[date | None, set[uuid.UUID]] = {}
    for account_id, start in starts.items():
        by_start.setdefault(start, set()).add(account_id)
    by_account = or_(
        *[
            id_in(Posting.account_id, ids)
            if start is None
            else and_(id_in(Posting.account_id, ids), Transaction.date >= start)
            for start, ids in by_start.items()
        ]
    )
    other = aliased(Posting)
    other_real_account = (
        select(other.id)
        .join(Account, Account.id == other.account_id)
        .where(
            other.transaction_id == Transaction.id,
            other.account_id != Posting.account_id,
            Account.is_virtual.is_(False),
        )
        .correlate(Transaction, Posting)
        .exists()
    )
    known_posted_bank_side = and_(
        Transaction.status == "posted",
        Transaction.source_fetch_id.is_not(None),
        or_(
            Transaction.split_account_id.is_not_distinct_from(Posting.account_id),
            ~other_real_account,
        ),
        ~locally_posted_clause(),
        ~_inherited_fetch(),
    )
    candidates = (
        select(Posting.transaction_id)
        .join(Transaction, Transaction.id == Posting.transaction_id)
        .where(by_account, Transaction.date <= today, ~known_posted_bank_side)
    )
    rows = list(
        session.scalars(
            select(Transaction)
            .where(
                Transaction.id.in_(candidates),
                Transaction.superseded_by.is_(None),
                or_(Transaction.status.in_(COUNTED), hand_entries.hand_entry_clause()),
                lineage.chain_head_clause(),
            )
            .options(_LEDGER_FIELDS, _POSTINGS)
        )
    )
    return {
        key: side
        for key, side in classify(session, rows, today, coverage=starts).items()
        if key[1] in starts and side.mark.status != "cleared"
    }


def from_perspective(
    row: Transaction, account_id: uuid.UUID | None, marks: dict[SideKey, Side]
) -> ClearingMark | None:
    """Use the same side as the flat register row, including in all-account reads."""
    from purser import transfers

    if account_id is None:
        if row.split_account_id is not None:
            account_id = row.split_account_id
        else:
            real = [p for p in row.postings if not p.account.is_virtual]
            if len(real) == 1 or transfers.is_transfer(row):
                account_id = min(real, key=lambda p: p.amount).account_id
    if account_id is None:
        return None
    side = marks.get((row.id, account_id))
    return side.mark if side is not None else None
