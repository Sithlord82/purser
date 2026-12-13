"""Read the parts of active schedules that pay a particular loan."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import exists, or_, select
from sqlalchemy.orm import Session, aliased, selectinload

from purser import lineage, matching, schedule_lines, schedules
from purser.core import forecasting
from purser.core.loans import ZERO, Payment
from purser.models import Account, Posting, Schedule, ScheduleLine, Transaction


@dataclass(frozen=True)
class SchedulePayments:
    payments: list[Payment]
    cadence: str | None


def _split_amount(
    session: Session,
    account: Account,
    category_id: UUID | None,
    rule: Schedule,
    lines: Sequence[ScheduleLine],
    amount: Decimal,
    template: dict[str, Any] | None,
) -> Decimal:
    principal = [
        line for line in lines if line.account is not None and line.account.id == account.id
    ]
    if not principal:
        return ZERO
    if any(line.from_loan_terms for line in principal):
        # The marked category is part of the payment on this template, even
        # if the loan now uses another category to report interest.
        category_id = next(
            (
                line.account.id
                for line in lines
                if line.from_loan_terms and line.account is not None and line.account.is_virtual
            ),
            category_id,
        )
    toward_loan = [
        line
        for line in lines
        if line.account is not None and line.account.id in (account.id, category_id)
    ]
    difference_account_id = template.get("difference_account_id") if template else None
    placement = schedule_lines.place(
        session,
        lines=lines,
        rule=template["on_difference"] if template is not None else rule.on_difference,
        difference_account_id=(UUID(difference_account_id) if difference_account_id else None)
        if template is not None
        else rule.difference_account_id,
        amount=amount,
        currency=rule.currency,
        own_account_id=rule.account_id,
    )
    if placement.ask:
        # A bank allocation still needs a decision. The already named
        # template pair is the installment the user intended to pay.
        return -sum((line.amount for line in toward_loan), ZERO)
    targets = {
        schedule_lines.target_of(line.account) for line in toward_loan if line.account is not None
    }
    if category_id is not None and (
        (template is None and rule.difference_account_id == category_id)
        or (template is not None and difference_account_id == str(category_id))
    ):
        category = session.get(Account, category_id)
        if category is not None:
            targets.add(schedule_lines.target_of(category))
    return -sum((value for target, value, _ in placement.lines if target in targets), ZERO)


def _rule_amount(
    session: Session,
    account: Account,
    category_id: UUID | None,
    rule: Schedule,
    amount: Decimal,
) -> Decimal:
    if rule.counterparty_account_id == account.id:
        return -amount
    if rule.counterparty_account_id is not None and rule.account_id == account.id:
        return amount
    return _split_amount(session, account, category_id, rule, rule.lines, amount, None)


def _instance_amount(
    session: Session,
    account: Account,
    category_id: UUID | None,
    rule: Schedule,
    tx: Transaction,
) -> Decimal:
    loan_legs = [p.amount for p in tx.postings if p.account_id == account.id]
    if loan_legs:
        return sum(loan_legs, ZERO) + sum(
            (p.amount for p in tx.postings if p.account_id == category_id), ZERO
        )
    amount = sum((p.amount for p in tx.postings if p.account_id == rule.account_id), ZERO)
    if tx.entry_terms is not None:
        return _split_amount(
            session,
            account,
            category_id,
            rule,
            schedule_lines._template_lines(session, tx.entry_terms),
            amount,
            tx.entry_terms,
        )
    return _split_amount(session, account, category_id, rule, rule.lines, amount, None)


def schedule_payments(
    session: Session,
    account: Account,
    category_id: UUID | None,
    *,
    as_of: date,
    through: date,
) -> SchedulePayments:
    """Read occupied occurrences and expand the remaining rule slots in memory."""
    targets_loan = exists().where(
        ScheduleLine.schedule_id == Schedule.id, ScheduleLine.account_id == account.id
    )
    own_instance = aliased(Transaction)
    live_loan_instance = exists(
        select(own_instance.id)
        .join(Posting, Posting.transaction_id == own_instance.id)
        .where(
            own_instance.schedule_id == Schedule.id,
            Posting.account_id == account.id,
            own_instance.status == "expected",
            own_instance.superseded_by.is_(None),
        )
    )
    rules = {
        rule.id: rule
        for rule in session.scalars(
            select(Schedule)
            .options(selectinload(Schedule.lines).selectinload(ScheduleLine.account))
            .where(
                Schedule.status == "active",
                or_(
                    Schedule.counterparty_account_id == account.id,
                    Schedule.account_id == account.id,
                    targets_loan,
                    live_loan_instance,
                ),
            )
        )
    }
    # A rule edit cannot erase an already-entered flat occurrence's captured
    # template. Those pending snapshots are bounded by open entry history.
    instances = list(
        session.scalars(
            select(Transaction)
            .options(selectinload(Transaction.postings))
            .where(
                Transaction.schedule_id.is_not(None),
                or_(
                    Transaction.schedule_id.in_(rules),
                    (Transaction.status == "pending") & Transaction.entry_terms.is_not(None),
                ),
                or_(
                    Transaction.occurrence_date >= as_of,
                    Transaction.status.in_(("expected", "pending")),
                ),
                Transaction.date <= through,
            )
        )
    )
    captured = {
        tx.schedule_id
        for tx in instances
        if tx.schedule_id not in rules
        and tx.entry_terms is not None
        and any(line["account_id"] == str(account.id) for line in tx.entry_terms.get("lines", []))
    }
    captured_rules = (
        {
            rule.id: rule
            for rule in session.scalars(select(Schedule).where(Schedule.id.in_(captured)))
        }
        if captured
        else {}
    )
    expected_ids = [tx.id for tx in instances if tx.status == "expected"]
    covered = matching.proposed_settlements(
        session, account_id=account.id, expected_ids=expected_ids
    )
    occupied = {
        (tx.schedule_id, tx.occurrence_date) for tx in instances if tx.occurrence_date is not None
    }
    installments: list[Payment] = []
    cadences: set[str] = set()
    for tx in instances:
        if tx.schedule_id is None:
            continue
        rule = rules.get(tx.schedule_id) or captured_rules.get(tx.schedule_id)
        if (
            rule is None
            or tx.status not in ("expected", "pending")
            or tx.superseded_by is not None
            or tx.id in covered
        ):
            continue
        if tx.status == "pending" and any(p.account_id == account.id for p in tx.postings):
            continue  # The dated register movement is already a projection input.
        amount = _instance_amount(session, account, category_id, rule, tx)
        if amount > ZERO:
            installments.append(Payment(max(as_of, tx.date), amount))
            cadences.add(forecasting.cadence_label(rule.rrule))
    for rule in rules.values():
        if rule.account_id == account.id and rule.counterparty_account_id is None:
            continue
        amount = _rule_amount(
            session, account, category_id, rule, schedules.schedule_estimate(session, rule).amount
        )
        if amount <= ZERO:
            continue
        dates = forecasting.expand_rrule(rule.rrule, dtstart=rule.dtstart, start=as_of, end=through)
        for on in dates:
            if (rule.id, on) not in occupied:
                installments.append(Payment(on, amount))
                cadences.add(forecasting.cadence_label(rule.rrule))
    installments.sort(key=lambda p: p.date)
    return SchedulePayments(installments, next(iter(cadences)) if len(cadences) == 1 else None)


def recorded_slot_dates(
    session: Session,
    account_id: UUID,
    transaction_ids: Sequence[UUID],
) -> dict[UUID, date]:
    """Slots already named by the ledger, without attempting a match."""
    from purser.models import Match

    if not transaction_ids:
        return {}
    rows = session.execute(
        select(Match.posted_id, Transaction.occurrence_date)
        .join(Transaction, Match.expected_id == Transaction.id)
        .where(Match.state == "confirmed", Transaction.occurrence_date.is_not(None))
        .where(
            exists().where(
                Posting.transaction_id == Match.posted_id, Posting.account_id == account_id
            )
            | Match.posted_id.in_(transaction_ids)
        )
    ).all()
    heads = lineage.current_rows(session, [row[0] for row in rows])
    return {
        heads[tx_id]: on
        for tx_id, on in rows
        if heads.get(tx_id) in transaction_ids and on is not None
    }


def recorded_marked_slots(
    session: Session, account_id: UUID, *, since: date
) -> dict[UUID, tuple[date, date]]:
    """Map live receipts to (recorded date, filled slot) for captured loan payments.

    A posted interest-only payment can have no principal posting. Use the
    captured pair and confirmed match to identify its slot for payoff, and
    require a live posting from that pair on the receipt.
    """
    from purser.models import Match

    bank = aliased(Transaction)
    matches = session.execute(
        select(Match.posted_id, Transaction.occurrence_date, Transaction.entry_terms)
        .join(Transaction, Match.expected_id == Transaction.id)
        .join(bank, bank.id == Match.posted_id)
        .where(
            Match.state == "confirmed",
            Transaction.occurrence_date.is_not(None),
            Transaction.entry_terms.is_not(None),
            bank.date >= since,
        )
    )
    captured: dict[UUID, tuple[date, set[UUID]]] = {}
    for receipt, slot, snapshot in matches:
        assert slot is not None and snapshot is not None
        targets = {
            UUID(line["account_id"])
            for line in snapshot.get("lines", [])
            if line.get("from_loan_terms") and line["account_id"] is not None
        }
        if account_id in targets:
            captured[receipt] = slot, targets
    if not captured:
        return {}
    heads = {
        head: captured[receipt]
        for receipt, head in lineage.current_rows(session, list(captured)).items()
    }
    postings = session.execute(
        select(Transaction.id, Transaction.date, Posting.account_id)
        .join(Posting, Posting.transaction_id == Transaction.id)
        .where(
            Transaction.id.in_(heads),
            Transaction.status == "posted",
            Posting.amount != 0,
            Posting.account_id.in_(
                {target for _, targets in captured.values() for target in targets}
            ),
        )
    )
    return {head: (on, heads[head][0]) for head, on, target in postings if target in heads[head][1]}
