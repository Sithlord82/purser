"""Loan terms and payoff tools. Registered on import."""

from typing import Any

from sqlalchemy.orm import Session

from purser import ledger, loans
from purser.api.loans import _payoff_disclosure
from purser.core.loans import Frequency, Kind, Method
from purser.db import consistent_read
from purser.loan_schemas import RateInput, TermsInput, WhatIfInput
from purser.mcp._registry import _principal, _run, _token_row, audited_tool
from purser.privacy import NOTHING


@audited_tool(kind="write", entity="account", scope="write", emits=NOTHING)
async def set_loan_terms(
    account: str,
    original_amount: str,
    started_on: str,
    term_months: int,
    annual_rate: str,
    kind: Kind = "other",
    first_payment_on: str | None = None,
    payment_frequency: Frequency = "monthly",
    interest_method: Method | None = None,
    required_payment: str | None = None,
    interest_category_id: str | None = None,
    adjustable: dict[str, Any] | None = None,
    interest_only_until: str | None = None,
    balloon_on: str | None = None,
) -> dict[str, Any]:
    """Describe a loan from its closing disclosure or statement. Requires write scope.
    Dates are YYYY-MM-DD. Supply decimal strings for money and annual percentage
    rates, such as "6.375". Leave required_payment empty to have Purser work
    out principal and interest. Use an expense category dedicated to this
    loan's interest. The loan balance and register stay as recorded."""

    request = TermsInput.model_validate(
        dict(
            original_amount=original_amount,
            started_on=started_on,
            term_months=term_months,
            annual_rate=annual_rate,
            kind=kind,
            first_payment_on=first_payment_on,
            payment_frequency=payment_frequency,
            interest_method=interest_method,
            required_payment=required_payment,
            interest_category_id=interest_category_id,
            adjustable=adjustable,
            interest_only_until=interest_only_until,
            balloon_on=balloon_on,
        )
    )

    def op(session: Session) -> dict[str, Any]:
        resolved = ledger.resolve_account(session, account)
        loans.set_terms(session, resolved.id, request, token=_token_row(session, _principal()))
        return {"account": account, "terms_set": True}

    return await _run(op)


@audited_tool(kind="write", entity="account", scope="write", emits=NOTHING)
async def record_rate_change(
    account: str,
    effective_on: str,
    annual_rate: str,
    payment: str | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    """Record a lender's rate and optional required principal-and-interest payment
    from an effective date (YYYY-MM-DD). Requires write scope. Give annual rate
    as a percentage decimal string and payment as a money decimal string. With no
    payment, Purser works out a new one over the installments left. Announced
    future rate changes can be recorded in advance."""

    request = RateInput.model_validate(
        dict(
            effective_on=effective_on,
            annual_rate=annual_rate,
            payment=payment,
            note=note,
        )
    )

    def op(session: Session) -> dict[str, Any]:
        resolved = ledger.resolve_account(session, account)
        loans.change_rate(
            session,
            resolved.id,
            request.effective_on,
            request,
            token=_token_row(session, _principal()),
        )
        return {"account": account, "effective_on": effective_on, "rate_recorded": True}

    return await _run(op)


@audited_tool(kind="read", entity="account", scope="read", emits=_payoff_disclosure)
async def loan_payoff(
    account: str,
    extra: str = "0",
    once_amount: str | None = None,
    once_on: str | None = None,
    recast: bool = False,
    rate: str | None = None,
) -> dict[str, Any]:
    """Compare the required payments and existing payment schedules from the
    balance dated today. Returns paid and remaining interest, payoff dates and
    differences. Try an extra amount each payment, a one-time payment with its
    date, a recast after it, or a rate at the next adjustable-rate change.
    Money and rates use decimal strings, dates use YYYY-MM-DD. A what-if leaves
    the loan and schedules as they were."""

    options = WhatIfInput.model_validate(
        dict(
            extra=extra,
            once_amount=once_amount,
            once_on=once_on,
            recast=recast,
            rate=rate,
        )
    )

    def op(session: Session) -> dict[str, Any]:
        consistent_read(session)
        result = loans.payoff(
            session, ledger.resolve_account(session, account), options, include_curves=False
        )
        if result is None:
            return {"account": account, "has_terms": False}
        return result.model_dump(
            mode="json",
            include={
                "as_of",
                "currency",
                "balance_owed",
                "current_annual_rate",
                "next_rate_change_on",
                "interest_paid_to_date",
                "interest_paid_ytd",
                "interest_still_to_pay",
                "lifetime_interest_saved",
                "projected_payoff_on",
                "original_payoff_on",
                "caps_payoff_on",
                "has_payment_schedule",
                "comparison",
                "what_if",
                "scheduled_payment",
                "required_payment",
                "next_due_on",
                "next_due_amount",
            },
            exclude_none=True,
        )

    return await _run(op)
