"""Pickable kinds, ledger resolvers and their tool catalog references."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from purser import ledger, occurrences, privacy, transaction_identity
from purser.agent_ui.errors import RequestError
from purser.agent_ui.schemas import (
    AccountAnchor,
    Anchor,
    BudgetAnchor,
    ChartAnchor,
    PageAnchor,
    Ref,
    ScheduleAnchor,
    TransactionAnchor,
)
from purser.ledger.errors import LedgerError
from purser.models import Account, Budget, BudgetLine, HoldingsSnapshot, Position, Rule, Schedule

type Facts = dict[str, Any]


@dataclass(frozen=True)
class Kind:
    anchor: type[Any]
    resolve: Callable[[Session, Any], Facts]
    template: str
    tools: tuple[str, ...]
    variables: frozenset[str] = frozenset({"label", "context", "tools"})


def _account_row(session: Session, account_id: UUID) -> Account:
    found = session.get(Account, account_id)
    if found is None:
        raise LedgerError("account not found")
    return found


def _category(session: Session, path: str) -> Account:
    category = ledger.resolve_account(session, path)
    if not category.is_virtual:
        raise LedgerError("category not found")
    return category


# Non-default display precision from the same en-US currency format the
# frontend's formatMoney uses. The server image does not include JavaScript.
_WHOLE_UNITS = {
    "ADP",
    "AFN",
    "ALL",
    "BIF",
    "BYR",
    "CLP",
    "COP",
    "DJF",
    "ESP",
    "GNF",
    "HUF",
    "IDR",
    "IQD",
    "IRR",
    "ISK",
    "ITL",
    "JPY",
    "KMF",
    "KPW",
    "KRW",
    "LAK",
    "LBP",
    "LUF",
    "MGA",
    "MGF",
    "MMK",
    "MRO",
    "PYG",
    "RWF",
    "SLL",
    "SOS",
    "STD",
    "SYP",
    "TMM",
    "TRL",
    "UGX",
    "UYI",
    "VND",
    "VUV",
    "XAF",
    "XOF",
    "XPF",
    "YER",
    "ZMK",
    "ZWD",
}
_EXTRA_PLACES = {"BHD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3, "CLF": 4, "UYW": 4}


def display_amount(amount: Decimal, currency: str) -> str:
    places = 0 if currency in _WHOLE_UNITS else _EXTRA_PLACES.get(currency, 2)
    shown = amount.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    return f"{shown if shown else shown.copy_abs():.{places}f}"


def _transaction(session: Session, anchor: TransactionAnchor) -> Facts:
    from purser.api.transactions import TransactionOut

    tx = ledger.get_transaction(
        session, transaction_identity.resolve(session, anchor.transaction_id)
    )
    if anchor.account_id is not None:
        account = _account_row(session, anchor.account_id)
        if not any(
            posting.account_id == account.id
            or (account.is_virtual and posting.account.path.startswith(account.path + "."))
            for posting in tx.postings
        ):
            raise LedgerError("transaction not found on that account")
    row = TransactionOut.from_model(tx, perspective_account_id=anchor.account_id)
    currency = next(
        (
            posting.account.currency.strip().upper()
            for posting in tx.postings
            if posting.account.path == row.account_path
        ),
        None,
    )
    return {
        "transaction_id": str(row.id),
        "name": row.payee or row.description or "Transaction",
        "payee": row.payee,
        "description": row.description,
        "amount": display_amount(row.amount, currency)
        if row.amount is not None and currency is not None
        else None,
        "currency": currency,
        "date": row.date.isoformat(),
        "account": row.account_path,
    }


def _account(session: Session, anchor: AccountAnchor) -> Facts:
    account = _account_row(session, anchor.account_id)
    return {"name": account.name, "account": account.path}


def _budget(session: Session, anchor: BudgetAnchor) -> Facts:
    budget = session.get(Budget, anchor.budget_id)
    category = _category(session, anchor.category)
    if budget is None:
        raise LedgerError("budget not found")
    year = int(anchor.period[:4])
    month = int(anchor.period[5:]) if len(anchor.period) == 7 else 1
    beginning = date(year, month, 1)
    end = date(year, 12, 31) if len(anchor.period) == 4 else beginning
    lines = session.scalars(
        select(BudgetLine)
        .where(
            BudgetLine.budget_id == budget.id,
            BudgetLine.account_id == category.id,
            BudgetLine.effective_from <= end,
        )
        .order_by(BudgetLine.effective_from.desc())
    )
    for line in lines:
        if line.amount is not None:
            return {"name": category.name, "budget": budget.name, "period": anchor.period}
        if line.effective_from <= beginning:
            break
    raise LedgerError("budget line not found for that period")


def _schedule(session: Session, anchor: ScheduleAnchor) -> Facts:
    schedule = session.get(Schedule, anchor.schedule_id)
    if schedule is None:
        raise LedgerError("schedule not found")
    if anchor.occurrence_date is not None:
        occurrences.describe_slot(session, schedule_id=schedule.id, slot=anchor.occurrence_date)
    return {
        "name": schedule.name,
        "date": str(anchor.occurrence_date) if anchor.occurrence_date else None,
    }


_CHART_NAMES = {
    "balance_history": "Balance history",
    "forecast": "Forecast",
    "net_worth": "Net worth",
    "spending": "Spending",
    "budget": "Budget",
}


def _chart(session: Session, anchor: ChartAnchor) -> Facts:
    account = _account_row(session, anchor.account_id) if anchor.account_id is not None else None
    category = _category(session, anchor.category) if anchor.category is not None else None
    budget = session.get(Budget, anchor.budget_id) if anchor.budget_id is not None else None
    if anchor.budget_id is not None and budget is None:
        raise LedgerError("budget not found")
    if not isinstance(anchor.range, str) and anchor.range.start > anchor.range.end:
        raise LedgerError("chart start is after its end")
    return {
        "name": _CHART_NAMES[anchor.chart],
        "account": account.path if account else None,
        "category": category.path if category else None,
        "budget": budget.name if budget else None,
        "range_label": anchor.range
        if isinstance(anchor.range, str)
        else f"{anchor.range.start} to {anchor.range.end}",
    }


def _page(_session: Session, anchor: PageAnchor) -> Facts:
    return {"name": anchor.title}


KINDS = {
    "transaction": Kind(
        TransactionAnchor,
        _transaction,
        "transaction",
        (
            "get_transaction",
            "get_transaction_history",
            "search_transactions",
            "update_transaction",
            "split_transaction",
            "void_transaction",
        ),
    ),
    "account": Kind(
        AccountAnchor,
        _account,
        "account",
        (
            "account_balance",
            "balance_history",
            "list_accounts",
            "update_account",
            "reconcile_account",
        ),
    ),
    "budget_line": Kind(
        BudgetAnchor,
        _budget,
        "budget_line",
        (
            "budget_status",
            "list_budgets",
            "save_budget",
            "spending_summary",
        ),
    ),
    "schedule_item": Kind(
        ScheduleAnchor,
        _schedule,
        "schedule_item",
        (
            "list_schedules",
            "get_schedule_occurrence",
            "update_schedule",
            "skip_instance",
            "reschedule_expected",
        ),
    ),
    "chart": Kind(
        ChartAnchor,
        _chart,
        "chart",
        (
            "balance_history",
            "forecast_balance",
            "net_worth",
            "spending_summary",
            "budget_status",
            "read_series",
        ),
    ),
    "page": Kind(PageAnchor, _page, "page", ("describe", "needs_attention")),
}

_PAGE_TOOLS = {
    "/": ("net_worth", "search_transactions"),
    "/accounts": ("list_accounts", "account_balance", "get_transaction"),
    "/transactions": ("search_transactions", "get_transaction"),
    "/budgets": ("list_budgets", "budget_status"),
    "/schedules": ("list_schedules", "get_schedule_occurrence"),
    "/spending": ("spending_summary",),
    "/holdings": ("list_holdings",),
    "/settings/rules": ("list_rules",),
}


def tools_for(anchor: dict[str, Any]) -> tuple[str, ...]:
    base = KINDS[anchor["kind"]].tools
    if anchor["kind"] == "page":
        route = anchor["route"]
        if route.startswith("/accounts/"):
            route = "/accounts"
        return (*base, *_PAGE_TOOLS.get(route, ()))
    return base


def label(kind: str, facts: Facts) -> str:
    parts: tuple[Any, ...]
    if kind == "transaction":
        parts = (facts.get("name"), facts.get("amount"), facts.get("date"))
    elif kind == "budget_line":
        parts = (facts.get("name"), facts.get("period"))
    elif kind == "schedule_item":
        parts = (facts.get("name"), facts.get("date"))
    elif kind == "chart":
        parts = (
            facts.get("name"),
            facts.get("account") or facts.get("category") or facts.get("budget"),
            facts.get("range_label"),
        )
    else:
        parts = (facts.get("name"),)
    return " · ".join(str(part) for part in parts if part is not None)


def snapshot(session: Session, anchor: Anchor, index: int) -> dict[str, Any]:
    try:
        facts = KINDS[anchor.kind].resolve(session, anchor)
    except LedgerError as exc:
        raise RequestError(422, f"Anchor {index} ({anchor.kind}): {exc}") from None
    payload = anchor.model_dump(mode="json", exclude={"label"}, exclude_none=True)
    if anchor.kind == "transaction":
        payload["transaction_id"] = facts["transaction_id"]
    return {**payload, "label": label(anchor.kind, facts), "_facts": facts}


def ref_label(
    session: Session,
    ref: Ref,
    *,
    withheld: set[str] | None = None,
) -> tuple[Ref, str] | None:
    if ref.kind == "transaction":
        try:
            tx = ledger.get_transaction(session, transaction_identity.resolve(session, ref.id))
        except LedgerError:
            return None
        public = Ref(kind=ref.kind, id=transaction_identity.outward_id(tx))
        withheld = withheld or set()
        if tx.payee:
            if privacy.PAYEE not in withheld:
                return public, tx.payee.name
            privacy.note(left_out={privacy.PAYEE})
        elif tx.description:
            if privacy.DESCRIPTION not in withheld:
                return public, tx.description
            privacy.note(left_out={privacy.DESCRIPTION})
        return public, "Transaction"
    if ref.kind in ("account", "category"):
        account = session.get(Account, ref.id)
        if account is None or account.is_virtual != (ref.kind == "category"):
            return None
        return ref, account.name
    if ref.kind == "holding":
        holding = session.get(Position, ref.id) or session.get(HoldingsSnapshot, ref.id)
        return (ref, holding.symbol) if holding is not None else None
    if ref.kind == "rule":
        rule = session.get(Rule, ref.id)
        return (ref, f"Rule {rule.id}") if rule is not None else None
    if ref.kind == "budget":
        budget = session.get(Budget, ref.id)
        if budget is None:
            return None
        if withheld and privacy.DESCRIPTION in withheld:
            privacy.note(left_out={privacy.DESCRIPTION})
            return ref, "Budget"
        return ref, budget.name
    schedule = session.get(Schedule, ref.id)
    return (ref, schedule.name) if schedule is not None else None
