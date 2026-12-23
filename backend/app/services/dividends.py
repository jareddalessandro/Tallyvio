"""Dividend income: what each position earned, and adding it to the account's cash when it's paid.

Runs with every price refresh. A dividend goes to whoever held the shares before its ex-date, so once one
goes ex a pending DividendPayment records the shares held then. When its pay date arrives, the money goes
into the account's cash (or buys more shares, for a holding with reinvest_dividends) and into the ledger.
"""

import logging
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CASH_TICKER,
    AssetType,
    Dividend,
    DividendPayment,
    DividendStatus,
    Holding,
    Household,
    InvestmentTransaction,
    InvestmentTxnKind,
)
from app.months import today_in
from app.services.portfolio import latest_prices
from app.services.positions import buy_more, cents, find_position, lock_positions

log = logging.getLogger(__name__)

DIVIDEND_TYPES = (AssetType.stock, AssetType.etf)
# Usual weekdays from ex-date to payment, for when the provider doesn't give the pay date. Most funds pay
# within a few days; companies usually take two to four weeks.
FUND_PAY_DAYS = 3
STOCK_PAY_DAYS = 14
# A payment comes at most this long after the ex-date.
MAX_PAY_DAYS = 120


def estimated_pay_date(ex_date: date, asset_type: AssetType) -> date:
    day, left = ex_date, FUND_PAY_DAYS if asset_type == AssetType.etf else STOCK_PAY_DAYS
    while left:
        day += timedelta(days=1)
        if day.weekday() < 5:
            left -= 1
    return day


def process_dividends(db: Session, household_id: int | None = None) -> None:
    """Record and pay one household's dividends, or (None, background jobs only) everyone's. Commits per
    household; one that fails is logged and doesn't stop the others."""
    query = select(Household.id).order_by(Household.id)
    if household_id is not None:
        query = query.where(Household.id == household_id)
    for hid in db.scalars(query).all():
        try:
            process_household(db, hid)
            db.commit()
        except Exception:
            db.rollback()
            log.exception("Adding dividends failed for household %s", hid)


def process_household(db: Session, household_id: int) -> None:
    lock_positions(db, household_id)
    household = db.get(Household, household_id)
    today = today_in(household.timezone)
    _record_earned(db, household, today)
    pay_due(db, household_id, today)


def _record_earned(db: Session, household: Household, today: date) -> None:
    """Create or update the pending payments for dividends that have gone ex."""
    # Reread after taking the lock: this session may have loaded these before someone else changed them.
    holdings = db.scalars(
        select(Holding)
        .where(Holding.household_id == household.id, Holding.asset_type.in_(DIVIDEND_TYPES))
        .execution_options(populate_existing=True)
    ).all()
    earliest = household.dividends_since - timedelta(days=MAX_PAY_DAYS)
    trades: dict[tuple[AssetType, str], list[InvestmentTransaction]] = defaultdict(list)
    for t in db.scalars(
        select(InvestmentTransaction).where(
            InvestmentTransaction.household_id == household.id,
            InvestmentTransaction.asset_type.in_(DIVIDEND_TYPES),
            InvestmentTransaction.kind.in_([InvestmentTxnKind.buy, InvestmentTxnKind.add, InvestmentTxnKind.sell]),
            InvestmentTransaction.date >= earliest,
        )
    ):
        trades[(t.asset_type, t.ticker)].append(t)
    held: dict[tuple[AssetType, str], list[Holding]] = defaultdict(list)
    for h in holdings:
        held[(h.asset_type, h.ticker)].append(h)
    payments: dict[tuple[AssetType, str, date], list[DividendPayment]] = defaultdict(list)
    for p in db.scalars(
        select(DividendPayment)
        .where(DividendPayment.household_id == household.id, DividendPayment.ex_date >= earliest)
        .execution_options(populate_existing=True)
    ):
        payments[(p.asset_type, p.ticker, p.ex_date)].append(p)

    dividends = db.scalars(
        select(Dividend)
        .where(
            Dividend.ticker.in_({ticker for _, ticker in [*held, *trades]}),
            Dividend.ex_date >= earliest,
            Dividend.ex_date <= today,
        )
        .order_by(Dividend.ex_date)
        .execution_options(populate_existing=True)
    ).all()
    zone = ZoneInfo(household.timezone)
    for dividend in dividends:
        for asset_type in DIVIDEND_TYPES:
            key = (asset_type, dividend.ticker)
            recorded = payments[(*key, dividend.ex_date)]
            pay_date = dividend.pay_date or estimated_pay_date(dividend.ex_date, asset_type)
            # Once any of a dividend was paid or removed it's settled: moving the holding to another account
            # later mustn't earn it again there.
            settled = any(p.status != DividendStatus.pending for p in recorded)
            earned = _shares_before(dividend.ex_date, held[key], trades[key], zone)
            for payment in recorded:
                if payment.status != DividendStatus.pending or payment.is_edited:
                    continue
                shares = earned.get(payment.account_id, Decimal(0))
                if cents(shares * dividend.amount) <= 0:
                    db.delete(payment)  # the trades or the holding were corrected since
                    continue
                payment.shares, payment.per_share = shares, dividend.amount
                payment.amount = cents(shares * dividend.amount)
                payment.pay_date, payment.pay_date_estimated = pay_date, dividend.pay_date is None
            if settled or pay_date < household.dividends_since:
                continue
            for account_id in earned.keys() - {p.account_id for p in recorded}:
                amount = cents(earned[account_id] * dividend.amount)
                if amount > 0:
                    db.add(
                        DividendPayment(
                            household_id=household.id, ticker=dividend.ticker, asset_type=asset_type,
                            account_id=account_id, ex_date=dividend.ex_date, pay_date=pay_date,
                            pay_date_estimated=dividend.pay_date is None, shares=earned[account_id],
                            per_share=dividend.amount, amount=amount, status=DividendStatus.pending,
                        )
                    )
    db.flush()


