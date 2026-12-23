"""Daily prices from a market-data provider (PRICE_PROVIDER), and the refresh runs that store them.

Everything else calls fetch_history, so providers can be swapped without touching the rest of the app.
"yahoo" (yfinance, unofficial and for personal use) is the default so an offline install works with no
account; "tiingo" needs TIINGO_API_KEY. Showing prices to other people generally needs a provider plan
that allows display or redistribution; see .env.example.
"""

import logging
import re
import warnings
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import NamedTuple
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.config import settings
from app.models import AssetType, Dividend, Holding, InvestmentTransaction, InvestmentTxnKind, PriceQuote, PriceRefreshRun

log = logging.getLogger(__name__)

TIINGO_URL = "https://api.tiingo.com"
# Crypto tickers are stored like BTC-USD (normalize_ticker); share classes like BRK-B aren't crypto.
CRYPTO_RE = re.compile(r"^([A-Z0-9]+)-(USD|USDT|USDC|EUR|GBP|BTC|ETH)$")


# A dividend-adjusted previous close more than this far below the day before's close is treated as bad data.
MAX_DIVIDEND_SHARE = Decimal("0.2")


class PriceFetchError(Exception):
    pass


class Quote(NamedTuple):
    date: date
    close: Decimal
    # The close this day's change is measured from, when it isn't the day before's close (a dividend went ex
    # this day; see PriceQuote.previous_close). None means the day before's close.
    previous_close: Decimal | None = None
    # Dividend per share going ex this day, and when it's paid if the provider says.
    dividend: Decimal | None = None
    pay_date: date | None = None


def fetch_history(ticker: str, period: str) -> list[Quote]:
    """Daily closes for a ticker, oldest first. period is like '7d' or '1y'."""
    if settings.price_provider == "tiingo":
        return _tiingo_history(ticker, period)
    return _yahoo_history(ticker, period)


def _period_start(period: str, today: date | None = None) -> date:
    today = today or datetime.now(timezone.utc).date()
    match = re.fullmatch(r"(\d+)(d|mo|y)", period)
    if not match:
        raise ValueError(f"Unknown period {period!r}")
    n, unit = int(match[1]), match[2]
    days = n if unit == "d" else n * 31 if unit == "mo" else n * 366
    return today - timedelta(days=days)


def _decimal(value) -> Decimal:
    return Decimal(str(round(float(value), 6)))


def _less_dividend(close_before: Decimal, dividend) -> Decimal | None:
    """The day before's close less a dividend going ex today, or None if there's no (believable) dividend."""
    if not dividend or float(dividend) <= 0:
        return None
    dividend = _decimal(dividend)
    # Under a tenth of a cent is rounding between the two sources, not a dividend.
    if dividend < Decimal("0.001") or dividend > close_before * MAX_DIVIDEND_SHARE:
        return None
    return close_before - dividend


def _tiingo_history(ticker: str, period: str) -> list[tuple[date, Decimal]]:
    if not settings.tiingo_api_key:
        raise PriceFetchError(f"{ticker}: TIINGO_API_KEY isn't set")
    headers = {"Authorization": f"Token {settings.tiingo_api_key}", "Content-Type": "application/json"}
    start = _period_start(period).isoformat()
    crypto = CRYPTO_RE.match(ticker)
    try:
        if crypto:
            response = httpx.get(
                f"{TIINGO_URL}/tiingo/crypto/prices",
                params={"tickers": f"{crypto[1]}{crypto[2]}".lower(), "startDate": start, "resampleFreq": "1day"},
                headers=headers,
                timeout=20,
            )
        else:
            response = httpx.get(
                f"{TIINGO_URL}/tiingo/daily/{ticker.lower()}/prices",
                params={"startDate": start},
                headers=headers,
                timeout=20,
            )
    except httpx.HTTPError as exc:
        raise PriceFetchError(f"{ticker}: {exc}") from exc
    if response.status_code == 404:
        return []  # Tiingo doesn't know the ticker
    if response.status_code != 200:
        raise PriceFetchError(f"{ticker}: Tiingo answered {response.status_code}")
    data = response.json()
    rows = (data[0].get("priceData", []) if data else []) if crypto else data
    days = {}
    for row in rows:
        if row.get("close") is not None:
            # Dates come as ISO timestamps (UTC midnight for crypto days, like Yahoo's).
            days[date.fromisoformat(row["date"][:10])] = (_decimal(row["close"]), row.get("divCash"))
    quotes: list[Quote] = []
    for d, (close, dividend) in sorted(days.items()):
        # divCash is the dividend going ex that day; the change is measured from yesterday's close less it.
        reference = _less_dividend(quotes[-1].close, dividend) if quotes else None
        quotes.append(Quote(d, close, reference, _decimal(dividend) if reference is not None else None))
    return quotes


