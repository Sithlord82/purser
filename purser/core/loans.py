"""Pure loan calculations. Owed amounts are positive; rates are percentage points."""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from calendar import monthrange
from collections import defaultdict
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from datetime import date as Day
from decimal import ROUND_HALF_UP, Decimal, localcontext
from typing import Literal

from purser.core.budgets import add_months, month_end
from purser.core.ledger import LATEST_DATE

Frequency = Literal["monthly", "semimonthly", "biweekly", "weekly"]
Method = Literal["monthly", "daily_simple", "semiannual_compound"]
Kind = Literal["mortgage", "heloc", "home_equity", "auto", "student", "personal", "other"]
PER_YEAR: dict[Frequency, int] = {"monthly": 12, "semimonthly": 24, "biweekly": 26, "weekly": 52}
ZERO = Decimal(0)
CENT = Decimal("0.01")


@dataclass(frozen=True)
class Adjustable:
    first_change_on: date
    every_months: int
    first_cap: Decimal | None = None
    each_cap: Decimal | None = None
    lifetime_cap: Decimal | None = None
    floor: Decimal | None = None


@dataclass(frozen=True)
class Terms:
    original_amount: Decimal
    started_on: date
    first_payment_on: date
    term_months: int
    kind: Kind = "other"
    payment_frequency: Frequency = "monthly"
    interest_method: Method = "monthly"
    required_payment: Decimal | None = None
    interest_only_until: date | None = None
    balloon_on: date | None = None
    adjustable: Adjustable | None = None


@dataclass(frozen=True)
class RatePeriod:
    effective_on: date
    annual_rate: Decimal
    payment: Decimal | None = None


@dataclass(frozen=True)
class Payment:
    date: date
    amount: Decimal


@dataclass(frozen=True)
class BookedMovement:
    date: date
    principal: Decimal  # loan register sign: positive pays down, negative is a draw
    installment_on: Day | None = None
    interest: Decimal | None = None
    interest_on: Day | None = None


@dataclass(frozen=True)
class WhatIf:
    extra: Decimal = ZERO
    once_amount: Decimal = ZERO
    once_on: date | None = None
    recast: bool = False


@dataclass(frozen=True)
class Point:
    date: date
    balance_owed: Decimal
    cumulative_interest: Decimal


@dataclass(frozen=True)
class Step:
    date: date
    payment: Decimal
    interest: Decimal
    principal: Decimal
    balance_owed: Decimal
    cumulative_interest: Decimal


@dataclass(frozen=True)
class Projection:
    as_of: date
    balance_owed: Decimal
    steps: tuple[Step, ...]
    payoff_on: date | None
    interest_total: Decimal | None
    balance_grows: bool
    balloon: Payment | None
    next_payment: Payment | None
    truncated: bool = False


def cents(amount: Decimal) -> Decimal:
    with localcontext() as ctx:
        ctx.prec = max(ctx.prec, amount.adjusted() + 6)
        return amount.quantize(CENT, rounding=ROUND_HALF_UP)


def _month_day(anchor: date, offset: int, day: int) -> date:
    month = add_months(anchor.replace(day=1), offset)
    return month.replace(day=min(day, monthrange(month.year, month.month)[1]))


def _due(first: date, frequency: Frequency, number: int) -> date:
    if frequency == "weekly":
        return first + timedelta(days=7 * number)
    if frequency == "biweekly":
        return first + timedelta(days=14 * number)
    if frequency == "monthly":
        return _month_day(first, number, first.day)
    anchor = first.day
    if anchor == 15 or first == month_end(first):
        first_half, second_half = 15, 31
        second = anchor != 15
    else:
        second = anchor > 15
        first_half = anchor - 15 if second else anchor
        second_half = first_half + 15
    month, half = divmod(number + int(second), 2)
    # The first due is supplied, even when it is the end of a short month.
    return first if number == 0 else _month_day(first, month, second_half if half else first_half)


def default_first_payment(started_on: date, frequency: Frequency) -> date:
    return _due(started_on, frequency, 1)


def due_dates(terms: Terms, *, start: date, through: date) -> list[date]:
    """Contractual dues in the inclusive window, anchored to first payment."""
    dates: list[date] = []
    number = 0
    while (due := _due(terms.first_payment_on, terms.payment_frequency, number)) <= through:
        if due >= start:
            dates.append(due)
        number += 1
    return dates


