"""Read the ledger facts behind a property's equity build (decision 294)."""

import uuid
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import text
from sqlalchemy.orm import Session

from purser import assets, clock, ledger, loans
from purser.core.budgets import add_months, month_end, months_touched
from purser.core.loans import Projection
from purser.models import Account

_ZERO = Decimal(0)

# The stored running balances already select pending and posted chain heads.
# Classify each asset leg before grouping so a revaluation and an improvement
# on the same date each reach their own total (the same test as assets.gains).
_DAILY_CHANGES = text(
    """
    SELECT rb.account_id, rb.date, SUM(rb.delta) AS delta,
           COALESCE(SUM(rb.delta) FILTER (
               WHERE rb.account_id = :asset_id AND EXISTS (
                   SELECT 1 FROM postings p
                   JOIN accounts a ON a.id = p.account_id
                   WHERE p.transaction_id = rb.transaction_id
                     AND a.is_virtual AND a.path = 'equity.revaluation'
               )
           ), 0) AS revaluation
    FROM account_running_balances rb
    WHERE rb.account_id = ANY(CAST(:account_ids AS uuid[]))
    GROUP BY rb.account_id, rb.date
    """
)


@dataclass(frozen=True)
class EquityPoint:
    date: date
    value: Decimal
    owed: Decimal  # debt is positive, opposite to the register sign


@dataclass(frozen=True)
class EquityBreakdown:
    first_common_on: date
    down_payment: Decimal
    principal_paid_down: Decimal
    change_in_value: Decimal
    improvements: Decimal


@dataclass(frozen=True)
class EquityLedger:
    as_of: date
    value: Decimal  # live headline, as on the asset panel
    equity: Decimal | None
    loans: list[Account]  # open linked loans only
    has_linked_loans: bool
    live_owed: dict[uuid.UUID, Decimal]
    dated_owed: dict[uuid.UUID, Decimal]
    history: list[EquityPoint]
    future_value_changes: dict[date, Decimal]
    future_loan_dates: dict[uuid.UUID, set[date]]
    breakdown: EquityBreakdown | None
    principal_paid_this_year: Decimal | None


def require_property(account: Account) -> None:
    if account.is_virtual or account.type not in assets.ASSET_TYPES:
        raise ledger.LedgerError("Equity build applies to property accounts")


def read_ledger(session: Session, asset: Account, *, as_of: date) -> EquityLedger:
    """Read both balance bases from one committed snapshot set by the caller.

    The current equity uses the live register total. Monthly history and the
    year-to-date figure use dated balances, and today's dated closing value
    plus known future value changes supply the start of the projection.
    """
    require_property(asset)
    linked = assets.secured_loans(session, [asset.id], include_closed=True).get(asset.id, [])
    loans = [loan for loan in linked if loan.closed_at is None]
    closing = {
        loan.id: clock.ledger_date(loan.closed_at) for loan in linked if loan.closed_at is not None
    }
    loan_ids = {loan.id for loan in linked}
    live: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    deltas: dict[date, dict[uuid.UUID, Decimal]] = defaultdict(dict)
    revaluations: dict[date, Decimal] = {}
    future_value_changes: dict[date, Decimal] = {}
    future_loan_dates: dict[uuid.UUID, set[date]] = defaultdict(set)
    revaluation_total = _ZERO
    for account_id, day, change, gain in session.execute(
        _DAILY_CHANGES, {"asset_id": asset.id, "account_ids": [asset.id, *loan_ids]}
    ):
        live[account_id] += change
        if account_id == asset.id:
            revaluation_total += gain
            if day <= as_of:
                revaluations[day] = gain
            elif change != 0:
                future_value_changes[day] = change
        if day <= as_of:
            deltas[day][account_id] = change
        elif account_id != asset.id and change != 0:
            future_loan_dates[account_id].add(day)

    current_equity = assets.equity_amount(asset, loans, live)
    history: list[EquityPoint] = []
    dated: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    breakdown = None
    principal_this_year = None
    if assets.equity_currencies_match(asset, linked):
        year_opening = as_of.replace(month=1, day=1) - timedelta(days=1)
        first_activity = min(deltas, default=as_of)
        months = {month_end(month) for month in months_touched(first_activity, as_of)}
        samples = {day for day in months if day < as_of} | {as_of}
        closing_dates = {day for day in closing.values() if day <= as_of}

        first_common = None
        revaluation_at_common = _ZERO
        revaluation_to_date = _ZERO
        year_opening_owed = _ZERO
        ever_valued = False
        for day in sorted(samples | deltas.keys() | {year_opening} | closing_dates):
            for account_id, amount in deltas.get(day, {}).items():
                dated[account_id] += amount
            # A close zeros the all-date register balance. An advance booked
            # payment can still leave the dated loan balance nonzero on close.
            loan_balances = [
                dated[loan_id]
                for loan_id in loan_ids
                if loan_id not in closing or day < closing[loan_id]
            ]
            owes = -sum(loan_balances, _ZERO)
            value = dated[asset.id]
            point = EquityPoint(day, value, owes)
            revaluation_to_date += revaluations.get(day, _ZERO)
            if value != 0 and first_common is None and any(loan_balances):
                first_common = point
                revaluation_at_common = revaluation_to_date
            if day == year_opening:
                year_opening_owed = owes
            if day == as_of or (value != 0 and not ever_valued) or (ever_valued and day in samples):
                history.append(point)
            ever_valued = ever_valued or value != 0

        if first_common is not None:
            appreciation = revaluation_total - revaluation_at_common
            breakdown = EquityBreakdown(
                first_common_on=first_common.date,
                down_payment=first_common.value - first_common.owed,
                principal_paid_down=first_common.owed
                + sum((live[loan.id] for loan in loans), _ZERO),
                change_in_value=appreciation,
                improvements=live[asset.id] - first_common.value - appreciation,
            )
            if first_common.date > year_opening:
                year_opening_owed = first_common.owed
            reduction = year_opening_owed - history[-1].owed
            if reduction > 0:
                principal_this_year = reduction

    return EquityLedger(
        as_of=as_of,
        value=live[asset.id],
        equity=current_equity,
        loans=loans,
        has_linked_loans=bool(linked),
        live_owed={loan.id: -live[loan.id] for loan in loans},
        dated_owed={loan.id: -dated[loan.id] for loan in loans} if history else {},
        history=history,
        future_value_changes=future_value_changes,
        future_loan_dates=future_loan_dates,
        breakdown=breakdown,
        principal_paid_this_year=principal_this_year,
    )