def _yahoo_history(ticker: str, period: str) -> list[Quote]:
    # Imported here so installs on another provider don't load pandas and yfinance (memory on small servers).
    import pandas as pd
    import yfinance as yf

    # yfinance triggers pandas deprecation warnings on every call; they aren't actionable here.
    warnings.filterwarnings("ignore", module="yfinance")
    try:
        t = yf.Ticker(ticker)
        df = t.history(period=period, interval="1d", auto_adjust=False)
        if df is None or df.empty or "Close" not in df:
            return []
        closes = df["Close"].copy()
        # Yahoo often leaves today's daily close empty for hours after the bell;
        # fill it from the live quote so the daily refresh captures today's price.
        if pd.isna(closes.iloc[-1]):
            last_price = t.fast_info["last_price"]
            if last_price:
                closes.iloc[-1] = last_price
        dividends = df["Dividends"] if "Dividends" in df else None
    except Exception as exc:  # yfinance raises a variety of exception types
        raise PriceFetchError(f"{ticker}: {exc}") from exc

    # These are actual closes (auto_adjust=False), so on the day a dividend goes ex the price drops by it.
    # Measure that day's change from yesterday's close less the dividend, as brokers do.
    quotes: list[Quote] = []
    for ts, val in closes.dropna().items():
        dividend = dividends.get(ts) if dividends is not None else None
        reference = _less_dividend(quotes[-1].close, dividend) if quotes else None
        quotes.append(Quote(ts.date(), _decimal(val), reference, _decimal(dividend) if reference is not None else None))
    if len(quotes) >= 2 and quotes[-1].previous_close is None and not CRYPTO_RE.match(ticker):
        # The daily bars usually only show a dividend from the next day on, but the quote's previous close
        # is adjusted on the ex-date itself.
        reference = _yahoo_reference_close(t, quotes[-1].date, quotes[-2].close)
        if reference is not None:
            quotes[-1] = quotes[-1]._replace(previous_close=reference)
    last_ex = max((i for i, q in enumerate(quotes) if q.dividend is not None), default=None)
    if last_ex is not None:
        quotes[last_ex] = quotes[last_ex]._replace(pay_date=_yahoo_pay_date(t, quotes[last_ex].date))
    return quotes


def _yahoo_pay_date(t, ex_date: date) -> date | None:
    """When the dividend that went ex on `ex_date` is paid. Yahoo gives it for stocks, not funds, and only
    for the latest (or next) dividend. Best effort: without it the date is estimated."""
    try:
        info = t.info
        ex, pay = info.get("exDividendDate"), info.get("dividendDate")
        if not ex or not pay:
            return None
        # Both are midnight UTC.
        ex, pay = (datetime.fromtimestamp(v, timezone.utc).date() for v in (ex, pay))
        return pay if ex == ex_date and ex <= pay <= ex + timedelta(days=120) else None
    except Exception as exc:  # yfinance raises a variety of exception types
        log.info("No dividend date from Yahoo's quote: %s", exc)
        return None


def _yahoo_reference_close(t, day: date, close_before: Decimal) -> Decimal | None:
    """Yahoo's previous close for the trading day `day`, if it's below the day before's close (a dividend),
    or None. Best effort: the price is still stored without it."""
    try:
        info = t.info
        reference, market_time = info.get("regularMarketPreviousClose"), info.get("regularMarketTime")
        if not reference or not market_time:
            return None
        zone = ZoneInfo(info.get("exchangeTimezoneName") or "America/New_York")
        if datetime.fromtimestamp(market_time, zone).date() != day:
            return None  # the quote is for another session than the latest bar
        return _less_dividend(close_before, close_before - _decimal(reference))
    except Exception as exc:  # yfinance raises a variety of exception types
        log.info("No previous close from Yahoo's quote: %s", exc)
        return None


def store_quotes(db: Session, ticker: str, quotes: list[Quote]) -> None:
    if not quotes:
        return
    rows = [Quote(*q) for q in quotes]
    stmt = insert(PriceQuote).values(
        [{"ticker": ticker, "date": q.date, "close": q.close, "previous_close": q.previous_close} for q in rows]
    )
    stmt = stmt.on_conflict_do_update(
        index_elements=["ticker", "date"],
        set_={
            "close": stmt.excluded.close,
            # A later fetch may not know about the dividend (Yahoo's quote has moved on); keep what was found.
            "previous_close": func.coalesce(stmt.excluded.previous_close, PriceQuote.previous_close),
        },
    )
    db.execute(stmt)
    dividends = [
        {"ticker": ticker, "ex_date": q.date, "amount": q.dividend, "pay_date": q.pay_date}
        for q in rows
        if q.dividend is not None
    ]
    if dividends:
        stmt = insert(Dividend).values(dividends)
        stmt = stmt.on_conflict_do_update(
            index_elements=["ticker", "ex_date"],
            set_={
                "amount": stmt.excluded.amount,
                # Yahoo moves on to the next dividend's date; keep the one already found.
                "pay_date": func.coalesce(stmt.excluded.pay_date, Dividend.pay_date),
            },
        )
        db.execute(stmt)


