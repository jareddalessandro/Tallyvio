"""The price providers, against a fake Tiingo and a fake yfinance (no network)."""

from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.config import settings
from app.services import prices
from app.services.prices import Quote


class FakeResponse:
    def __init__(self, status: int, body):
        self.status_code = status
        self._body = body

    def json(self):
        return self._body


@pytest.fixture
def tiingo(monkeypatch):
    """Tiingo turned on; `calls` records each request, `answers` maps URL suffix to (status, body)."""
    monkeypatch.setattr(settings, "price_provider", "tiingo")
    monkeypatch.setattr(settings, "tiingo_api_key", "test-key")
    calls, answers = [], {}

    def get(url, params=None, headers=None, timeout=None):
        calls.append({"url": url, "params": params, "headers": headers})
        for suffix, answer in answers.items():
            if url.endswith(suffix):
                return FakeResponse(*answer)
        return FakeResponse(404, {"detail": "Not found"})

    monkeypatch.setattr(prices.httpx, "get", get)
    return calls, answers


def test_stock_closes(tiingo):
    calls, answers = tiingo
    answers["/tiingo/daily/brk-b/prices"] = (200, [
        {"date": "2026-10-30T00:00:00.000Z", "close": 470.12, "adjClose": 470.12},
        {"date": "2026-10-29T00:00:00.000Z", "close": 468.5},
    ])
    assert prices.fetch_history("BRK-B", "7d") == [
        Quote(date(2026, 10, 29), Decimal("468.5")),
        Quote(date(2026, 10, 30), Decimal("470.12")),
    ]
    assert calls[0]["headers"]["Authorization"] == "Token test-key"
    assert "startDate" in calls[0]["params"]


def test_crypto_closes(tiingo):
    calls, answers = tiingo
    answers["/tiingo/crypto/prices"] = (200, [
        {"ticker": "btcusd", "priceData": [{"date": "2026-10-31T00:00:00+00:00", "close": 70123.456789}]},
    ])
    assert prices.fetch_history("BTC-USD", "1y") == [Quote(date(2026, 10, 31), Decimal("70123.456789"))]
    assert calls[0]["params"]["tickers"] == "btcusd" and calls[0]["params"]["resampleFreq"] == "1day"


def test_tiingo_dividend_moves_the_previous_close(tiingo):
    _, answers = tiingo
    answers["/tiingo/daily/vxus/prices"] = (200, [
        {"date": "2026-12-17T00:00:00.000Z", "close": 78.53, "divCash": 0.0},
        {"date": "2026-12-18T00:00:00.000Z", "close": 77.015, "divCash": 1.5292},
    ])
    assert prices.fetch_history("VXUS", "7d") == [
        Quote(date(2026, 12, 17), Decimal("78.53")),
        Quote(date(2026, 12, 18), Decimal("77.015"), Decimal("77.0008"), Decimal("1.5292")),
    ]


def test_unknown_ticker_has_no_data(tiingo):
    assert prices.fetch_history("NOPE", "1y") == []


def test_errors(tiingo, monkeypatch):
    _, answers = tiingo
    answers["/tiingo/daily/aapl/prices"] = (429, {"detail": "Too many requests"})
    with pytest.raises(prices.PriceFetchError, match="429"):
        prices.fetch_history("AAPL", "7d")

    def down(*args, **kwargs):
        raise httpx.ConnectError("no route")

    monkeypatch.setattr(prices.httpx, "get", down)
    with pytest.raises(prices.PriceFetchError, match="no route"):
        prices.fetch_history("AAPL", "7d")

    monkeypatch.setattr(settings, "tiingo_api_key", None)
    with pytest.raises(prices.PriceFetchError, match="TIINGO_API_KEY"):
        prices.fetch_history("AAPL", "7d")


def test_period_start():
    today = date(2026, 11, 2)
    assert prices._period_start("7d", today) == date(2026, 10, 26)
    assert prices._period_start("1y", today) == date(2025, 11, 1)
    with pytest.raises(ValueError):
        prices._period_start("forever", today)


NY = ZoneInfo("America/New_York")


