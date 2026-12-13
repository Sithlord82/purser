"""Apply or undo the categorization carried by an established bank-row replacement."""

import uuid
from collections.abc import Collection
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from purser import hand_entries
from purser.ledger.accounts import closed_account_path
from purser.ledger.errors import LedgerError
from purser.models import Account, ApiToken, Merge, Payee, Transaction

if TYPE_CHECKING:
    from purser.models import Match


class ClosedSplitSettlement(LedgerError):
    """Changing a split settlement would write to a closed account."""


def _source_merges(session: Session, source: Transaction) -> list[Merge]:
    from purser import lineage, merges

    if source.split_account_id is None:
        return []
    root = lineage.correction_roots(session, [source.id])[source.id]
    return list(
        {
            record.id: record for _, record in merges.live_entries(session, [root]).get(root, [])
        }.values()
    )


def has_closed_settlement(session: Session, source: Transaction) -> bool:
    ids = {record.account_id for record in _source_merges(session, source)}
    return closed_account_path(session, ids) is not None


def _require_open_split_destinations(session: Session, ids: Collection[uuid.UUID]) -> None:
    closed_path = closed_account_path(session, ids)
    if closed_path is not None:
        raise ClosedSplitSettlement(
            f"{closed_path} is closed; reopen it to release its split settlement"
        )


def require_open_reopened_entry(session: Session, entry: Transaction) -> None:
    """Reopening a replaced row writes its original real postings again."""
    _require_open_split_destinations(
        session, {p.account_id for p in entry.postings if not p.account.is_virtual}
    )


def release_source_merges(session: Session, source: Transaction) -> None:
    """An account line that did not carry releases its complete settlement."""
    from purser import merges

    records = _source_merges(session, source)
    _require_open_split_destinations(session, {record.account_id for record in records})
    for record in records:
        merges._unmerge_broken(session, record)