def _contractual_dates(terms: Terms) -> list[date]:
    return due_dates(
        terms,
        start=terms.first_payment_on,
        through=_month_day(terms.first_payment_on, terms.term_months, terms.first_payment_on.day)
        - timedelta(days=1),
    )


def rate_on(rates: Sequence[RatePeriod], on: date) -> RatePeriod:
    for rate in reversed(rates):
        if rate.effective_on <= on:
            return rate
    return rates[0]


def _nominal_factor(terms: Terms, annual_rate: Decimal) -> Decimal:
    rate = annual_rate / 100
    frequency = PER_YEAR[terms.payment_frequency]
    if terms.interest_method == "semiannual_compound":
        return (1 + rate / 2) ** (Decimal(2) / frequency) - 1
    return rate / frequency


def _interest(
    terms: Terms,
    rates: Sequence[RatePeriod],
    balance: Decimal,
    start: date,
    end: date,
    period_days: int,
    factors: dict[Decimal, Decimal],
) -> Decimal:
    if end <= start or balance <= 0:
        return ZERO
    total = ZERO
    annual_rate = rate_on(rates, start).annual_rate
    segments = [(r.effective_on, r.annual_rate) for r in rates if start < r.effective_on < end]
    for boundary, after in [*segments, (end, annual_rate)]:
        days = (boundary - start).days
        if terms.interest_method == "daily_simple":
            total += balance * annual_rate * days / 36500
        else:
            if annual_rate not in factors:
                factors[annual_rate] = _nominal_factor(terms, annual_rate)
            total += balance * factors[annual_rate] * days / period_days
        start, annual_rate = boundary, after
    return total


def interest_for_payment(
    terms: Terms,
    rates: Sequence[RatePeriod],
    *,
    balance_owed: Decimal,
    previous_on: date,
    payment_on: date,
) -> Decimal:
    """Interest for one payment period, with any rate change weighted by days."""
    days = (payment_on - previous_on).days
    if days <= 0:
        if terms.interest_method == "daily_simple":
            return ZERO
        return cents(balance_owed * _nominal_factor(terms, rate_on(rates, payment_on).annual_rate))
    return cents(_interest(terms, rates, balance_owed, previous_on, payment_on, days, {}))


def _amortize(
    terms: Terms,
    balance: Decimal,
    annual_rate: Decimal,
    start: date,
    dues: Sequence[date],
    *,
    accrued: Decimal = ZERO,
    first_period_days: int | None = None,
) -> Decimal:
    if not dues:
        return cents(max(balance + accrued, ZERO))
    daily = terms.interest_method == "daily_simple"
    nominal = ZERO if daily else _nominal_factor(terms, annual_rate)
    if not daily and not accrued and first_period_days is None:
        return (
            cents(balance * nominal / (1 - (1 + nominal) ** -len(dues)))
            if nominal
            else cents(balance / len(dues))
        )
    discount = Decimal(1)
    annuity = ZERO
    present_value = balance
    for index, due in enumerate(dues):
        days = max(0, (due - start).days)
        if daily:
            factor = annual_rate * days / 36500
        elif index == 0 and first_period_days is not None:
            factor = nominal * days / first_period_days
        else:
            factor = nominal
        discount /= 1 + factor
        annuity += discount
        if index == 0:
            present_value += accrued * discount
        start = due
    return cents(present_value / annuity)


def initial_required_payment(terms: Terms, rates: Sequence[RatePeriod]) -> Decimal:
    if terms.required_payment is not None:
        return cents(terms.required_payment)
    return _amortize(
        terms,
        terms.original_amount,
        rates[0].annual_rate,
        terms.started_on,
        _contractual_dates(terms),
    )


@dataclass
class _Accrual:
    terms: Terms
    rates: Sequence[RatePeriod]
    dues: list[date]
    on: date
    amount: Decimal
    factors: dict[Decimal, Decimal]

    def advance(self, on: date, balance: Decimal) -> None:
        while self.on < on:
            i = bisect_right(self.dues, self.on)
            end = self.dues[i] if i < len(self.dues) else on
            stop = min(on, end)
            first = self.dues[i - 1] if i else self.on
            self.amount += _interest(
                self.terms,
                self.rates,
                balance,
                self.on,
                stop,
                max(1, (end - first).days),
                self.factors,
            )
            self.on = stop


def initial_accrual_on(terms: Terms) -> date:
    if terms.interest_method == "daily_simple":
        return terms.started_on
    return _due(terms.first_payment_on, terms.payment_frequency, -1)


