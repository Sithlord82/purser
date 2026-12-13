"""Decimal references and dated projections without a ledger."""

from datetime import date
from decimal import ROUND_HALF_UP, Decimal

import pytest

from purser.core import loans
from purser.core.budgets import add_months

D = Decimal


def test_approved_mortgage_example() -> None:
    started = date(2023, 3, 24)
    first = date(2023, 5, 1)
    as_of = date(2026, 12, 12)
    terms = loans.Terms(D("450000"), started, first, 360, kind="mortgage")
    rates = [loans.RatePeriod(started, D("6.375"))]
    required = loans.initial_required_payment(terms, rates)
    assert required == D("2807.41")
    # Independently reconstruct the synthetic register, starting from the note.
    owed = D("450000")
    paid = ytd = D(0)
    for i in range(44):
        interest = (owed * D(".06375") / 12).quantize(D("0.01"), rounding=ROUND_HALF_UP)
        owed += interest - D("2807.41") - (D("300") if i >= 20 else D(0))
        paid += interest
        if i >= 32:
            ytd += interest
    assert (owed, paid, ytd) == (D("421744.72"), D("102470.76"), D("27236.71"))

    original = loans.original_schedule(terms, rates)
    assert (original.payoff_on, original.interest_total) == (date(2053, 5, 1), D("560672.48"))
    through = date(2060, 1, 1)
    dues = [add_months(first, i) for i in range(44, 44 + 360)]
    installments = [loans.Payment(due, D("3107.41")) for due in dues]
    accrued = loans.accrued_at(
        terms,
        rates,
        previous_on=date(2026, 12, 1),
        as_of=as_of,
        opening_owed=owed,
        movements=[],
    )
    kwargs = dict(as_of=as_of, balance_owed=owed, accrued_interest=accrued, through=through)
    baseline = loans.project(terms, rates, **kwargs)
    scheduled = loans.project(terms, rates, payments=installments, **kwargs)
    what_if = loans.project(
        terms,
        rates,
        payments=installments,
        what_if=loans.WhatIf(once_amount=D("10000"), once_on=date(2027, 3, 1)),
        **kwargs,
    )
    assert (baseline.payoff_on, baseline.interest_total) == (date(2052, 2, 1), D("425946.19"))
    assert (scheduled.payoff_on, scheduled.interest_total) == (date(2047, 1, 1), D("326969.99"))
    assert (what_if.payoff_on, what_if.interest_total) == (date(2046, 2, 1), D("302622.45"))
    assert loans.lifetime_saving(original.interest_total, paid, scheduled.interest_total) == D(
        "131000"
    )


def test_monthly_and_semiannual_published_payments() -> None:
    on, first = date(2026, 1, 1), date(2026, 2, 1)
    # https://www.amortizationcalculator.org/amortization/100000/5
    monthly = loans.Terms(D("100000"), on, first, 360)
    steps = loans.original_schedule(monthly, [loans.RatePeriod(on, D("5"))]).steps
    assert (steps[0].payment, steps[0].interest, steps[0].principal) == (
        D("536.82"),
        D("416.67"),
        D("120.15"),
    )
    # University of Toronto, Section 1, example 2a.
    # https://www.math.utoronto.ca/igelfeld/mat133suppsects/Sec1.pdf#page=1
    canadian = loans.Terms(D("50000"), on, first, 300, interest_method="semiannual_compound")
    assert loans.initial_required_payment(canadian, [loans.RatePeriod(on, D("12"))]) == D("515.95")


def test_daily_simple_elapsed_days() -> None:
    # Published auto-loan FAQ, $10,000 at 9%, elapsed 30 and 28 days.
    start, first, second = date(2026, 1, 1), date(2026, 1, 31), date(2026, 2, 28)
    terms = loans.Terms(D("10000"), start, first, 48, interest_method="daily_simple")
    rates = [loans.RatePeriod(start, D("9"))]
    first_interest = loans.interest_for_payment(
        terms,
        rates,
        balance_owed=D("10000"),
        previous_on=start,
        payment_on=first,
    )
    assert first_interest == D("73.97")
    assert loans.interest_for_payment(
        terms,
        rates,
        balance_owed=D("9823.97"),
        previous_on=first,
        payment_on=second,
    ) == D("67.83")