@dataclass(frozen=True)
class EquityForecast:
    points: list[EquityPoint]
    follows_schedule: bool
    holds_owed: bool


def _balance_lookup(
    projection: Projection, opening_owed: Decimal
) -> tuple[list[date], list[Decimal]]:
    dates = []
    amounts = [opening_owed]
    for step in projection.steps:
        dates.append(step.date)
        # The Payoff view floors what is owed at zero. A loan credit stays
        # part of the property's equity until a dated movement uses it.
        amounts.append(amounts[-1] - step.principal)
    return dates, amounts


def forecast(session: Session, report: EquityLedger) -> EquityForecast:
    """Combine Your schedule at common dates, from the dated Today balances."""
    if not report.history:
        return EquityForecast([], False, False)

    value = report.history[-1].value
    end = max(report.future_value_changes, default=report.as_of)
    curve_ends: set[date] = set()
    booked_dates: set[date] = set()
    unfinished: list[date] = []
    curves: list[tuple[list[date], list[Decimal]]] = []
    held_amounts: list[Decimal] = []
    for loan in report.loans:
        projections = loans.payment_projections(session, loan, as_of=report.as_of)
        if projections is None:
            held_amounts.append(report.dated_owed[loan.id])
            continue
        projection = projections.scheduled
        dates, amounts = _balance_lookup(projection, report.dated_owed[loan.id])
        curves.append((dates, amounts))
        booked_dates.update(report.future_loan_dates.get(loan.id, ()))
        modeled_end = dates[-1] if dates else report.as_of
        curve_ends.add(projection.payoff_on or modeled_end)
        # When the person's finite payment schedule runs out, its last
        # principal is still owed on the other loans' modeled dates.
        if projection.payoff_on is None and (
            not projections.has_payment_schedule or projection.truncated or projection.balance_grows
        ):
            unfinished.append(modeled_end)
        end = max(end, modeled_end, projection.payoff_on or report.as_of)

    holds_owed = any(held_amounts)
    fixed_owed = sum(held_amounts, _ZERO)
    if holds_owed and end == report.as_of and not unfinished:
        end = month_end(add_months(report.as_of, 12))
    if unfinished:
        end = min(end, *unfinished)
    months = {month_end(month) for month in months_touched(report.as_of, end)}
    dates_to_plot = months | curve_ends | booked_dates | report.future_value_changes.keys() | {end}
    points: list[EquityPoint] = []
    for on in sorted(d for d in dates_to_plot if report.as_of < d <= end):
        value += report.future_value_changes.get(on, _ZERO)
        owed = fixed_owed + sum(
            (amounts[bisect_right(dates, on)] for dates, amounts in curves), _ZERO
        )
        points.append(EquityPoint(on, value, owed))
    return EquityForecast(points, bool(curves and points), holds_owed)