def accrued_at(
    terms: Terms,
    rates: Sequence[RatePeriod],
    *,
    previous_on: date,
    as_of: date,
    opening_owed: Decimal,
    movements: Sequence[BookedMovement],
) -> Decimal:
    """Unrounded interest carried into a projection, replaying dated principal."""
    dues = [
        initial_accrual_on(terms),
        *due_dates(terms, start=terms.first_payment_on, through=as_of + timedelta(days=32)),
    ]
    accrual = _Accrual(terms, rates, sorted(set(dues)), previous_on, ZERO, {})
    balance = opening_owed
    for movement in movements:
        accrual.advance(movement.date, balance)
        balance -= movement.principal
    accrual.advance(as_of, balance)
    return accrual.amount


def adjustment_dates(adjustable: Adjustable, *, after: date, through: date) -> list[date]:
    dates = []
    number = 0
    while (
        found := _month_day(
            adjustable.first_change_on,
            number * adjustable.every_months,
            adjustable.first_change_on.day,
        )
    ) <= through:
        if found > after:
            dates.append(found)
        number += 1
    return dates


def next_rate_change(terms: Terms, rates: Sequence[RatePeriod], as_of: date) -> date | None:
    candidates = [r.effective_on for r in rates if r.effective_on > as_of]
    if terms.adjustable is not None:
        candidates.extend(adjustment_dates(terms.adjustable, after=as_of, through=LATEST_DATE)[:1])
    return min(candidates, default=None)


def caps_rates(terms: Terms, rates: Sequence[RatePeriod], as_of: date) -> tuple[RatePeriod, ...]:
    adjustable = terms.adjustable
    if adjustable is None:
        return tuple(rates)
    known = {rate.effective_on: rate for rate in rates}
    lifetime = (
        rates[0].annual_rate + adjustable.lifetime_cap
        if adjustable.lifetime_cap is not None
        else None
    )
    for on in adjustment_dates(adjustable, after=as_of, through=LATEST_DATE):
        if on in known:
            continue
        previous = rate_on(sorted(known.values(), key=lambda r: r.effective_on), on)
        cap = adjustable.first_cap if on == adjustable.first_change_on else adjustable.each_cap
        if cap is None and lifetime is None and adjustable.floor is None:
            continue
        figure = (
            previous.annual_rate + cap
            if cap is not None
            else (lifetime if lifetime is not None else previous.annual_rate)
        )
        if lifetime is not None:
            figure = min(figure, lifetime)
        if adjustable.floor is not None:
            figure = max(figure, adjustable.floor)
        if figure != previous.annual_rate:
            known[on] = RatePeriod(on, figure)
    return tuple(sorted(known.values(), key=lambda r: r.effective_on))


def _stable_payment(
    payments: dict[date, Decimal] | None,
    dues: Sequence[date],
    as_of: date,
    final_due: date,
    today_amount: Decimal,
) -> bool:
    if payments is None:
        return True
    return all(
        payments.get(due) == today_amount for due in dues if as_of < due <= final_due
    ) and all(day <= as_of or day in dues for day in payments)


def _schedule_covers_term(
    scheduled: dict[date, Decimal],
    dues: Sequence[date],
    after: date,
    required: Decimal,
) -> bool:
    totals: dict[date, Decimal] = defaultdict(Decimal)
    for on, amount in scheduled.items():
        if after < on <= dues[-1]:
            totals[dues[bisect_left(dues, on)]] += amount
    return all(totals[due] >= required for due in dues)