def _shares_before(
    ex_date: date, holdings: list[Holding], trades: list[InvestmentTransaction], zone: ZoneInfo
) -> dict[int | None, Decimal]:
    """Shares each account held going into the ex-date: what it holds now, with the trades dated on or after
    that day undone. Holdings added since then count as not owned yet, so typing in an old position doesn't
    bring its past dividends with it."""
    shares: dict[int | None, Decimal] = defaultdict(Decimal)
    sold: dict[int | None, Decimal] = defaultdict(Decimal)
    for h in holdings:
        shares[h.account_id] += h.quantity
    for t in trades:
        if t.date < ex_date:
            continue
        if t.kind == InvestmentTxnKind.sell:
            shares[t.account_id] += t.quantity
            sold[t.account_id] += t.quantity
        else:
            shares[t.account_id] -= t.quantity
    # The same rule even if the ledger entry for adding it was deleted: of a holding created since, only
    # shares sold since can have been held before.
    for h in holdings:
        if h.created_at.astimezone(zone).date() >= ex_date:
            shares[h.account_id] = min(shares[h.account_id], sold[h.account_id])
    return {account: n for account, n in shares.items() if n > 0}


def pay_due(db: Session, household_id: int, today: date) -> None:
    """Pay the pending dividends whose pay date has come. Call with the positions locked."""
    due = db.scalars(
        select(DividendPayment)
        .where(
            DividendPayment.household_id == household_id,
            DividendPayment.status == DividendStatus.pending,
            DividendPayment.pay_date <= today,
        )
        .order_by(DividendPayment.pay_date, DividendPayment.id)
    ).all()
    for payment in due:
        _pay(db, payment)
        db.flush()  # the next one may go into the same cash holding


def _pay(db: Session, payment: DividendPayment) -> None:
    hid, account_id = payment.household_id, payment.account_id
    holding = find_position(db, hid, payment.asset_type, payment.ticker, account_id)
    price = None
    if holding is not None and holding.reinvest_dividends:
        # The broker's own price isn't known; the close on the pay date is close to it.
        price = latest_prices(db, {payment.ticker}, payment.pay_date).get(payment.ticker)
    shares = (
        (payment.amount / price.close).quantize(Decimal("0.00000001"), ROUND_HALF_UP) if price and price.close else None
    )
    payment.status = DividendStatus.paid
    if shares:
        _log(db, payment, InvestmentTxnKind.dividend, payment.shares, payment.per_share, None)
        _log(db, payment, InvestmentTxnKind.buy, shares, price.close, None)
        buy_more(holding, shares, price.close)
        payment.reinvested_shares, payment.reinvest_price = shares, price.close
        return
    # A holding outside any account has no cash to add to, so it's only recorded.
    to_cash = payment.amount if account_id is not None else None
    if to_cash is not None:
        cash = find_position(db, hid, AssetType.cash, CASH_TICKER, account_id)
        if cash is None:
            db.add(
                Holding(
                    household_id=hid, asset_type=AssetType.cash, ticker=CASH_TICKER, quantity=to_cash,
                    account_id=account_id,
                )
            )
        else:
            cash.quantity += to_cash
    _log(db, payment, InvestmentTxnKind.dividend, payment.shares, payment.per_share, to_cash)


def _log(
    db: Session, payment: DividendPayment, kind: InvestmentTxnKind, quantity: Decimal, price: Decimal,
    cash_change: Decimal | None,
) -> None:
    db.add(
        InvestmentTransaction(
            household_id=payment.household_id, date=payment.pay_date, kind=kind, asset_type=payment.asset_type,
            ticker=payment.ticker, account_id=payment.account_id, quantity=quantity, price=price,
            amount=payment.amount, cash_change=cash_change,
        )
    )


def ledger_entry(db: Session, payment: DividendPayment, kind: InvestmentTxnKind) -> InvestmentTransaction | None:
    """A paid dividend's line in the ledger (its dividend, or the buy that reinvested it), if still there."""
    account = InvestmentTransaction.account_id
    return db.scalars(
        select(InvestmentTransaction).where(
            InvestmentTransaction.household_id == payment.household_id,
            InvestmentTransaction.kind == kind,
            InvestmentTransaction.asset_type == payment.asset_type,
            InvestmentTransaction.ticker == payment.ticker,
            account.is_(None) if payment.account_id is None else account == payment.account_id,
            InvestmentTransaction.date == payment.pay_date,
            InvestmentTransaction.amount == payment.amount,
            InvestmentTransaction.quantity
            == (payment.shares if kind == InvestmentTxnKind.dividend else payment.reinvested_shares),
        )
    ).first()
