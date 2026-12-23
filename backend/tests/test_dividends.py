"""Dividends: who earned them, when they reach the account's cash, and correcting them."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app.database import system_session
from app.models import AssetType, DividendPayment, Holding, Household, InvestmentTransaction, PriceQuote
from app.months import today_in
from app.services import prices
from app.services.dividends import estimated_pay_date
from app.services.prices import Quote, refresh_all
from tests.test_investment_ledger import brokerage, holdings_by_ticker, ledger, trade


@pytest.fixture
def today(client) -> date:
    """The household's today, with dividends counted from well before it and holdings older than that."""
    with system_session() as db:
        household = db.query(Household).first()
        household.dividends_since = date(2020, 1, 1)
        db.commit()
        return today_in(household.timezone)


@pytest.fixture
def market(monkeypatch):
    """Ticker -> quotes; a quote with a dividend is one going ex that day."""
    table: dict[str, list[Quote]] = {}
    monkeypatch.setattr(prices, "fetch_history", lambda ticker, period: table.get(ticker, []))
    return table


def going_ex(day: date, dividend: str, pay_date: date | None = None, close="100") -> list[Quote]:
    before = Quote(day - timedelta(days=1), Decimal("101"))
    ex = Quote(day, Decimal(close), Decimal("101") - Decimal(dividend), Decimal(dividend), pay_date)
    # Closes at the same price every day since.
    since = [Quote(day + timedelta(days=i), Decimal(close)) for i in range(1, (date.today() - day).days + 2)]
    return [before, ex, *since]


def own(client, ticker, quantity, account_id=None, asset_type="stock", owned_days=200, **extra) -> dict:
    """A holding owned for a while (as if added `owned_days` ago)."""
    body = {"ticker": ticker, "asset_type": asset_type, "quantity": quantity, "account_id": account_id, **extra}
    response = client.post("/api/holdings", json=body)
    assert response.status_code == 201, response.text
    with system_session() as db:
        holding = db.get(Holding, response.json()["id"])
        holding.created_at = datetime.now(timezone.utc) - timedelta(days=owned_days)
        for t in db.query(InvestmentTransaction).filter_by(ticker=holding.ticker, account_id=account_id, kind="add"):
            t.date = date.today() - timedelta(days=owned_days)
        db.commit()
    return response.json()


def refresh():
    with system_session() as db:
        assert refresh_all(db).status == "success"


def dividends(client) -> list[dict]:
    return client.get("/api/dividends").json()


def cash(client) -> float:
    return holdings_by_ticker(client).get("CASH", {"quantity": 0})["quantity"]


def test_pending_then_paid_into_cash_once(client, market, today):
    account = brokerage(client)
    market["KO"] = [Quote(today, Decimal("70"))]
    own(client, "KO", 150, account)
    client.post("/api/holdings", json={"asset_type": "cash", "quantity": 100, "account_id": account})

    market["KO"] = going_ex(today - timedelta(days=5), "0.53", today + timedelta(days=9))
    refresh()
    [pending] = dividends(client)
    assert pending["status"] == "pending" and pending["amount"] == 79.5 and pending["shares"] == 150
    assert pending["pay_date"] == (today + timedelta(days=9)).isoformat() and not pending["pay_date_estimated"]
    assert cash(client) == 100

    # The pay date arrives (here, by the provider moving it up). Refreshing again doesn't pay it twice.
    market["KO"] = going_ex(today - timedelta(days=5), "0.53", today)
    for _ in range(3):
        refresh()
    [paid] = dividends(client)
    assert paid["status"] == "paid" and cash(client) == 179.5
    [entry] = [t for t in ledger(client) if t["kind"] == "dividend"]
    assert entry["amount"] == entry["cash_change"] == 79.5 and entry["date"] == today.isoformat()
    assert entry["quantity"] == 150 and entry["price"] == 0.53 and entry["account_name"] == "Brokerage"

    # The synced account's balance on the Balance Sheet includes it: 150 x $100 + $179.50.
    with system_session() as db:
        from app.models import BalanceSnapshot
        assert db.query(BalanceSnapshot).one().balance == Decimal("15179.50")