def project(
    terms: Terms,
    rates: Sequence[RatePeriod],
    *,
    as_of: date,
    balance_owed: Decimal,
    payments: Sequence[Payment] | None = None,
    booked: Sequence[BookedMovement] = (),
    filled_slots: Sequence[date] = (),
    accrued_interest: Decimal = ZERO,
    required_payment: Decimal | None = None,
    what_if: WhatIf | None = None,
    through: date = LATEST_DATE,
    include_today: bool = False,
    original: bool = False,
) -> Projection:
    """Apply ledger movements and projected payments in date order.

    A booked movement changes principal by its exact registered amount. An
    identified paid installment consumes the modeled accrual, and only its
    actual recorded interest is counted. Unbooked payments amortize from
    the dated opening. Original starts at origination and ignores the ledger.
    """
    options = what_if or WhatIf()
    regular = _contractual_dates(terms)
    calendar = sorted(
        {
            initial_accrual_on(terms),
            *due_dates(terms, start=terms.first_payment_on, through=through + timedelta(days=32)),
        }
    )
    dues = {
        day
        for day in calendar
        if day >= terms.first_payment_on
        and day <= through
        and (day > as_of or (day == as_of and include_today))
    }
    activity: dict[date, list[BookedMovement]] = defaultdict(list)
    paid_slots = set(filled_slots)
    applied_slots = set(filled_slots)
    future_interest: dict[date, Decimal] = defaultdict(Decimal)
    for movement in booked:
        if movement.date <= through:
            activity[movement.date].append(movement)
        if movement.installment_on is not None:
            paid_slots.add(movement.installment_on)
        if (
            movement.interest is not None
            and movement.interest_on is not None
            and as_of < movement.interest_on <= through
        ):
            future_interest[movement.interest_on] += movement.interest

    scheduled: dict[date, Decimal] | None = None
    payment_counts: dict[date, int] = defaultdict(int)
    if payments is not None:
        scheduled = defaultdict(Decimal)
        for payment in payments:
            if as_of <= payment.date <= through:
                scheduled[payment.date] += payment.amount
                payment_counts[payment.date] += 1
    pay_days = (dues - paid_slots) if scheduled is None else set(scheduled)
    rate_dates = {r.effective_on for r in rates[1:] if as_of < r.effective_on <= through}
    boundary_days = {
        day
        for day in (terms.interest_only_until, terms.balloon_on, options.once_on)
        if day is not None and as_of <= day <= through
    }
    dates = sorted(pay_days | set(activity) | set(future_interest) | rate_dates | boundary_days)
    last_known = max({*activity, *future_interest}, default=as_of)
    last_change = max({last_known, *rate_dates, *boundary_days}, default=as_of)
    balance = balance_owed
    interest_total = ZERO
    growing = False
    balloon = None
    first_payment = None
    payoff_on: date | None = as_of if balance <= 0 else None
    accrual_start = initial_accrual_on(terms)
    start = accrual_start if original else max(accrual_start, as_of)
    accrual = _Accrual(terms, rates, calendar, start, accrued_interest, {})
    required = (
        initial_required_payment(terms, rates) if required_payment is None else required_payment
    )
    recast_reduction = ZERO
    recast_maturity: date | None = None
    group = None
    group_covered = ZERO
    stable = options.extra == 0
    steps = []
    exhausted = False

    for on in dates:
        if payoff_on is not None and on > last_known:
            break
        accrual.advance(on, balance)
        old_balance = balance
        paid = ZERO
        period_interest = future_interest[on]
        for movement in activity[on]:
            balance -= movement.principal
            if movement.installment_on is not None:
                applied_slots.add(movement.installment_on)
                accrual.amount = ZERO
        rate = rate_on(rates, on)
        if on in rate_dates or on == terms.interest_only_until:
            required = (
                cents(rate.payment)
                if on in rate_dates and rate.payment is not None
                else _amortize(
                    terms,
                    max(balance, ZERO),
                    rate.annual_rate,
                    on,
                    [
                        due
                        for due in regular[bisect_left(regular, on) :]
                        if due not in applied_slots
                    ],
                )
            )
        if on in pay_days and balance + cents(accrual.amount) > 0:
            accrued = cents(accrual.amount)
            interest_only = terms.interest_only_until is not None and on < terms.interest_only_until
            amount = accrued if interest_only else required
            if scheduled is not None:
                amount = scheduled[on]
                if recast_reduction:
                    i = bisect_left(calendar, on)
                    period = calendar[i] if i < len(calendar) else on
                    if group != period:
                        group, group_covered = period, ZERO
                    eligible = required + recast_reduction
                    if eligible > 0:
                        before = cents(recast_reduction * group_covered / eligible)
                        group_covered = min(eligible, group_covered + amount)
                        amount -= cents(recast_reduction * group_covered / eligible) - before
            amount += options.extra * (payment_counts[on] if scheduled is not None else 1)
            if on == recast_maturity and amount >= required:
                amount = balance + accrued
            if first_payment is None:
                first_payment = Payment(on, amount)
            if on != terms.balloon_on:
                paid = min(amount, balance + accrued)
                balance += accrued - paid
                period_interest += accrued
                accrual.amount = ZERO
                growing = growing or paid < accrued
                if (
                    stable
                    and paid <= accrued
                    and on > last_change
                    and on in dues
                    and terms.interest_method != "daily_simple"
                    and (not interest_only)
                    and amount <= cents(balance * _nominal_factor(terms, rate.annual_rate))
                    and _stable_payment(scheduled, calendar, on, through, amount)
                ):
                    exhausted = True
        if on == terms.balloon_on and balance > 0:
            interest = cents(accrual.amount)
            paid += balance + interest
            balloon = Payment(on, paid)
            period_interest += interest
            accrual.amount = ZERO
            balance = ZERO
        if on == options.once_on and options.once_amount > 0 and balance > 0:
            extra = min(options.once_amount, balance + cents(accrual.amount))
            paid += extra
            balance -= extra
            if balance <= 0:
                # A full payoff pays any interest already accrued.
                interest = min(cents(accrual.amount), -balance)
                balance += interest
                period_interest += interest
                accrual.amount -= interest
            if options.recast and balance > 0:
                remaining = regular[bisect_right(regular, on) :]
                if remaining:
                    i = bisect_right(calendar, on)
                    period_days = (
                        (calendar[i] - calendar[i - 1]).days if 0 < i < len(calendar) else None
                    )
                    new_amount = _amortize(
                        terms,
                        balance,
                        rate.annual_rate,
                        on,
                        remaining,
                        accrued=accrual.amount,
                        first_period_days=period_days,
                    )
                    recast_reduction = max(required - new_amount, ZERO)
                    if recast_reduction:
                        if scheduled is None or _schedule_covers_term(
                            scheduled, remaining, on, required
                        ):
                            recast_maturity = remaining[-1]
                        required = new_amount
        interest_total += period_interest
        if balance <= 0 and cents(accrual.amount) <= 0:
            payoff_on = payoff_on or on
        elif balance > 0 or cents(accrual.amount) > 0:
            payoff_on = None
        if (
            paid
            or balance != old_balance
            or period_interest
            or (on in pay_days and first_payment is not None and first_payment.date == on)
        ):
            steps.append(
                Step(
                    on,
                    paid,
                    period_interest,
                    old_balance - balance,
                    max(balance, ZERO),
                    interest_total,
                )
            )
        if exhausted:
            break
    return Projection(
        as_of,
        max(balance_owed, ZERO),
        tuple(steps),
        payoff_on,
        cents(interest_total) if payoff_on is not None else None,
        growing,
        balloon,
        first_payment,
        truncated=payoff_on is None
        and not exhausted
        and bool(dates and dates[-1] == max(dues, default=through)),
    )


