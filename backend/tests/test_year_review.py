"""Year in review: the year's income and expenses, net worth change, dividends and realized gains."""

import io
from datetime import date
from decimal import Decimal

import pdfplumber
import pytest

from app import tenancy
from app.database import system_session
from app.models import DividendPayment, Household, InvestmentTransaction, Transaction


@pytest.fixture
def today(client, monkeypatch):
    """Moves the household's today. Starts on July 15, 2026."""
    def move(day: date):
        monkeypatch.setattr(tenancy, "today_in", lambda tz: day)

    with system_session() as db:
        db.query(Household).one().dividends_since = date(2020, 1, 1)
        db.commit()
    move(date(2026, 7, 15))
    return move


def review(client, year=2026) -> dict:
    response = client.get(f"/api/year-review?year={year}")
    assert response.status_code == 200, response.text
    return response.json()


def add(client, category, day, amount, **extra):
    body = {"date": day, "description": "x", "amount": amount, "category_id": category, **extra}
    assert client.post("/api/transactions", json=body).status_code == 201


def account(client, name, kind="asset", subtype="checking") -> int:
    return client.post("/api/accounts", json={"name": name, "kind": kind, "subtype": subtype}).json()["id"]


def balances(client, month, values: dict):
    body = {"balances": [{"account_id": i, "balance": b} for i, b in values.items()]}
    assert client.put(f"/api/balance-sheet?month={month}", json=body).status_code == 200


def pdf_text(client, year=2026) -> str:
    response = client.get(f"/api/year-review/pdf?year={year}")
    assert response.status_code == 200 and response.headers["content-type"] == "application/pdf"
    with pdfplumber.open(io.BytesIO(response.content)) as pdf:
        return "\n".join(p.extract_text() for p in pdf.pages)


def test_empty_household(client, today):
    r = review(client)
    assert r["totals"] == {"income": 0, "expenses": 0, "net": 0, "savings_rate": None}
    assert r["net_worth"] is None and r["investments"] == [] and r["realized_gain"] is None and r["years"] == []
    assert len(r["months"]) == 7
    assert "2026 year in review" in pdf_text(client)
    # A year that hasn't started has nothing in it.
    assert review(client, 2027)["months"] == []


def test_income_and_expenses_through_the_current_month(client, today, category_id):
    salary, housing = category_id("Salary"), category_id("Housing")
    add(client, salary, "2026-01-05", 5000)
    add(client, housing, "2026-01-06", 3000)
    add(client, salary, "2026-07-01", 3000)
    add(client, salary, "2025-12-31", 999)
    add(client, salary, "2026-08-01", 777)  # next month, so not yet
    r = review(client)
    assert r["totals"] == {"income": 8000, "expenses": 3000, "net": 5000, "savings_rate": 0.625}
    assert [m["month"] for m in r["months"] if m["recorded"]] == ["2026-01", "2026-07"]
    assert r["years"] == [2026, 2025] and not r["is_complete"] and r["through"] == "2026-07-15"
    text = pdf_text(client)
    assert "$8,000.00" in text and "62.5%" in text and "through July 15, 2026" in text


def test_matches_the_income_statement_in_statement_months(client, today, category_id):
    add(client, category_id("Salary"), "2026-03-02", 100)
    add(client, category_id("Salary"), "2026-03-03", 4000)
    with system_session() as db:
        db.query(Transaction).filter(Transaction.amount == 4000).one().source = "statement"
        db.commit()
    assert review(client)["totals"]["income"] == 4000
    assert client.get("/api/income-statement?month=2026-03").json()["total_income"] == 4000


def test_last_year_is_compared_only_when_both_are_full(client, today, category_id):
    salary = category_id("Salary")
    for month in range(1, 13):
        add(client, salary, f"2025-{month:02d}-10", 100)
        add(client, salary, f"2026-{month:02d}-10", 200)
    assert review(client)["previous"] is None  # 2026 isn't over
    today(date(2027, 1, 2))
    assert review(client)["previous"]["income"] == 1200
    assert review(client, 2025)["previous"] is None  # nothing in 2024


def test_net_worth_from_december_to_the_last_filled_in_month(client, today):
    checking, broker = account(client, "Checking"), account(client, "Broker", subtype="brokerage")
    loan = account(client, "Loan", "liability", "auto_loan")
    balances(client, "2025-12", {checking: 1000, loan: 500})
    balances(client, "2026-05", {checking: 1500, loan: 400, broker: 2000})
    balances(client, "2026-06", {checking: 1800, loan: 300, broker: 2100})
    today(date(2026, 8, 3))
    balances(client, "2026-07", {broker: 2200})  # only one of three entered, two months in a row
    balances(client, "2026-08", {broker: 2200})
    nw = review(client)["net_worth"]
    assert (nw["start_month"], nw["end_month"]) == ("2025-12", "2026-06")
    assert (nw["start"], nw["end"]) == (500, 3600)
    assert nw["groups"] == [
        {"name": "Cash", "start": 1000, "end": 1800},
        {"name": "Investments", "start": 0, "end": 2100},
        {"name": "Liabilities", "start": 500, "end": 300},
    ]
    assert nw["new_accounts"] == ["Broker"]
    assert nw["latest_month"] == "2026-08" and nw["missing_accounts"] == ["Checking", "Loan"]
    assert "+620.0%" in pdf_text(client)
    assert "Balances for August 2026 are still missing for Checking, Loan" in pdf_text(client)
    # An archived account without a balance doesn't hold the month back.
    client.patch(f"/api/accounts/{checking}", json={"is_archived": True})
    client.patch(f"/api/accounts/{loan}", json={"is_archived": True})
    assert review(client)["net_worth"]["end_month"] == "2026-08"


