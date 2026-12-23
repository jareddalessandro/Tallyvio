from decimal import Decimal

from fastapi import APIRouter, HTTPException
from sqlalchemy import select

from app.models import Account, DividendPayment, DividendStatus, Holding, InvestmentTxnKind
from app.routers.stocks import move_cash
from app.schemas import DividendIn, DividendOut
from app.services.dividends import ledger_entry, pay_due
from app.services.portfolio import sync_account_snapshots
from app.services.positions import find_position, lock_positions
from app.tenancy import HouseholdCtx, HouseholdDep

router = APIRouter(prefix="/api/dividends", tags=["dividends"])


def get_dividend(ctx: HouseholdCtx, dividend_id: int) -> DividendPayment:
    """Takes the positions lock first, so a refresh can't pay it at the same moment."""
    lock_positions(ctx.db, ctx.household_id)
    payment = ctx.db.get(DividendPayment, dividend_id)
    if (
        payment is None
        or payment.household_id != ctx.household_id
        or payment.status == DividendStatus.removed
    ):
        raise HTTPException(404, "Dividend not found")
    return payment


def _out(ctx: HouseholdCtx, payments: list[DividendPayment]) -> list[DividendOut]:
    db = ctx.db
    names = dict(db.execute(select(Account.id, Account.name).where(Account.household_id == ctx.household_id)).all())
    reinvesting = {
        (h.asset_type, h.ticker, h.account_id)
        for h in db.scalars(
            select(Holding).where(Holding.household_id == ctx.household_id, Holding.reinvest_dividends.is_(True))
        )
    }
    return [
        DividendOut(
            id=p.id, ticker=p.ticker, asset_type=p.asset_type, account_id=p.account_id,
            account_name=names.get(p.account_id), ex_date=p.ex_date, pay_date=p.pay_date,
            pay_date_estimated=p.pay_date_estimated, shares=p.shares, per_share=p.per_share, amount=p.amount,
            status=p.status,
            reinvested=(p.asset_type, p.ticker, p.account_id) in reinvesting
            if p.status == DividendStatus.pending
            else p.reinvested_shares is not None,
            reinvested_shares=p.reinvested_shares,
        )
        for p in payments
    ]


@router.get("", response_model=list[DividendOut])
def list_dividends(ctx: HouseholdDep):
    """Pending dividends and the ones paid, latest pay date first."""
    return _out(ctx, list(ctx.db.scalars(
        select(DividendPayment)
        .where(DividendPayment.household_id == ctx.household_id, DividendPayment.status != DividendStatus.removed)
        .order_by(DividendPayment.pay_date.desc(), DividendPayment.id.desc())
    )))


@router.put("/{dividend_id}", response_model=DividendOut)
def update_dividend(dividend_id: int, body: DividendIn, ctx: HouseholdDep):
    """Correct what was paid or when. For one already paid, the difference moves the account's cash."""
    db = ctx.db
    payment = get_dividend(ctx, dividend_id)
    if payment.status == DividendStatus.paid:
        if payment.reinvested_shares is not None:
            raise HTTPException(400, "This one was reinvested. Edit the holding's shares or average cost instead.")
        if body.pay_date > ctx.today():
            raise HTTPException(400, "It's already paid, so the date can't be in the future")
        entry = ledger_entry(db, payment, InvestmentTxnKind.dividend)
        change = body.amount - payment.amount
        if payment.account_id is not None and change:
            move_cash(ctx, payment.account_id, change)
        if entry is not None:
            entry.date, entry.amount = body.pay_date, body.amount
            if entry.cash_change is not None:
                entry.cash_change = body.amount
    if body.pay_date != payment.pay_date:
        payment.pay_date_estimated = False
    payment.amount, payment.pay_date, payment.is_edited = body.amount, body.pay_date, True
    db.flush()
    pay_due(db, ctx.household_id, ctx.today())
    sync_account_snapshots(db, ctx.household_id)
    db.commit()
    return _out(ctx, [payment])[0]


@router.delete("/{dividend_id}", status_code=204)
def remove_dividend(dividend_id: int, ctx: HouseholdDep):
    """Take a dividend out, for good. One already paid is undone: its cash or reinvested shares come back
    out, and its ledger entries go."""
    db = ctx.db
    payment = get_dividend(ctx, dividend_id)
    if payment.status == DividendStatus.paid:
        kinds = [InvestmentTxnKind.dividend]
        if payment.reinvested_shares is not None:
            _take_back_shares(ctx, payment)
            kinds.append(InvestmentTxnKind.buy)
        elif payment.account_id is not None:
            move_cash(ctx, payment.account_id, -payment.amount)
        for kind in kinds:
            entry = ledger_entry(db, payment, kind)
            if entry is not None:
                db.delete(entry)
    payment.status = DividendStatus.removed
    db.flush()
    sync_account_snapshots(db, ctx.household_id)
    db.commit()


def _take_back_shares(ctx: HouseholdCtx, payment: DividendPayment) -> None:
    holding = find_position(ctx.db, ctx.household_id, payment.asset_type, payment.ticker, payment.account_id)
    shares, price = payment.reinvested_shares, payment.reinvest_price
    if holding is None or holding.quantity <= shares:
        raise HTTPException(400, f"The {payment.ticker} shares it bought aren't there anymore, so it can't be undone")
    left = holding.quantity - shares
    if holding.cost_per_unit is not None:
        cost = (holding.quantity * holding.cost_per_unit - shares * price) / left
        holding.cost_per_unit = max(cost, Decimal(0)).quantize(Decimal("0.000001"))
    holding.quantity = left
