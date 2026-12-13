"""Read-only equity breakdown and dated balances for a linked property."""

from datetime import date, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from purser import equity, ledger
from tests.conftest import PinnedClock, now, today
from tests.test_mcp import LiveServer, _mcp_call
from tests.test_mcp import live_server as live_server


@pytest.fixture
def _april(pinned_clock: PinnedClock) -> None:
    pinned_clock.set(now().replace(month=4, day=15, hour=12))


def _account(client: TestClient, name: str, kind: str, currency: str = "USD") -> str:
    response = client.post("/accounts", json={"name": name, "type": kind, "currency": currency})
    assert response.status_code == 201, response.text
    return str(response.json()["id"])


def _link(client: TestClient, loan: str, property_id: str) -> None:
    response = client.patch(f"/accounts/{loan}", json={"secured_by_id": property_id})
    assert response.status_code == 200, response.text


def _change(
    client: TestClient, account: str, on: date, amount: str, kind: str = "revaluation"
) -> str:
    response = client.post(
        f"/accounts/{account}/value-changes",
        json={"as_of": on.isoformat(), "amount": amount, "kind": kind},
    )
    assert response.status_code == 201, response.text
    return str(response.json()["transaction_id"])


def _transfer(client: TestClient, source: str, target: str, on: date, amount: str) -> None:
    response = client.post(
        "/transactions/transfer",
        json={
            "from_account": source,
            "to_account": target,
            "date": on.isoformat(),
            "amount": amount,
            "status": "posted",
        },
    )
    assert response.status_code == 201, response.text


def _read(session: Session, property_id: str) -> equity.EquityLedger:
    return equity.read_ledger(
        session, ledger.get_account(session, UUID(property_id)), as_of=today()
    )