def test_funds_get_an_estimated_date_and_pay_without_confirmation(client, market, today):
    account = brokerage(client)
    market["VOO"] = [Quote(today, Decimal("600"))]
    own(client, "VOO", 10, account, "etf")
    ex = today - timedelta(days=10)
    market["VOO"] = going_ex(ex, "2.044")
    refresh()
    [paid] = dividends(client)
    assert paid["status"] == "paid" and paid["pay_date_estimated"]
    assert paid["pay_date"] == estimated_pay_date(ex, AssetType.etf).isoformat()
    assert cash(client) == 20.44


def test_estimated_dates_skip_weekends():
    assert estimated_pay_date(date(2026, 12, 21), AssetType.etf) == date(2026, 12, 24)
    assert estimated_pay_date(date(2026, 12, 18), AssetType.etf) == date(2026, 12, 23)
    assert estimated_pay_date(date(2026, 12, 1), AssetType.stock) == date(2026, 12, 21)


def test_only_shares_held_before_the_ex_date_count(client, market, today):
    account = brokerage(client)
    ex = today - timedelta(days=4)
    market["KO"] = [Quote(today, Decimal("70"))]
    ko = own(client, "KO", 100, account)
    trade(client, ko["id"], side="buy", quantity=10, price=70, date=(ex - timedelta(days=1)).isoformat())
    trade(client, ko["id"], side="buy", quantity=25, price=70, date=ex.isoformat())
    trade(client, ko["id"], side="sell", quantity=60, price=70, date=(ex + timedelta(days=1)).isoformat())
    market["KO"] = going_ex(ex, "0.50", today + timedelta(days=5))
    refresh()
    assert dividends(client)[0]["shares"] == 110

    # A trade logged late corrects it while it's pending.
    trade(client, ko["id"], side="sell", quantity=20, price=70, date=(ex - timedelta(days=2)).isoformat())
    refresh()
    assert dividends(client)[0]["shares"] == 90 and dividends(client)[0]["amount"] == 45


def test_selling_everything_after_the_ex_date_still_pays(client, market, today):
    account = brokerage(client)
    market["KO"] = [Quote(today, Decimal("70"))]
    ko = own(client, "KO", 100, account, reinvest_dividends=True)
    # Sold before the app heard of the dividend, which the provider lists a day late.
    trade(client, ko["id"], side="sell", quantity=100, price=70, date=today.isoformat())
    market["KO"] = going_ex(today, "0.50", today)
    refresh()
    assert dividends(client)[0]["status"] == "paid" and cash(client) == 50  # nothing left to reinvest in


def test_adding_an_old_position_brings_no_past_dividends(client, market, today):
    account = brokerage(client)
    market["KO"] = going_ex(today - timedelta(days=3), "0.53", today)
    client.post("/api/holdings", json={"ticker": "KO", "asset_type": "stock", "quantity": 100, "account_id": account})
    refresh()
    assert dividends(client) == []
    # Not even when its ledger entry is deleted, which only removes the record.
    client.delete(f"/api/investment-transactions/{ledger(client)[0]['id']}")
    refresh()
    assert dividends(client) == [] and cash(client) == 0


def test_dividends_paid_before_the_feature_started_are_left_out(client, market, today):
    account = brokerage(client)
    market["KO"] = [Quote(today, Decimal("70"))]
    own(client, "KO", 100, account)
    with system_session() as db:
        db.query(Household).first().dividends_since = today
        db.commit()
    # Went ex and paid earlier: already in the cash typed in.
    market["KO"] = going_ex(today - timedelta(days=9), "0.53", today - timedelta(days=1))
    refresh()
    assert dividends(client) == []
    # Went ex earlier but pays today: counted.
    market["KO"] = going_ex(today - timedelta(days=9), "0.53", today)
    refresh()
    assert cash(client) == 53


def test_moving_the_holding_after_payment_does_not_pay_again(client, market, today):
    first = brokerage(client)
    second = client.post("/api/accounts", json={"name": "IRA", "kind": "asset", "subtype": "retirement"}).json()["id"]
    market["KO"] = [Quote(today, Decimal("70"))]
    ko = own(client, "KO", 100, first)
    market["KO"] = going_ex(today - timedelta(days=3), "0.50", today)
    refresh()
    client.put(f"/api/holdings/{ko['id']}", json={
        "ticker": "KO", "asset_type": "stock", "quantity": 100, "account_id": second})
    refresh()
    assert len(dividends(client)) == 1 and cash(client) == 50