@pytest.fixture
def yahoo(monkeypatch):
    """A fake yfinance.Ticker: set `bars` (date, close, dividend) and `info`, the quote summary."""
    import pandas as pd
    import yfinance

    monkeypatch.setattr(settings, "price_provider", "yahoo")
    fake = {"bars": [], "info": {}}

    class Ticker:
        def __init__(self, ticker):
            self.ticker = ticker
            self.fast_info = {"last_price": None}

        def history(self, period, interval, auto_adjust):
            index = pd.DatetimeIndex([pd.Timestamp(d).tz_localize(NY) for d, _, _ in fake["bars"]])
            return pd.DataFrame(
                {"Close": [c for _, c, _ in fake["bars"]], "Dividends": [v for _, _, v in fake["bars"]]},
                index=index,
            )

        @property
        def info(self):
            if isinstance(fake["info"], Exception):
                raise fake["info"]
            return fake["info"]

    monkeypatch.setattr(yfinance, "Ticker", Ticker)
    return fake


def _quote_info(previous_close: float, day: date) -> dict:
    session = datetime(day.year, day.month, day.day, 12, 58, tzinfo=NY)
    return {"regularMarketPreviousClose": previous_close, "regularMarketTime": int(session.timestamp()),
            "exchangeTimezoneName": "America/New_York"}


def test_yahoo_ex_dividend_day_uses_the_quotes_previous_close(yahoo):
    # On the ex-date Yahoo's daily bars don't show the dividend yet; its quote's previous close does.
    yahoo["bars"] = [(date(2026, 12, 17), 78.529999, 0.0), (date(2026, 12, 18), 77.015, 0.0)]
    yahoo["info"] = _quote_info(77.0008, date(2026, 12, 18))
    assert prices.fetch_history("VXUS", "7d") == [
        Quote(date(2026, 12, 17), Decimal("78.529999")),
        Quote(date(2026, 12, 18), Decimal("77.015"), Decimal("77.0008")),
    ]


def test_yahoo_dividend_in_the_daily_bars(yahoo):
    yahoo["bars"] = [(date(2026, 12, 17), 78.53, 0.0), (date(2026, 12, 18), 77.015, 1.5292),
                     (date(2026, 12, 21), 77.5, 0.0)]
    yahoo["info"] = _quote_info(77.015, date(2026, 12, 21))
    assert [q.previous_close for q in prices.fetch_history("VXUS", "7d")] == [None, Decimal("77.0008"), None]


@pytest.mark.parametrize("info", [
    _quote_info(78.53, date(2026, 12, 18)),  # no dividend: the quote agrees with yesterday's close
    _quote_info(78.5295, date(2026, 12, 18)),  # under a tenth of a cent is rounding
    _quote_info(77.0008, date(2026, 12, 17)),  # the quote is for another session
    _quote_info(40.0, date(2026, 12, 18)),  # an unbelievable drop
    {},
    RuntimeError("Yahoo said no"),
])
def test_yahoo_previous_close_only_when_it_is_a_dividend(yahoo, info):
    yahoo["bars"] = [(date(2026, 12, 17), 78.53, 0.0), (date(2026, 12, 18), 77.015, 0.0)]
    yahoo["info"] = info
    assert [q.previous_close for q in prices.fetch_history("VXUS", "7d")] == [None, None]


def test_yahoo_crypto_skips_the_quote(yahoo):
    yahoo["bars"] = [(date(2026, 12, 17), 44772.5, 0.0), (date(2026, 12, 18), 45637.1, 0.0)]
    yahoo["info"] = _quote_info(44000.0, date(2026, 12, 18))
    assert [q.previous_close for q in prices.fetch_history("BTC-USD", "7d")] == [None, None]


@pytest.mark.parametrize("ex,expected", [
    (date(2026, 12, 18), date(2027, 1, 4)),
    (date(2027, 3, 18), None),  # Yahoo has moved on to the next dividend
])
def test_yahoo_dividend_amount_and_pay_date(yahoo, ex, expected):
    yahoo["bars"] = [(date(2026, 12, 17), 78.53, 0.0), (date(2026, 12, 18), 77.015, 1.5292)]
    utc = ZoneInfo("UTC")
    yahoo["info"] = {
        "exDividendDate": int(datetime(ex.year, ex.month, ex.day, tzinfo=utc).timestamp()),
        "dividendDate": int(datetime(2027, 1, 4, tzinfo=utc).timestamp()),
    }
    quote = prices.fetch_history("VXUS", "7d")[-1]
    assert quote.dividend == Decimal("1.5292") and quote.pay_date == expected