def test_account_balances_by_month(client, today):
    checking, loan = account(client, "Checking"), account(client, "Loan", "liability", "auto_loan")
    closed, empty = account(client, "Closed"), account(client, "Empty")
    balances(client, "2025-11", {checking: 1})
    balances(client, "2025-12", {checking: 1000, closed: 70})
    balances(client, "2026-02", {checking: 1500, loan: 9000, empty: 0})
    r = review(client)
    assert [(a["name"], a["kind"]) for a in r["accounts"]] == [("Loan", "liability"), ("Checking", "asset")]
    assert r["accounts"][1]["points"] == [
        {"month": "2025-12", "balance": 1000}, {"month": "2026-01", "balance": None},
        {"month": "2026-02", "balance": 1500},
    ]
    assert review(client, 2027)["accounts"] == []


def test_every_account_at_the_end_of_the_year(client, today):
    checking, house = account(client, "Checking"), account(client, "House", subtype="real_estate")
    broker, loan = account(client, "Broker", subtype="brokerage"), account(client, "Loan", "liability", "auto_loan")
    account(client, "Never used")
    assert review(client)["year_end"] is None
    balances(client, "2026-06", {checking: 1000, house: 5000, broker: 300, loan: 900})
    balances(client, "2026-07", {checking: 1100})
    # No December yet: the last month filled in.
    assert review(client)["year_end"]["as_of"] == "2026-06-30"
    today(date(2026, 12, 31))
    balances(client, "2026-12", {checking: 2000, broker: 400, loan: 700})
    for day in (date(2026, 12, 31), date(2027, 2, 1)):
        today(day)
        end = review(client)["year_end"]
        assert (end["month"], end["as_of"]) == ("2026-12", "2026-12-31")
        assert [(g["name"], g["total"], [(a["name"], a["balance"]) for a in g["accounts"]]) for g in end["groups"]] == [
            ("Cash", 2000, [("Checking", 2000)]), ("Investments", 400, [("Broker", 400)]),
            ("Other assets", 0, [("House", None)]), ("Liabilities", 700, [("Loan", 700)]),
        ]
        assert (end["assets"], end["net_worth"]) == (2400, 1700)
    text = pdf_text(client)
    assert "Account balances as of December 31, 2026" in text
    for line in ("Checking $2,000.00", "Broker $400.00", "House Not entered", "Total assets $2,400.00",
                 "Loan $700.00", "Net worth $1,700.00"):
        assert line in text
    # Archived since, but it still had a balance that December. One without a balance drops off.
    for i in (broker, house):
        client.patch(f"/api/accounts/{i}", json={"is_archived": True})
    assert [g["name"] for g in review(client)["year_end"]["groups"]] == ["Cash", "Investments", "Liabilities"]
    today(date(2026, 12, 10))
    assert review(client)["year_end"]["as_of"] == "2026-12-10"


def test_net_worth_without_last_december(client, today):
    checking = account(client, "Checking")
    balances(client, "2026-03", {checking: 100})
    nw = review(client)["net_worth"]
    assert nw["start_month"] == nw["end_month"] == "2026-03" and nw["new_accounts"] == []
    text = pdf_text(client)
    assert "Net worth $100.00\n" in text and "Changes include" not in text
    assert review(client, 2027)["net_worth"] is None


def test_dividends_and_realized_gains(client, today):
    with system_session() as db:
        household = db.query(Household).one().id

        def dividend(ticker, pay_date, amount, status):
            db.add(DividendPayment(
                household_id=household, ticker=ticker, asset_type="stock", ex_date=pay_date, pay_date=pay_date,
                pay_date_estimated=False, shares=1, per_share=Decimal(amount), amount=Decimal(amount), status=status))

        def sell(ticker, day, amount, gain):
            db.add(InvestmentTransaction(
                household_id=household, date=day, kind="sell", asset_type="stock", ticker=ticker, quantity=1,
                price=Decimal(amount), amount=Decimal(amount), realized_gain=gain and Decimal(gain)))

        dividend("KO", date(2026, 2, 1), "10.50", "paid")
        dividend("KO", date(2026, 5, 1), "11", "paid")
        dividend("KO", date(2025, 11, 1), "9", "paid")
        dividend("KO", date(2026, 7, 14), "50", "removed")
        dividend("PG", date(2026, 7, 20), "12", "pending")
        sell("F", date(2026, 3, 1), "100", "-20")
        sell("F", date(2026, 3, 2), "60", None)
        sell("F", date(2026, 3, 3), "90", "5")
        db.commit()
    r = review(client)
    assert r["dividends"] == 21.5 and r["realized_gain"] == -15
    assert r["investments"] == [
        {"ticker": "KO", "asset_type": "stock", "dividends": 21.5, "sales": 0, "realized_gain": None,
         "sales_without_cost": 0},
        {"ticker": "F", "asset_type": "stock", "dividends": 0, "sales": 250, "realized_gain": -15,
         "sales_without_cost": 1},
    ]
    assert r["dividends_since"] is None and r["ledger_since"] == "2026-03-01"
    text = pdf_text(client)
    assert "($15.00)" in text and "1 sale has no gain" in text and "March 1, 2026" in text