def test_each_account_is_paid_its_own_and_two_dividends_share_the_cash(client, market, today):
    first = brokerage(client)
    second = client.post("/api/accounts", json={"name": "IRA", "kind": "asset", "subtype": "retirement"}).json()["id"]
    for ticker in ("KO", "PEP"):
        market[ticker] = [Quote(today, Decimal("70"))]
    own(client, "KO", 100, first)
    own(client, "PEP", 10, first)
    own(client, "KO", 40, second)
    own(client, "PEP", 5)  # in no account: recorded, but there's no cash to add to
    for ticker in ("KO", "PEP"):
        market[ticker] = going_ex(today - timedelta(days=3), "0.50", today)
    refresh()
    by_account = {h["account_name"]: h["quantity"] for h in client.get("/api/holdings").json() if h["ticker"] == "CASH"}
    assert by_account == {"Brokerage": 55, "IRA": 20}
    loose = [d for d in dividends(client) if d["account_id"] is None]
    assert [d["amount"] for d in loose] == [2.5]


def test_reinvesting_buys_shares_and_can_be_undone(client, market, today):
    account = brokerage(client)
    market["KO"] = [Quote(today, Decimal("70"))]
    ko = own(client, "KO", 100, account, cost_per_unit=50, reinvest_dividends=True)
    assert ko["reinvest_dividends"] is True
    market["KO"] = going_ex(today - timedelta(days=1), "0.50", today, close="80")
    refresh()
    held = holdings_by_ticker(client)
    assert "CASH" not in held and held["KO"]["quantity"] == 100.625  # $50 at $80
    assert held["KO"]["cost_per_unit"] == pytest.approx(5050 / 100.625, abs=1e-6)
    kinds = [t["kind"] for t in ledger(client)]
    assert kinds.count("dividend") == 1 and kinds.count("buy") == 1
    [paid] = dividends(client)
    assert paid["reinvested"] and paid["reinvested_shares"] == 0.625

    body = {"amount": 51, "pay_date": today.isoformat()}
    assert client.put(f"/api/dividends/{paid['id']}", json=body).status_code == 400
    assert client.delete(f"/api/dividends/{paid['id']}").status_code == 204
    held = holdings_by_ticker(client)
    assert held["KO"]["quantity"] == 100 and held["KO"]["cost_per_unit"] == pytest.approx(50, abs=1e-4)
    assert [t["kind"] for t in ledger(client)] == ["add"]
    refresh()
    assert dividends(client) == [] and holdings_by_ticker(client)["KO"]["quantity"] == 100


def test_correcting_and_removing(client, market, today):
    account = brokerage(client)
    market["VOO"] = [Quote(today, Decimal("600"))]
    own(client, "VOO", 10, account, "etf")
    market["VOO"] = going_ex(today, "2")
    refresh()
    [pending] = dividends(client)
    assert pending["status"] == "pending" and pending["amount"] == 20
    url = f"/api/dividends/{pending['id']}"

    # A corrected pending dividend keeps the correction through refreshes, and pays when its date has come.
    later = (today + timedelta(days=30)).isoformat()
    assert client.put(url, json={"amount": 19, "pay_date": later}).json()["pay_date_estimated"] is False
    refresh()
    assert dividends(client)[0]["amount"] == 19 and dividends(client)[0]["pay_date"] == later
    assert client.put(url, json={"amount": 19, "pay_date": today.isoformat()}).json()["status"] == "paid"
    assert cash(client) == 19

    # Once paid, a new amount moves the cash and the ledger by the difference.
    assert client.put(url, json={"amount": 17.5, "pay_date": later}).status_code == 400
    assert client.put(url, json={"amount": 17.5, "pay_date": today.isoformat()}).status_code == 200
    [entry] = [t for t in ledger(client) if t["kind"] == "dividend"]
    assert cash(client) == 17.5 and entry["amount"] == entry["cash_change"] == 17.5

    # Removing it needs the cash to still be there.
    money = holdings_by_ticker(client)["CASH"]
    trade(client, money["id"], side="sell", quantity=10)
    refused = client.delete(url)
    assert refused.status_code == 400 and "only $7.50 in cash" in refused.json()["detail"]
    trade(client, money["id"], side="buy", quantity=10)
    assert client.delete(url).status_code == 204
    refresh()
    assert cash(client) == 0 and dividends(client) == []
    assert "dividend" not in [t["kind"] for t in ledger(client)]
    assert client.delete(url).status_code == 404