@pytest.mark.parametrize(
    ("frequency", "first", "next_dates", "interest"),
    [
        ("monthly", 31, [(2, 29), (3, 31)], "120.00"),
        ("semimonthly", 5, [(1, 20), (2, 5)], "60.00"),
        ("semimonthly", 15, [(1, 31), (2, 15)], "60.00"),
        ("biweekly", 29, [(2, 12), (2, 26)], "55.38"),
        ("weekly", 31, [(2, 7), (2, 14)], "27.69"),
    ],
)
def test_frequencies(frequency, first, next_dates, interest) -> None:
    start = date(2028, 1, 1)
    due = date(2028, 1, first)
    terms = loans.Terms(D("12000"), start, due, 12, payment_frequency=frequency)
    rates = [loans.RatePeriod(start, D("12"))]
    dues = loans.due_dates(terms, start=due, through=date(2028, 3, 31))
    assert dues[:3] == [due, *(date(2028, month, day) for month, day in next_dates)]
    assert loans.interest_for_payment(
        terms,
        rates,
        balance_owed=D("12000"),
        previous_on=due,
        payment_on=dues[1],
    ) == D(interest)


def test_interest_only_reset_balloon_and_dated_buydown() -> None:
    start = date(2026, 1, 1)
    terms = loans.Terms(
        D("12000"),
        start,
        date(2026, 2, 1),
        12,
        interest_only_until=date(2026, 4, 1),
        balloon_on=date(2026, 8, 15),
    )
    rates = [
        loans.RatePeriod(start, D("6")),
        loans.RatePeriod(date(2026, 6, 1), D("12"), D("1400")),
    ]
    result = loans.original_schedule(terms, rates)
    feb, mar, apr, _, jun, *_ = result.steps
    assert feb.payment == mar.payment == D(60)
    assert feb.principal == mar.principal == D(0)
    assert apr.principal > D(0)
    assert jun.payment == D("1400")
    assert result.payoff_on == date(2026, 8, 15)
    assert result.balloon is not None and result.balloon.amount == result.steps[-1].payment


def test_caps_and_negative_amortization() -> None:
    start = date(2026, 1, 1)
    terms = loans.Terms(
        D("10000"),
        start,
        date(2026, 2, 1),
        60,
        required_payment=D("20"),
        adjustable=loans.Adjustable(date(2027, 1, 1), 6, D(2), D(1), D(4), D(3)),
    )
    rates = [loans.RatePeriod(start, D(5))]
    assert [r.annual_rate for r in loans.caps_rates(terms, rates, start)] == [
        D(5),
        D(7),
        D(8),
        D(9),
    ]
    result = loans.original_schedule(terms, rates)
    assert result.balance_grows and result.payoff_on is None
    assert result.steps[0].balance_owed == D("10021.67")
    assert loans.monthly_points(result)[-1].cumulative_interest == D("41.67")
    assert not result.truncated


def test_lump_sum_accrues_on_the_correct_principal_before_and_after() -> None:
    start = date(2026, 1, 1)
    terms = loans.Terms(D("10000"), start, date(2026, 2, 1), 12, interest_method="daily_simple")
    rates = [loans.RatePeriod(start, D("3.65"))]
    result = loans.project(
        terms,
        rates,
        as_of=start,
        balance_owed=D(10000),
        what_if=loans.WhatIf(once_amount=D(2000), once_on=date(2026, 1, 11)),
    )
    extra, payment, *_ = result.steps
    assert extra.principal == D(2000)
    assert extra.interest == D(0)
    assert payment.interest == D("26.80")  # 10 days on 10,000 and 21 days on 8,000.