def test_largest_unexpected_items(client, today, category_id):
    misc, other = category_id("Miscellaneous"), category_id("Other Income")
    for i, amount in enumerate([50, 900, 20, 300, 700, 10, 400], start=1):
        add(client, misc, f"2026-0{i}-05", amount, is_unexpected=True, description=f"Item {i}")
    add(client, misc, "2026-02-05", 5000)  # not unexpected
    add(client, misc, "2025-02-05", 6000, is_unexpected=True)
    add(client, misc, "2026-08-05", 7000, is_unexpected=True)  # next month
    add(client, other, "2026-04-05", 250, is_unexpected=True, description="Refund")
    r = review(client)
    assert [i["amount"] for i in r["largest_expenses"]] == [900, 700, 400, 300, 50, 20, 10]
    assert r["largest_expenses"][0]["description"] == "Item 2" and r["largest_expenses"][0]["category"] == "Miscellaneous"
    assert [i["description"] for i in r["largest_income"]] == ["Refund"]
    text = pdf_text(client)
    assert "Largest unexpected expenses" in text and "Item 2 Miscellaneous February $900.00" in text

    # An imported item counts in a statement month, and not once the month uses manual entries. Manual ones always do.
    with system_session() as db:
        db.query(Transaction).filter(Transaction.description == "Item 2").one().source = "statement"
        db.commit()
    add(client, misc, "2026-02-06", 800, is_unexpected=True)
    assert [i["amount"] for i in review(client)["largest_expenses"]][:3] == [900, 800, 700]
    client.put("/api/income-statement/totals-from", json={"month": "2026-02", "totals_from": "manual"})
    assert [i["amount"] for i in review(client)["largest_expenses"]][:3] == [800, 700, 400]


def test_only_the_ten_largest(client, today, category_id):
    for amount in range(1, 13):
        add(client, category_id("Miscellaneous"), "2026-01-05", amount, is_unexpected=True)
    assert [i["amount"] for i in review(client)["largest_expenses"]] == list(range(12, 2, -1))


def test_year_notes(client, today, people):
    def save(notes, year=2026, **kwargs):
        return client.put("/api/year-review/notes", json={"year": year, "notes": notes}, **kwargs).status_code

    assert review(client)["notes"] is None
    assert save("  Paid off <the> car & more\n\nNew job  ") == 204
    assert review(client)["notes"] == "Paid off <the> car & more\n\nNew job"
    assert review(client, 2025)["notes"] is None
    text = pdf_text(client)
    assert "Notes\nPaid off <the> car & more\nNew job" in text
    assert save("Updated") == 204 and review(client)["notes"] == "Updated"
    assert save("x" * 20001) == 422 and save("x", year=1) == 422

    # Each household has its own, and a viewer can read but not write them.
    other, mine = people.add("other@example.com"), people.local["household_id"]
    people.share_household(mine, other, "viewer")
    people.act_as(other)
    shared = {"X-Household-Id": str(mine)}
    assert review(client)["notes"] is None and save("Theirs") == 204
    assert client.get("/api/year-review?year=2026", headers=shared).json()["notes"] == "Updated"
    assert save("Changed", headers=shared) == 403
    people.act_as(None)
    assert review(client)["notes"] == "Updated"

    assert save("   ") == 204 and review(client)["notes"] is None and "Notes" not in pdf_text(client)


def test_only_the_households_own_figures(client, today, category_id, people):
    add(client, category_id("Salary"), "2026-01-05", 5000)
    balances(client, "2026-01", {account(client, "Mine"): 10})
    other = people.add("other@example.com")
    mine = people.local["household_id"]
    people.act_as(other)
    r = review(client)
    assert r["totals"]["income"] == 0 and r["net_worth"] is None and r["years"] == []
    assert client.get("/api/year-review?year=2026", headers={"X-Household-Id": str(mine)}).status_code == 404
    # A viewer can read it and download it.
    people.act_as(None)
    people.share_household(mine, other, "viewer")
    people.act_as(other)
    shared = {"X-Household-Id": str(mine)}
    assert client.get("/api/year-review?year=2026", headers=shared).json()["totals"]["income"] == 5000
    assert client.get("/api/year-review/pdf?year=2026", headers=shared).status_code == 200