def test_crypto_and_cash_cannot_reinvest(client, market, today):
    market["BTC-USD"] = [Quote(today, Decimal("90000"))]
    for body in ({"ticker": "BTC", "asset_type": "crypto"}, {"asset_type": "cash"}):
        created = client.post("/api/holdings", json={**body, "quantity": 1, "reinvest_dividends": True}).json()
        assert created["reinvest_dividends"] is False


def test_other_households_and_viewers(client, people, market, today):
    account = brokerage(client)
    market["KO"] = [Quote(today, Decimal("70"))]
    own(client, "KO", 100, account)
    market["KO"] = going_ex(today - timedelta(days=3), "0.50", today)
    refresh()
    url = f"/api/dividends/{dividends(client)[0]['id']}"
    body = {"amount": 1, "pay_date": today.isoformat()}

    stranger, viewer = people.add("stranger@example.com"), people.add("viewer@example.com")
    home = people.local["household_id"]
    people.share_household(home, viewer, "viewer")
    people.act_as(stranger)
    assert dividends(client) == []
    assert client.put(url, json=body).status_code == 404 and client.delete(url).status_code == 404
    people.act_as(viewer)
    headers = {"X-Household-Id": str(home)}
    assert len(client.get("/api/dividends", headers=headers).json()) == 1
    assert client.put(url, json=body, headers=headers).status_code == 403
    assert client.delete(url, headers=headers).status_code == 403


def test_one_household_failing_does_not_stop_the_rest(client, people, market, today, monkeypatch):
    from app.services import dividends as service

    account = brokerage(client)
    market["KO"] = [Quote(today, Decimal("70"))]
    own(client, "KO", 100, account)
    broken = people.add("broken@example.com")["household_id"]
    market["KO"] = going_ex(today - timedelta(days=3), "0.50", today)
    real = service.process_household
    seen = []

    def process(db, household_id):
        seen.append(household_id)
        if len(seen) == 1:
            raise RuntimeError("boom")
        real(db, household_id)

    monkeypatch.setattr(service, "process_household", process)
    refresh()
    assert broken in seen and len(seen) == 2
    refresh()
    assert cash(client) == 50


@pytest.mark.parametrize("days_off,period", [(1, "7d"), (12, "1mo"), (60, "3mo"), (200, "1y")])
def test_refresh_reaches_back_over_a_gap(client, days_off, period):
    with system_session() as db:
        db.add(PriceQuote(ticker="KO", date=datetime.now(timezone.utc).date() - timedelta(days=days_off), close=70))
        db.commit()
        assert prices._refresh_period(db, "KO") == period


def test_export_keeps_dividends(client, people, market, today):
    account = brokerage(client)
    for ticker in ("KO", "PEP"):
        market[ticker] = [Quote(today, Decimal("70"))]
        own(client, ticker, 100, account, reinvest_dividends=ticker == "PEP")
    market["KO"] = going_ex(today - timedelta(days=3), "0.50", today)
    market["PEP"] = going_ex(today - timedelta(days=3), "1", today + timedelta(days=4))
    refresh()
    exported = client.get("/api/export/household").content

    def seen():
        return [{k: v for k, v in d.items() if k not in ("id", "account_id")} for d in dividends(client)]

    before = seen()
    assert [d["status"] for d in before] == ["pending", "paid"]
    people.act_as(people.add("new@example.com"))
    result = client.post("/api/import", files={"file": ("export.json", exported, "application/json")})
    assert result.status_code == 200, result.text
    assert seen() == before
    refresh()  # nothing is paid twice, and the pending one survives
    assert seen() == before and cash(client) == 50
    with system_session() as db:
        assert db.query(DividendPayment).count() == 4