def test_recast_applies_once_per_month_across_two_payments() -> None:
    start = date(2026, 1, 1)
    terms = loans.Terms(D(2000), start, date(2026, 1, 31), 2, required_payment=D(1000))
    rates = [loans.RatePeriod(start, D(0))]
    result = loans.project(
        terms,
        rates,
        as_of=start,
        balance_owed=D(2000),
        payments=[
            loans.Payment(date(2026, month, day), D(500))
            for month, last in ((1, 31), (2, 28))
            for day in (15, last)
        ],
        what_if=loans.WhatIf(once_amount=D(400), once_on=start, recast=True),
    )
    assert [s.payment for s in result.steps] == [D(400)] * 5


def test_booked_draw_can_reopen_a_zero_balance() -> None:
    start = date(2026, 1, 1)
    terms = loans.Terms(D(1000), start, date(2026, 2, 1), 12, required_payment=D(1000))
    result = loans.project(
        terms,
        [loans.RatePeriod(start, D(0))],
        as_of=start,
        balance_owed=D(0),
        booked=[loans.BookedMovement(date(2026, 2, 10), D(-500))],
    )
    assert result.payoff_on == date(2026, 3, 1)
    assert result.steps[0].balance_owed == D(500)


def test_payoff_point_includes_later_booked_interest_without_moving_the_date() -> None:
    start, due, booked_on = date(2027, 1, 1), date(2027, 2, 1), date(2027, 2, 15)
    terms = loans.Terms(D(10000), start, due, 12, required_payment=D(11000))
    result = loans.project(
        terms,
        [loans.RatePeriod(start, D(5))],
        as_of=start,
        balance_owed=D(10000),
        booked=[
            loans.BookedMovement(booked_on, D(0), interest=D("-10.004"), interest_on=booked_on)
        ],
    )
    assert (result.payoff_on, result.interest_total) == (due, D("31.67"))
    assert result.steps[-1].date == booked_on
    assert loans.monthly_points(result)[-1] == loans.Point(due, D(0), D("31.67"))


def test_a_payoff_today_keeps_the_opening_sample() -> None:
    start, as_of = date(2027, 1, 1), date(2027, 2, 1)
    result = loans.project(
        loans.Terms(D(10000), start, as_of, 12),
        [loans.RatePeriod(start, D(5))],
        as_of=as_of,
        balance_owed=D(10000),
        accrued_interest=D("41.67"),
        what_if=loans.WhatIf(once_amount=D(11000), once_on=as_of),
    )
    assert (result.payoff_on, result.interest_total) == (as_of, D("41.67"))
    assert loans.monthly_points(result) == [loans.Point(as_of, D(10000), D(0))]


@pytest.mark.parametrize(
    ("amount", "result"), [("131231.73", "131000"), ("9450", "9500"), ("99", None), ("-10", None)]
)
def test_display_saving(amount, result) -> None:
    assert loans.lifetime_saving(D(amount), D(0), D(0)) == (D(result) if result else None)


def test_first_nominal_payment_charges_a_single_period() -> None:
    start = date(2026, 3, 24)
    terms = loans.Terms(D(10000), start, date(2026, 5, 1), 12)
    rates = [loans.RatePeriod(start, D(12))]
    projection = loans.project(terms, rates, as_of=date(2026, 3, 28), balance_owed=D(10000))
    assert projection.steps[0].interest == D(100)


def test_off_cycle_recast_includes_accrued_interest_and_clears_at_maturity() -> None:
    start = date(2026, 12, 1)
    terms = loans.Terms(D(10000), start, date(2027, 1, 1), 2, interest_method="daily_simple")
    rates = [loans.RatePeriod(start, D("36.5"))]
    result = loans.project(
        terms,
        rates,
        as_of=start,
        balance_owed=D(10000),
        what_if=loans.WhatIf(once_amount=D(5000), once_on=date(2026, 12, 21), recast=True),
    )
    assert result.payoff_on == date(2027, 2, 1)
    assert [step.payment for step in result.steps] == [D("5000"), D("2667.60"), D("2667.61")]