def _refresh_period(db: Session, ticker: str) -> str:
    """How far back to fetch: a week normally, further if the app was off for longer, so no closes or
    dividends are missed in the gap."""
    last = db.scalar(select(func.max(PriceQuote.date)).where(PriceQuote.ticker == ticker))
    if last is None:
        return "1y"
    gap = (datetime.now(timezone.utc).date() - last).days
    return "7d" if gap <= 5 else "1mo" if gap <= 21 else "3mo" if gap <= 75 else "1y"


def _recently_sold(db: Session, household_id: int | None) -> set[str]:
    """Tickers sold in the last two weeks: one sold on or after its ex-date still earns that dividend, which
    the provider may only list a day later."""
    query = select(InvestmentTransaction.ticker).where(
        InvestmentTransaction.kind == InvestmentTxnKind.sell,
        InvestmentTransaction.asset_type.in_([AssetType.stock, AssetType.etf]),
        InvestmentTransaction.date >= datetime.now(timezone.utc).date() - timedelta(days=14),
    )
    if household_id is not None:
        query = query.where(InvestmentTransaction.household_id == household_id)
    return set(db.scalars(query))


def has_quotes(db: Session, ticker: str) -> bool:
    return db.scalar(select(PriceQuote.id).where(PriceQuote.ticker == ticker).limit(1)) is not None


def load_ticker(db: Session, ticker: str) -> bool:
    """Backfill a year of history for a newly added ticker. Returns False if the ticker has no data."""
    if has_quotes(db, ticker):
        return True
    quotes = fetch_history(ticker, "1y")
    store_quotes(db, ticker, quotes)
    return bool(quotes)


def refresh_all(db: Session, household_id: int | None = None) -> PriceRefreshRun:
    """Fetch recent closes for one household's tickers, or (household_id None, the scheduled run) everyone's,
    then add dividends that are due and update synced account balances."""
    from app.services.dividends import process_dividends
    from app.services.portfolio import finalize_previous_month, sync_account_snapshots

    run = PriceRefreshRun(status="running", household_id=household_id)
    db.add(run)
    db.commit()

    query = select(Holding.ticker).where(Holding.asset_type != AssetType.cash)
    if household_id is not None:
        query = query.where(Holding.household_id == household_id)
    held = set(db.scalars(query))
    tickers = sorted(held | _recently_sold(db, household_id))
    failures: list[str] = []
    updated = 0
    for ticker in tickers:
        try:
            quotes = fetch_history(ticker, _refresh_period(db, ticker))
        except PriceFetchError as exc:
            log.warning("Price fetch failed: %s", exc)
            quotes = []
        if not quotes:
            if ticker in held:
                failures.append(ticker)
            continue
        store_quotes(db, ticker, quotes)
        updated += 1

    finalize_previous_month(db, household_id)
    db.commit()  # prices are kept even if a household's dividends fail
    process_dividends(db, household_id)
    sync_account_snapshots(db, household_id)

    run.finished_at = datetime.now(timezone.utc)
    run.tickers_updated = updated
    if failures and updated:
        run.status = "partial"
    elif failures:
        run.status = "failed"
    else:
        run.status = "success"
    run.message = f"No data for: {', '.join(failures)}" if failures else None
    run.failed_tickers = failures
    db.commit()
    log.info("Price refresh %s: %d updated, failures=%s", run.status, updated, failures)
    return run


def runs_for(household_id: int | None):
    """Condition for runs that covered a household's tickers: scheduled runs, plus its own refreshes.
    With None, scheduled runs only."""
    if household_id is None:
        return PriceRefreshRun.household_id.is_(None)
    return or_(PriceRefreshRun.household_id.is_(None), PriceRefreshRun.household_id == household_id)


def last_successful_run(db: Session, household_id: int | None = None) -> PriceRefreshRun | None:
    return db.scalar(
        select(PriceRefreshRun)
        .where(PriceRefreshRun.status.in_(["success", "partial"]), runs_for(household_id))
        .order_by(PriceRefreshRun.started_at.desc())
        .limit(1)
    )


def is_stale(db: Session, max_age: timedelta = timedelta(hours=20)) -> bool:
    run = last_successful_run(db)
    return run is None or datetime.now(timezone.utc) - run.started_at > max_age
