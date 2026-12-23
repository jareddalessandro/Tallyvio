"""Changing a household's holdings: shared by the Investments routes and the dividend job."""

from decimal import ROUND_HALF_UP, Decimal

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AssetType, Holding

# First key of the advisory lock below, so it can't collide with another use of advisory locks.
POSITIONS_LOCK = 7301


def lock_positions(db: Session, household_id: int) -> None:
    """Hold the household's holdings until this transaction ends. Everything that changes them takes this
    before reading them, so a trade and the dividend job (or two refreshes) can't overwrite each other or
    add the same dividend twice."""
    db.execute(select(func.pg_advisory_xact_lock(POSITIONS_LOCK, household_id)))


def find_position(
    db: Session,
    household_id: int,
    asset_type: AssetType,
    ticker: str,
    account_id: int | None,
    exclude_id: int | None = None,
) -> Holding | None:
    """The holding of this ticker in this account, if there is one (there's at most one per account)."""
    query = select(Holding).where(
        Holding.household_id == household_id,
        Holding.asset_type == asset_type,
        Holding.ticker == ticker,
        Holding.account_id.is_(None) if account_id is None else Holding.account_id == account_id,
    )
    if exclude_id is not None:
        query = query.where(Holding.id != exclude_id)
    return db.scalars(query).first()


def buy_more(holding: Holding, quantity: Decimal, price: Decimal | None) -> None:
    """Add shares to a holding. Its cost per share becomes the share-weighted average of old and new.

    Cash just adds the dollars. If the existing shares have no cost entered, the average stays unknown.
    """
    if holding.asset_type != AssetType.cash and holding.cost_per_unit is not None:
        if price is None:
            raise HTTPException(
                400, f"Enter the price paid per share, so the average cost of your {holding.ticker} stays accurate"
            )
        total = holding.quantity * holding.cost_per_unit + quantity * price
        holding.cost_per_unit = (total / (holding.quantity + quantity)).quantize(Decimal("0.000001"), ROUND_HALF_UP)
    holding.quantity += quantity


def cents(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), ROUND_HALF_UP)