def test_breakdown_nets_draws_and_classifies_same_day_changes(
    admin_client: TestClient, db_session: Session
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    credit = _account(admin_client, "Equity credit", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    _link(admin_client, credit, house)

    purchased = today() - timedelta(days=400)
    _change(admin_client, house, purchased, "500000.0001", "capital")
    _change(admin_client, mortgage, purchased, "-450000")
    _transfer(admin_client, cash, mortgage, today(), "13000")
    _transfer(admin_client, credit, cash, today(), "12000")
    _transfer(admin_client, cash, credit, today(), "5000")
    _change(admin_client, house, today(), "15000", "capital")
    _transfer(admin_client, cash, house, today(), "2000")
    _change(admin_client, house, today(), "40000")
    _change(admin_client, house, today(), "-10000")
    wrong = _change(admin_client, house, today(), "999")
    undo = admin_client.post(f"/value-changes/{wrong}/reverse")
    assert undo.status_code == 200, undo.text

    def counts() -> tuple[int, ...]:
        return tuple(
            db_session.execute(
                text(
                    "SELECT (SELECT count(*) FROM transactions),"
                    " (SELECT count(*) FROM postings),"
                    " (SELECT count(*) FROM account_running_balances),"
                    " (SELECT count(*) FROM schedules)"
                )
            ).one()
        )

    before = counts()
    watermark = text(
        "SELECT running_dirty_from, networth_dirty_from, updated_at FROM balance_watermark"
    )
    before_watermark = db_session.execute(watermark).one()
    report = _read(db_session, house)
    assert counts() == before
    assert db_session.execute(watermark).one() == before_watermark
    assert report.breakdown == equity.EquityBreakdown(
        first_common_on=purchased,
        down_payment=Decimal("50000.0001"),
        principal_paid_down=Decimal("6000"),
        change_in_value=Decimal("30000"),
        improvements=Decimal("17000"),
    )
    assert report.equity == Decimal("103000.0001")
    assert report.principal_paid_this_year == Decimal("6000")
    assert report.history[0] == equity.EquityPoint(
        purchased, Decimal("500000.0001"), Decimal("450000")
    )
    assert report.history[-1] == equity.EquityPoint(
        today(), Decimal("547000.0001"), Decimal("444000")
    )


@pytest.mark.usefixtures("_april")
def test_first_common_day_keeps_earlier_asset_value_in_the_baseline(
    admin_client: TestClient, db_session: Session
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    _link(admin_client, mortgage, house)
    purchased = today() - timedelta(days=400)
    first_debt = today() - timedelta(days=24)
    _change(admin_client, house, purchased, "100000", "capital")
    _change(admin_client, house, first_debt - timedelta(days=1), "10000")
    _change(admin_client, mortgage, first_debt, "-90000")
    _change(admin_client, mortgage, today(), "2000")

    report = _read(db_session, house)
    assert report.breakdown == equity.EquityBreakdown(
        first_debt, Decimal("20000"), Decimal("2000"), Decimal(0), Decimal(0)
    )
    assert report.equity == Decimal("22000")
    assert report.principal_paid_this_year == Decimal("2000")
    assert report.history[0] == equity.EquityPoint(purchased, Decimal("100000"), Decimal(0))


@pytest.mark.parametrize(("draw", "expected"), [("0", "600"), ("600", None), ("800", None)])
def test_year_line_follows_the_net_drop_from_december_31(
    admin_client: TestClient, db_session: Session, draw: str, expected: str | None
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    credit = _account(admin_client, "Equity credit", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    _link(admin_client, credit, house)
    opening = today().replace(month=1, day=1) - timedelta(days=1)
    purchased = opening - timedelta(days=15)
    _change(admin_client, house, purchased, "5000", "capital")
    _change(admin_client, mortgage, purchased, "-4000")
    _change(admin_client, mortgage, opening, "200")
    # One secured loan pays the other. The lender's balance update adds the
    # only principal reduction during the year without needing payment rows.
    _transfer(admin_client, credit, mortgage, today(), "1000")
    _change(admin_client, mortgage, today(), "600")
    if draw != "0":
        _transfer(admin_client, credit, cash, today(), draw)

    report = _read(db_session, house)
    assert report.principal_paid_this_year == (Decimal(expected) if expected is not None else None)
    assert report.breakdown is not None
    assert report.breakdown.principal_paid_down == Decimal("800") - Decimal(draw)


def test_advance_entries_are_live_but_do_not_change_dated_today(
    admin_client: TestClient, db_session: Session
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    bought = today() - timedelta(days=31)
    ahead = today() + timedelta(days=7)
    _change(admin_client, house, bought, "5000", "capital")
    _change(admin_client, mortgage, bought, "-4000")
    _transfer(admin_client, cash, mortgage, ahead, "100")
    _transfer(admin_client, cash, house, ahead, "200")

    report = _read(db_session, house)
    assert report.equity == Decimal("1300")
    assert report.history[-1] == equity.EquityPoint(today(), Decimal("5000"), Decimal("4000"))
    assert report.live_owed == {UUID(mortgage): Decimal("3900")}
    assert report.dated_owed == {UUID(mortgage): Decimal("4000")}
    assert report.future_value_changes == {ahead: Decimal("200")}
    assert report.principal_paid_this_year is None
    assert report.breakdown == equity.EquityBreakdown(
        bought, Decimal("1000"), Decimal("100"), Decimal(0), Decimal("200")
    )


def test_an_advance_purchase_does_not_establish_the_first_common_day(
    admin_client: TestClient, db_session: Session
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    ahead = today() + timedelta(days=7)
    _transfer(admin_client, mortgage, house, ahead, "3000")
    _transfer(admin_client, cash, house, ahead, "1000")

    report = _read(db_session, house)
    assert report.equity == Decimal("1000")
    assert report.history == [equity.EquityPoint(today(), Decimal(0), Decimal(0))]
    assert report.future_value_changes == {ahead: Decimal("4000")}
    assert report.breakdown is None
    assert report.principal_paid_this_year is None


def test_closed_loan_counts_through_the_day_before_close(
    admin_client: TestClient, db_session: Session
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    bought = today() - timedelta(days=400)
    _change(admin_client, house, bought, "150")
    _change(admin_client, mortgage, bought, "-100")
    _transfer(admin_client, cash, mortgage, today() + timedelta(days=7), "40")
    response = admin_client.post(f"/accounts/{mortgage}/close", json={})
    assert response.status_code == 200, response.text

    report = _read(db_session, house)
    assert report.loans == []
    assert report.equity == Decimal("150")
    assert report.history[-2].owed == Decimal("100")
    assert report.history[-1].owed == Decimal(0)
    assert report.principal_paid_this_year == Decimal("100")
    assert report.breakdown == equity.EquityBreakdown(
        bought, Decimal("50"), Decimal("100"), Decimal(0), Decimal(0)
    )


def test_mixed_currency_equity_and_the_account_headline_are_unavailable(
    admin_client: TestClient, db_session: Session
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan", "EUR")
    cash = _account(admin_client, "Cash", "checking", "EUR")
    _link(admin_client, mortgage, house)
    _change(admin_client, house, today(), "500000", "capital")
    _transfer(admin_client, mortgage, cash, today(), "200000")

    report = _read(db_session, house)
    assert report.value == Decimal("500000")
    assert report.live_owed == {UUID(mortgage): Decimal("200000")}
    assert report.equity is None
    assert report.history == []
    assert report.breakdown is None
    assert report.principal_paid_this_year is None
    account = admin_client.get(f"/accounts/{house}").json()
    assert account["equity"] is None
    assert account["secured_loan_ids"] == [mortgage]


def _terms(
    client: TestClient,
    loan: str,
    due: date,
    amount: str,
    payment: str,
    *,
    started_on: date | None = None,
) -> None:
    response = client.put(
        f"/accounts/{loan}/loan-terms",
        json={
            "started_on": (started_on or today() - timedelta(days=90)).isoformat(),
            "first_payment_on": due.isoformat(),
            "term_months": 48,
            "original_amount": amount,
            "annual_rate": "0",
            "required_payment": payment,
        },
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("_april")
def test_equity_samples_your_schedule_on_another_loans_exact_payoff_date(
    admin_client: TestClient,
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    equity_credit = _account(admin_client, "Equity credit", "loan")
    held = _account(admin_client, "Second loan", "loan")
    cash = _account(admin_client, "Cash", "checking")
    start = today() - timedelta(days=90)
    _change(admin_client, house, start, "5000", "capital")
    for loan, amount in [(mortgage, "-300"), (equity_credit, "-1000"), (held, "-50")]:
        _link(admin_client, loan, house)
        _change(admin_client, loan, start, amount)

    may_10 = today().replace(month=5, day=10)
    may_15 = may_10.replace(day=15)
    _terms(admin_client, mortgage, may_15, "300", "300")
    _terms(admin_client, equity_credit, may_10, "1000", "20")
    response = admin_client.post(
        "/schedules",
        json={
            "account": cash,
            "counterparty_account": equity_credit,
            "amount": "-100",
            "rrule": "FREQ=WEEKLY;INTERVAL=2",
            "dtstart": may_10.isoformat(),
        },
    )
    assert response.status_code == 201, response.text

    response = admin_client.get(f"/accounts/{house}/equity")
    assert response.status_code == 200, response.text
    report = response.json()
    points = {point["date"]: point for point in report["series"]}
    assert Decimal(report["equity"]) == Decimal("3650")
    assert report["owned_percent"] == "73"
    assert report["loan_to_value_percent"] == "27"
    assert report["holds_owed"] and report["follows_schedule"]
    assert Decimal(points[today().isoformat()]["owed"]) == Decimal("1350")
    assert Decimal(points[may_15.isoformat()]["owed"]) == Decimal("950")
    assert Decimal(points[may_10.replace(day=31).isoformat()]["owed"]) == Decimal("850")
    assert Decimal(report["series"][-1]["owed"]) == Decimal("50")


@pytest.mark.usefixtures("_april")
def test_a_booked_draw_then_payoff_in_one_month_are_both_visible(admin_client: TestClient) -> None:
    house = _account(admin_client, "House", "property")
    heloc = _account(admin_client, "Equity credit", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, heloc, house)
    _change(admin_client, house, today() - timedelta(days=90), "5000", "capital")
    draw = today().replace(month=5, day=5)
    due = draw.replace(day=10)
    _transfer(admin_client, heloc, cash, draw, "400")
    _terms(admin_client, heloc, due, "400", "400")

    response = admin_client.get(f"/accounts/{house}/equity")
    assert response.status_code == 200, response.text
    owed = {p["date"]: Decimal(p["owed"]) for p in response.json()["series"]}
    assert owed[draw.isoformat()] == Decimal("400")
    assert owed[due.isoformat()] == Decimal(0)


@pytest.mark.usefixtures("_april")
def test_a_finite_schedule_does_not_hide_another_loans_booked_draw(
    admin_client: TestClient,
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    heloc = _account(admin_client, "Equity credit", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    _link(admin_client, heloc, house)
    started = today() - timedelta(days=90)
    _change(admin_client, house, started, "50000", "capital")
    _change(admin_client, mortgage, started, "-10000")
    first_due = today().replace(month=5, day=10)
    _terms(admin_client, mortgage, first_due, "10000", "1000")
    schedule = admin_client.post(
        "/schedules",
        json={
            "account": cash,
            "counterparty_account": mortgage,
            "amount": "-1000",
            "rrule": "FREQ=MONTHLY;COUNT=1",
            "dtstart": first_due.isoformat(),
        },
    )
    assert schedule.is_success, schedule.text
    draw = today().replace(month=6, day=5)
    payoff = draw.replace(day=10)
    _transfer(admin_client, heloc, cash, draw, "400")
    _terms(admin_client, heloc, payoff, "400", "400")

    response = admin_client.get(f"/accounts/{house}/equity")
    assert response.is_success, response.text
    owed = {p["date"]: Decimal(p["owed"]) for p in response.json()["series"]}
    assert owed[first_due.isoformat()] == Decimal("9000")
    assert owed[draw.isoformat()] == Decimal("9400")
    assert owed[payoff.isoformat()] == Decimal("9000")


@pytest.mark.usefixtures("_april")
def test_a_loan_credit_counts_until_its_booked_refund(admin_client: TestClient) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    heloc = _account(admin_client, "Equity credit", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    _link(admin_client, heloc, house)
    _change(admin_client, house, today(), "50000", "capital")
    _change(admin_client, mortgage, today(), "-10000")
    _transfer(admin_client, cash, heloc, today(), "100")
    refund = today().replace(month=5, day=5)
    _transfer(admin_client, heloc, cash, refund, "100")
    _terms(admin_client, mortgage, refund.replace(day=10), "10000", "1000")
    _terms(admin_client, heloc, refund.replace(day=10), "100", "100")

    response = admin_client.get(f"/accounts/{house}/equity")
    assert response.is_success, response.text
    owed = {p["date"]: Decimal(p["owed"]) for p in response.json()["series"]}
    assert owed[today().isoformat()] == Decimal("9900")
    assert owed[today().replace(day=30).isoformat()] == Decimal("9900")
    assert owed[refund.isoformat()] == Decimal("10000")


@pytest.mark.usefixtures("_april")
@pytest.mark.parametrize("advance_funding", [False, True])
def test_booked_financed_purchase_enters_equity_forecast_on_its_recorded_date(
    admin_client: TestClient, advance_funding: bool
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Mortgage", "loan")
    cash = _account(admin_client, "Cash", "checking")
    _link(admin_client, mortgage, house)
    bought = today() + timedelta(days=7)
    _transfer(admin_client, mortgage, house, bought, "3000")
    _transfer(admin_client, cash, house, bought, "1000")
    entered_start = bought + timedelta(days=5) if advance_funding else None
    _terms(
        admin_client,
        mortgage,
        today().replace(month=5, day=10),
        "3000",
        "1000",
        started_on=entered_start,
    )

    response = admin_client.get(f"/accounts/{house}/equity")
    assert response.status_code == 200, response.text
    report = response.json()
    first, booked = report["series"][:2]
    assert first["date"] == today().isoformat()
    assert (Decimal(first["value"]), Decimal(first["owed"])) == (Decimal(0), Decimal(0))
    assert booked["date"] == bought.isoformat()
    assert (Decimal(booked["value"]), Decimal(booked["owed"])) == (Decimal("4000"), Decimal("3000"))
    assert report["breakdown"] is None
    assert Decimal(report["equity"]) == Decimal("1000")
    assert Decimal(report["series"][-1]["owed"]) == Decimal(0)


def test_read_scope_and_mcp_share_summary_without_exposing_loan_names(
    admin_client: TestClient, live_server: LiveServer
) -> None:
    house = _account(admin_client, "House", "property")
    mortgage = _account(admin_client, "Synthetic mortgage (1234)", "loan")
    _link(admin_client, mortgage, house)
    _change(admin_client, house, today(), "5000", "capital")
    _change(admin_client, mortgage, today(), "-4000")
    token = admin_client.post("/tokens", json={"name": "equity reader", "scopes": ["read"]}).json()[
        "token"
    ]
    headers = {"Authorization": f"Bearer {token}", "X-Purser-Withhold": "payee,description,amount"}
    url = f"/accounts/{house}/equity"
    assert admin_client.get(url, headers={"Authorization": "Bearer invalid"}).status_code == 401
    assert admin_client.get(f"/accounts/{uuid4()}/equity", headers=headers).status_code == 404
    assert admin_client.get(f"/accounts/{mortgage}/equity", headers=headers).status_code == 422
    rest = admin_client.get(url, headers=headers)
    assert rest.status_code == 200, rest.text
    assert "Synthetic mortgage (1234)" not in rest.text
    report = rest.json()
    assert report["holds_owed"] and not report["follows_schedule"]
    assert len(report["series"]) > 1
    assert {Decimal(p["owed"]) for p in report["series"]} == {Decimal("4000")}
    (mcp,) = _mcp_call(live_server.url, token, [("account_equity", {"account": house})])
    assert mcp["equity"] == report["equity"]
    assert mcp["breakdown"] == report["breakdown"]
    assert "series" not in mcp and "loans" not in mcp