def take(
    session: Session,
    *,
    entry: Transaction,
    bank_row: Transaction,
    match: "Match | None" = None,
    previous_receipt: Transaction | None = None,
) -> Transaction | None:
    """Carry a linked pending, manual transaction or occurrence onto its bank row.

    Identification and status changes belong to the caller. The bank's
    original amount and date stay on the kept row. The audit records any
    earlier category and payee so the match can restore them.
    """
    from purser import audit, schedule_lines, splits
    from purser import ledger as ledger_service
    from purser.categorize import UNCATEGORIZED_PATHS
    from purser.core import ledger as core

    if match is not None and (
        match.state != "confirmed"
        or match.expected_id != entry.id
        or match.posted_id != bank_row.id
    ):
        raise splits.SplitError("a replacement applies only to the bank row its match settled")

    provenance: dict[str, Any]
    own_payee = hand_entries.payee_chosen_by_person(session, entry)
    if match is None:
        source = hand_entries.category_source(session, entry)
        if (
            entry.split_account_id is None
            and not own_payee
            and source not in (*hand_entries.PERSON_SOURCES, "ai")
        ):
            return None
        provenance = {
            "source": source or hand_entries.SOURCE_PERSON,
            "pending_id": str(entry.id),
            "reason": f"the categorization of the pending row {entry.id}",
        }
        latest = (
            schedule_lines._latest_lines_change(session, entry) if entry.split_account_id else None
        )
        if latest is not None:
            prior = (latest.before_after or {}).get("after") or {}
            if prior.get("match_id"):
                provenance.update(
                    {
                        key: value
                        for key, value in prior.items()
                        if key
                        in (
                            "source",
                            "match_id",
                            "hand_entry_id",
                            "schedule_id",
                            "occurrence_id",
                            "source_held",
                        )
                    }
                )
        token = None
        origin = core.Origin.RULE
    else:
        given = hand_entries._entry_provenance(session, entry, match)
        if given is None:
            return None
        provenance, token, origin = given
    entry_legs = hand_entries.flat_category(entry)
    if entry_legs is None:
        entry_real = splits.own_leg(entry)
        if entry_real is None or not schedule_lines.entry_lines(session, entry):
            return None
        category = None
    else:
        entry_real, entry_category = entry_legs
        category = entry_category.account
        if (category.path in UNCATEGORIZED_PATHS and entry.schedule_id is None) or (
            match is None and source not in (*hand_entries.PERSON_SOURCES, "ai")
        ):
            category = None
    if bank_row.status == "posted" and session.scalar(
        select(Transaction.id).where(Transaction.reverses_id == bank_row.id).limit(1)
    ):
        # A corrected original (a proposal decided after the categorize pass
        # corrected its row, #824 round 3): the match stays on it, and the
        # chain's current row carries the bank line and takes the category.
        from purser import lineage

        head = session.get(Transaction, lineage.current_rows(session, [bank_row.id])[bank_row.id])
        if head is None or head.id == bank_row.id:
            return None
        bank_row = head
    if bank_row.status not in ("pending", "posted") or bank_row.superseded_by is not None:
        return None
    bank_legs = hand_entries.flat_category(bank_row)
    if bank_legs is None:
        return None  # a transfer, a split, a trade's cash: not a category to move
    real, bank_category = bank_legs
    if real.account_id != entry_real.account_id or real.account.closed_at is not None:
        return None
    if category is not None and real.currency.strip() != category.currency.strip():
        return None
    kind, decided = hand_entries._category_choice(session, bank_row)
    explicit_split = entry_legs is None
    # What undoing the match gives back (decision 189): the category the row
    # carries now and the source automation recorded for it.
    previous_source = hand_entries.SOURCE_PERSON if kind == "kept" else kind
    if decided is not None and decided.action == "transaction.categorize":
        previous_source = ((decided.before_after or {}).get("after") or {}).get("source")
    previous_category = bank_category.account
    if explicit_split and match is not None and previous_receipt is not None:
        # A category chosen on the pending receipt follows it when it posts.
        # The split covered that choice, so carry it as the category Undo restores.
        prior_split = schedule_lines.split_by(session, previous_receipt, match) or {}
        if prior_split.get("previous_source") in hand_entries.PERSON_SOURCES:
            pending_choice = session.get(Account, uuid.UUID(prior_split["previous_category_id"]))
            if pending_choice is not None:
                previous_category = pending_choice
                previous_source = prior_split["previous_source"]
    provenance = {
        **provenance,
        "previous_category_id": str(previous_category.id),
        "previous_category": str(previous_category.path),
        "previous_source": previous_source,
    }
    carries_payee = match is not None or own_payee or provenance.get("match_id") is not None
    payee = entry.payee.name if carries_payee and entry.payee else None
    if hand_entries.payee_chosen_by_person(session, bank_row):
        payee = None
    prior_name = bank_row.payee.name if bank_row.payee else None
    if payee == prior_name:
        payee = None
    if payee is not None:
        provenance["previous_payee_id"] = str(bank_row.payee_id) if bank_row.payee_id else None
    if kind is not None:
        if payee is None:
            return None
        category = bank_category.account
        provenance["source"] = previous_source
    chosen = (
        None
        if kind is not None or explicit_split or match is None
        else hand_entries._pending_choice(session, bank_row)
    )
    if chosen is not None:
        # A person's choice on the pending this row posted from is theirs
        # for this row too: it wins over the entry's, and the row records it
        # as the person's, by the person.
        pending, choice = chosen
        pending_legs = hand_entries.flat_category(pending)
        assert pending_legs is not None  # hand_entries._category_choice read a category leg
        category = pending_legs[1].account
        if choice.actor_token_id is not None:
            token = session.get(ApiToken, choice.actor_token_id)
        if token is not None:
            from purser.ledger.tx_create import _actor_origin

            origin = _actor_origin(token)
        provenance = {
            "source": hand_entries.SOURCE_PERSON,
            "pending_id": str(pending.id),
            **{k: v for k, v in provenance.items() if k.endswith("_id")},
            "reason": f"the category chosen on the pending row {pending.id}",
        }
        if real.currency.strip() != category.currency.strip():
            return None
    elif kind is None and (entry.schedule_id is not None or explicit_split):
        split = schedule_lines.settle(
            session, entry=entry, bank_row=bank_row, token=token, provenance=provenance, payee=payee
        )
        if isinstance(split, Transaction):
            return split
        if isinstance(split, Account):
            category = split
    if category is None or category.path in UNCATEGORIZED_PATHS:
        if payee is None:
            return None
        category = bank_category.account
        provenance["source"] = previous_source
    if bank_category.account_id == category.id and payee is None:
        # The row already carries the person's category, by automation's
        # hand: no ledger write, but the choice is recorded as theirs (#824
        # round 4). Without this record the row's latest categorization
        # stays automation's, and a rule's apply-history would replace it.
        audit.record(
            session,
            actor_token_id=token.id if token is not None else None,
            action="transaction.categorize",
            entity_type="transaction",
            entity_id=bank_row.id,
            before={"category": category.path},
            after={"category": category.path, "provenance_only": True, **provenance},
        )
        return None
    if bank_row.status == "posted":
        specs = core.expand_flat(
            account_id=real.account_id,
            category_id=category.id,
            amount=core.quantize(Decimal(real.amount)),
            currency=real.currency.strip(),
        )
        return ledger_service.reverse_and_replace_with_specs(
            session,
            tx=bank_row,
            token=token,
            replacement_specs=specs,
            payee_name=payee,
            origin=origin,
            action="transaction.categorize",
            audit_extra={**provenance, "category": category.path},
        )
    ledger_service.lock_rows(session, [bank_row])
    before = {
        "category": bank_category.account.path,
        **({"payee": None} if payee is not None else {}),
    }
    bank_category.account = category  # relationship, not FK (expire_on_commit=False)
    if payee is not None:
        bank_row.payee = ledger_service.resolve_payee(session, payee)
    session.flush()
    audit.record(
        session,
        actor_token_id=token.id if token is not None else None,
        action="transaction.categorize",
        entity_type="transaction",
        entity_id=bank_row.id,
        before=before,
        after={
            "category": category.path,
            **({"payee": payee} if payee is not None else {}),
            **provenance,
        },
    )
    return bank_row