def original_schedule(terms: Terms, rates: Sequence[RatePeriod]) -> Projection:
    return project(
        terms,
        rates,
        as_of=terms.started_on,
        balance_owed=terms.original_amount,
        include_today=True,
        original=True,
    )


def monthly_points(projection: Projection) -> list[Point]:
    points = [Point(projection.as_of, projection.balance_owed, ZERO)]
    if not projection.steps or projection.payoff_on == projection.as_of:
        return points
    steps = iter(projection.steps)
    step = next(steps, None)
    balance = projection.balance_owed
    interest = ZERO
    day = month_end(projection.as_of)
    if day == projection.as_of:
        day = month_end(day + timedelta(days=1))
    end = projection.payoff_on or projection.steps[-1].date
    while day < end:
        while step is not None and step.date <= day:
            balance = step.balance_owed
            interest = step.cumulative_interest
            step = next(steps, None)
        points.append(Point(day, balance, interest))
        day = month_end(day + timedelta(days=1))
    if end > projection.as_of:
        if projection.interest_total is not None:
            # The payoff reconciles to the summary, which also includes
            # any interest already booked on later dates.
            points.append(Point(end, ZERO, projection.interest_total))
        else:
            last = projection.steps[-1]
            points.append(Point(end, last.balance_owed, last.cumulative_interest))
    return points


def lifetime_saving(
    original: Decimal | None, paid: Decimal, remaining: Decimal | None
) -> Decimal | None:
    if original is None or remaining is None:
        return None
    difference = original - paid - remaining
    if difference < 100:
        return None
    unit = Decimal(100 if difference < 10000 else 1000)
    return (difference / unit).quantize(Decimal(1), rounding=ROUND_HALF_UP) * unit


def reset_payment(
    terms: Terms,
    rates: Sequence[RatePeriod],
    *,
    at: date,
    balance_owed: Decimal,
    filled_slots: Collection[date] = (),
) -> Decimal:
    """Re-amortize from a dated principal using the installments left."""
    dues = _contractual_dates(terms)
    return _amortize(
        terms,
        max(balance_owed, ZERO),
        rate_on(rates, at).annual_rate,
        at,
        [due for due in dues[bisect_left(dues, at) :] if due not in filled_slots],
    )