def undo(
    session: Session,
    *,
    match: "Match",
    actor_token_id: uuid.UUID | None,
    reopened: Transaction | None = None,
) -> Transaction | None:
    """Undoing ``match`` gives its bank row back the category it had before
    the match gave it one (decision 189, amending 177): the category the
    entry's categorization recorded (``previous_category_id``, so a rename
    or a move since does not lose it), through the
    ledger's own recategorization (a pending row in place, a posted one by
    reversal and replacement of origin ``rule``, automation's), audited
    ``transaction.categorize`` by whoever undid the match with the source
    automation had recorded (``previous_source``, else
    ``hand_entries.SOURCE_MATCH_UNDONE``), ``restored: true`` and the ``match_id``. A
    category that was already the entry's (``provenance_only``) changes
    nothing in the ledger: the audit row alone records it as automation's
    again.

    Nothing is given back when a person or an agent changed the category
    after the match (the row's latest category decision is not this match's
    entry), when the category came from a person's choice on the pending
    (source ``person``), when the categorization recorded no earlier
    category (one written before decision 189), or when the line's row is no
    longer live (voided, taken back by the bank). The caller holds the bank
    line (``matching.lock_bank_line``) before the match row, the lock order,
    so the category read here is the one written. Returns the row that
    carries the category now, or None when nothing changed in the ledger."""
    from purser import audit, lineage
    from purser import ledger as ledger_service
    from purser.core import ledger as core

    head_id = lineage.current_rows(session, [match.posted_id])[match.posted_id]
    head = session.get(Transaction, head_id)
    from purser import merges, schedule_lines

    if head is None:
        return None
    if head.status == "void" and reopened is not None and reopened.split_account_id is not None:
        held_source_lines = schedule_lines.source_held_for_match(session, head, match)
        if held_source_lines:
            clearing = ledger_service.split_clearing_account(session)
            token = session.get(ApiToken, actor_token_id) if actor_token_id is not None else None
            moves = [
                (
                    clearing.id,
                    uuid.UUID(line["account_id"]),
                    -Decimal(line["amount"]),
                    line["memo"],
                )
                for line in held_source_lines
            ]
            _require_open_split_destinations(session, {target for _, target, _, _ in moves})
            merges._repoint_split(
                session,
                head=reopened,
                moves=moves,
                token=token,
                action="merge.restore_split_entries",
                audit_extra={"match_id": str(match.id)},
            )
    if head.status not in ("pending", "posted") or head.superseded_by is not None:
        return None
    schedule_lines.withdraw_card(session, head=head, match=match, actor_token_id=actor_token_id)
    if head.split_account_id is not None:
        # A schedule's split takes its own way back (decision 189).
        return schedule_lines.give_back(
            session, head=head, match=match, actor_token_id=actor_token_id, reopened=reopened
        )
    _kind, decided = hand_entries._category_choice(session, head)
    if decided is None or decided.action != "transaction.categorize":
        return None
    given = (decided.before_after or {}).get("after") or {}
    if (
        given.get("match_id") != str(match.id)
        or (
            given.get("source") not in hand_entries.ENTRY_SOURCES
            and "previous_payee_id" not in given
        )
        or "previous_category_id" not in given
    ):
        return None
    legs = hand_entries.flat_category(head)
    if legs is None:
        return None
    real, current = legs
    # By id: a category renamed or moved since the settle is still the one.
    previous = session.get(Account, uuid.UUID(given["previous_category_id"]))
    if previous is None or real.account.closed_at is not None:
        return None
    token = session.get(ApiToken, actor_token_id) if actor_token_id is not None else None
    provenance: dict[str, Any] = {
        "source": given.get("previous_source") or hand_entries.SOURCE_MATCH_UNDONE,
        "restored": True,
        "match_id": str(match.id),
        "reason": "the match that gave this category was undone",
    }
    restore_payee = "previous_payee_id" in given
    previous_payee = (
        session.get(Payee, uuid.UUID(given["previous_payee_id"]))
        if given.get("previous_payee_id")
        else None
    )
    if not restore_payee and (given.get("provenance_only") or current.account_id == previous.id):
        audit.record(
            session,
            actor_token_id=actor_token_id,
            action="transaction.categorize",
            entity_type="transaction",
            entity_id=head.id,
            before={"category": str(current.account.path)},
            after={"category": str(previous.path), "provenance_only": True, **provenance},
        )
        return None
    ledger_service.lock_rows(session, [head])
    if head.status == "posted":
        specs = core.expand_flat(
            account_id=real.account_id,
            category_id=previous.id,
            amount=core.quantize(Decimal(real.amount)),
            currency=real.currency.strip(),
        )
        return ledger_service.reverse_and_replace_with_specs(
            session,
            tx=head,
            token=token,
            replacement_specs=specs,
            origin=core.Origin.RULE,
            payee_name=(previous_payee.name if previous_payee else "") if restore_payee else None,
            action="transaction.categorize",
            audit_extra={**provenance, "category": str(previous.path)},
        )
    before = {"category": str(current.account.path)}
    current.account = previous  # relationship, not FK (expire_on_commit=False)
    if restore_payee:
        head.payee = previous_payee
    session.flush()
    audit.record(
        session,
        actor_token_id=actor_token_id,
        action="transaction.categorize",
        entity_type="transaction",
        entity_id=head.id,
        before=before,
        after={"category": str(previous.path), **provenance},
    )
    return head
