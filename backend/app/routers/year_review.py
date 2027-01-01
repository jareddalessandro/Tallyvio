"""Year in review: what the household earned, spent and saved in a calendar year, how its net worth moved,
and what its investments paid. Everything comes from what's already recorded; nothing is stored here."""

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal
from urllib.parse import quote

from fastapi import APIRouter, Query, Response
from sqlalchemy import extract, func, select

from app.models import (
    Account,
    AccountKind,
    BalanceSnapshot,
    Category,
    CategoryKind,
    DividendPayment,
    DividendStatus,
    InvestmentTransaction,
    InvestmentTxnKind,
    Transaction,
    YearNote,
)
from app.months import add_months, format_month, parse_month
from app.routers.transactions import STATEMENT, month_sources, monthly_totals
from app.schemas import (
    YearAccount,
    YearAccountPoint,
    YearEndAccount,
    YearEndBalances,
    YearEndGroup,
    YearNetWorth,
    YearNetWorthGroup,
    YearNotesIn,
    YearReview,
    YearReviewItem,
    YearReviewMonth,
    YearReviewTicker,
    YearTotals,
)
from app.services import year_review as document
from app.tenancy import HouseholdCtx, HouseholdDep

router = APIRouter(prefix="/api/year-review", tags=["year in review"])

YEAR = Query(ge=1900, le=2200)
ZERO = Decimal(0)
LARGEST = 10

# The same groups as the Balance Sheet (CASH_SUBTYPES and INVESTMENT_SUBTYPES in BalanceSheet.tsx).
GROUPS = {
    **dict.fromkeys(("checking", "savings", "cash"), "Cash"),
    **dict.fromkeys(("brokerage", "retirement", "hsa", "crypto"), "Investments"),
}
GROUP_ORDER = ("Cash", "Investments", "Other assets", "Liabilities")


def _group(account: Account) -> str:
    if account.kind == AccountKind.liability:
        return "Liabilities"
    return GROUPS.get(account.subtype, "Other assets")


def _totals(months: list[YearReviewMonth]) -> YearTotals:
    income = sum((m.income for m in months), ZERO)
    expenses = sum((m.expenses for m in months), ZERO)
    net = income - expenses
    return YearTotals(income=income, expenses=expenses, net=net, savings_rate=net / income if income else None)


def _months(ctx: HouseholdCtx, year: int) -> list[YearReviewMonth]:
    """January through December, or through the current month."""
    end = min(date(year + 1, 1, 1), add_months(ctx.current_month(), 1))
    start = date(year, 1, 1)
    if end <= start:
        return []
    totals = monthly_totals(ctx.db, ctx.household_id, start, end)
    months = []
    for i in range(end.month - 1 if end.year == year else 12):
        m = add_months(start, i)
        t = totals.get(m, {})
        income, expenses = t.get("income", ZERO), t.get("expenses", ZERO)
        months.append(YearReviewMonth(
            month=format_month(m), income=income, expenses=expenses, net=income - expenses,
            recorded=bool(income or expenses),
        ))
    return months


def _largest_unexpected(ctx: HouseholdCtx, year: int) -> dict[CategoryKind, list[YearReviewItem]]:
    """The year's biggest unexpected items through the current month: the ones the Income Statement's
    unexpected totals count (manual ones always, imported ones unless the month uses manual entries)."""
    start, end = date(year, 1, 1), min(date(year + 1, 1, 1), add_months(ctx.current_month(), 1))
    largest: dict[CategoryKind, list[YearReviewItem]] = {CategoryKind.income: [], CategoryKind.expense: []}
    if end <= start:
        return largest
    sources = month_sources(ctx.db, ctx.household_id, start, end)
    for t in ctx.db.scalars(
        select(Transaction)
        .join(Category, Category.id == Transaction.category_id)
        .where(
            Transaction.household_id == ctx.household_id, Transaction.is_unexpected.is_(True),
            Transaction.date >= start, Transaction.date < end,
        )
        .order_by(Transaction.amount.desc(), Transaction.date, Transaction.id)
    ).unique():
        items = largest[t.category.kind]
        if t.source == STATEMENT and sources.get(t.date.replace(day=1), ("manual", False))[0] != STATEMENT:
            continue
        if len(items) < LARGEST:
            items.append(YearReviewItem(
                id=t.id, date=t.date, description=t.description, category=t.category.name, amount=t.amount,
            ))
    return largest


def _balances(ctx: HouseholdCtx, year: int) -> tuple[dict[int, Account], dict[date, dict[int, Decimal]]]:
    """The accounts with balances from the December before the year through its end (or the current month),
    and those balances: month -> account id -> balance."""
    rows = ctx.db.execute(
        select(BalanceSnapshot.month, BalanceSnapshot.balance, Account)
        .join(Account, Account.id == BalanceSnapshot.account_id)
        .where(
            Account.household_id == ctx.household_id,
            BalanceSnapshot.month >= date(year - 1, 12, 1),
            BalanceSnapshot.month <= min(date(year, 12, 1), ctx.current_month()),
        )
    ).all()
    by_month: dict[date, dict[int, Decimal]] = defaultdict(dict)
    for month, balance, account in rows:
        by_month[month][account.id] = balance
    return {a.id: a for _, _, a in rows}, by_month


def _account_lines(
    accounts: dict[int, Account], by_month: dict[date, dict[int, Decimal]], year: int
) -> list[YearAccount]:
    """Each account's balance per month, from the first recorded month (the December before, at the
    earliest) through the last. Accounts with nothing but zeros, or nothing in the year itself, are left out."""
    if not by_month:
        return []
    months = [min(by_month)]
    while months[-1] < max(by_month):
        months.append(add_months(months[-1], 1))
    latest: dict[int, Decimal] = {}
    active: set[int] = set()
    for month in months:
        for account_id, balance in by_month.get(month, {}).items():
            latest[account_id] = balance
            if month.year == year and balance:
                active.add(account_id)
    return [
        YearAccount(
            id=i, name=accounts[i].name, kind=accounts[i].kind,
            points=[YearAccountPoint(month=format_month(m), balance=by_month.get(m, {}).get(i)) for m in months],
        )
        for i in sorted(active, key=lambda i: (-latest[i], accounts[i].name))
    ]


def _net_worth(
    accounts: dict[int, Account], by_month: dict[date, dict[int, Decimal]], year: int
) -> YearNetWorth | None:
    """From the December before to the year's last month with its balances filled in.

    Without that December, it starts at the year's first month with an asset balance. A month still being
    filled in (an active account that had a balance earlier has none yet) isn't used as the end, because the
    missing balances would read as money lost.
    """
    december = date(year - 1, 12, 1)
    with_assets = sorted(
        m for m, balances in by_month.items() if any(accounts[i].kind == AccountKind.asset for i in balances)
    )
    if not with_assets or with_assets[-1] == december:
        return None

    def missing(month: date) -> list[str]:
        earlier = {i for m, balances in by_month.items() if m < month for i in balances}
        return sorted(accounts[i].name for i in earlier - by_month[month].keys() if not accounts[i].is_archived)

    start = with_assets[0]
    in_year = [m for m in with_assets if m > december]
    end = next((m for m in reversed(in_year) if not missing(m)), in_year[-1])
    first, last = by_month[start], by_month[end]

    groups = {name: YearNetWorthGroup(name=name, start=ZERO, end=ZERO) for name in GROUP_ORDER}
    for field, balances in (("start", first), ("end", last)):
        for account_id, balance in balances.items():
            line = groups[_group(accounts[account_id])]
            setattr(line, field, getattr(line, field) + balance)

    def net(field: str) -> Decimal:
        return sum((-getattr(g, field) if g.name == "Liabilities" else getattr(g, field) for g in groups.values()), ZERO)

    return YearNetWorth(
        start_month=format_month(start), end_month=format_month(end), start=net("start"), end=net("end"),
        groups=[g for g in groups.values() if g.start or g.end],
        # Their whole balance counts as a change, though the money may not be new.
        new_accounts=sorted(accounts[i].name for i in last if i not in first) if start != end else [],
        latest_month=format_month(in_year[-1]), missing_accounts=missing(in_year[-1]),
    )


def _year_end(
    accounts: dict[int, Account], by_month: dict[date, dict[int, Decimal]], year: int, net_worth: YearNetWorth | None,
    today: date,
) -> YearEndBalances | None:
    """Every account's balance at the end of December. Until December has any balances, it's the month the net
    worth section ends with, which is the last one filled in."""
    in_year = [m for m in by_month if m.year == year]
    if not in_year:
        return None
    month = date(year, 12, 1)
    if month not in by_month:
        month = parse_month(net_worth.end_month) if net_worth else max(in_year)
    balances = by_month[month]
    # An account that had a balance earlier is listed even without one here, so it isn't silently left out.
    missing = {i for m, b in by_month.items() if m < month for i in b if i not in balances and not accounts[i].is_archived}
    groups = []
    for name in GROUP_ORDER:
        ids = [i for i in (*balances, *missing) if _group(accounts[i]) == name]
        if ids:
            ids.sort(key=lambda i: (i in missing, -balances.get(i, ZERO), accounts[i].name))
            groups.append(YearEndGroup(
                name=name, total=sum((balances.get(i, ZERO) for i in ids), ZERO),
                accounts=[
                    YearEndAccount(id=i, name=accounts[i].name, subtype=accounts[i].subtype, balance=balances.get(i))
                    for i in ids
                ],
            ))
    liabilities = sum((g.total for g in groups if g.name == "Liabilities"), ZERO)
    assets = sum((g.total for g in groups), ZERO) - liabilities
    return YearEndBalances(
        month=format_month(month), as_of=min(add_months(month, 1) - timedelta(days=1), today), groups=groups,
        assets=assets, net_worth=assets - liabilities,
    )


def _investments(ctx: HouseholdCtx, start: date, end: date) -> list[YearReviewTicker]:
    """Dividends paid and gains on sales from start through end, per ticker."""
    lines: dict[tuple, YearReviewTicker] = {}

    def line(asset_type, ticker) -> YearReviewTicker:
        return lines.setdefault((asset_type, ticker), YearReviewTicker(
            ticker=ticker, asset_type=asset_type, dividends=ZERO, sales=ZERO, realized_gain=None, sales_without_cost=0,
        ))

    for asset_type, ticker, amount in ctx.db.execute(
        select(DividendPayment.asset_type, DividendPayment.ticker, func.sum(DividendPayment.amount))
        .where(
            DividendPayment.household_id == ctx.household_id,
            DividendPayment.status == DividendStatus.paid,
            DividendPayment.pay_date.between(start, end),
        )
        .group_by(DividendPayment.asset_type, DividendPayment.ticker)
    ):
        line(asset_type, ticker).dividends = amount
    T = InvestmentTransaction
    for asset_type, ticker, proceeds, gain, without_cost in ctx.db.execute(
        select(T.asset_type, T.ticker, func.sum(T.amount), func.sum(T.realized_gain),
               func.count().filter(T.realized_gain.is_(None)))
        .where(T.household_id == ctx.household_id, T.kind == InvestmentTxnKind.sell, T.date.between(start, end))
        .group_by(T.asset_type, T.ticker)
    ):
        l = line(asset_type, ticker)
        l.sales, l.realized_gain, l.sales_without_cost = proceeds or ZERO, gain, without_cost
    return sorted(lines.values(), key=lambda l: (-(l.dividends + (l.realized_gain or ZERO)), l.ticker))


def _years(ctx: HouseholdCtx) -> list[int]:
    """Years with anything recorded, newest first, never a future one."""
    db, household_id = ctx.db, ctx.household_id
    queries = [
        select(extract("year", Transaction.date)).where(Transaction.household_id == household_id),
        select(extract("year", BalanceSnapshot.month)).join(Account).where(Account.household_id == household_id),
        select(extract("year", InvestmentTransaction.date)).where(InvestmentTransaction.household_id == household_id),
        select(extract("year", DividendPayment.pay_date)).where(
            DividendPayment.household_id == household_id, DividendPayment.status == DividendStatus.paid
        ),
    ]
    years = {int(y) for q in queries for y in db.scalars(q.distinct())}
    return sorted((y for y in years if y <= ctx.today().year), reverse=True)


def build(ctx: HouseholdCtx, year: int) -> YearReview:
    today, start, year_end = ctx.today(), date(year, 1, 1), date(year, 12, 31)
    complete = today > year_end
    months = _months(ctx, year)
    # Last year is only a fair comparison when both years have all twelve months.
    before = _months(ctx, year - 1) if complete and all(m.recorded for m in months) else []
    note = ctx.db.get(YearNote, (ctx.household_id, year))
    accounts, balances = _balances(ctx, year)
    net_worth = _net_worth(accounts, balances, year)
    unexpected = _largest_unexpected(ctx, year)
    investments = _investments(ctx, start, min(today, year_end))
    first_entry = ctx.db.scalar(
        select(func.min(InvestmentTransaction.date)).where(InvestmentTransaction.household_id == ctx.household_id)
    )
    gains = [t.realized_gain for t in investments if t.realized_gain is not None]
    return YearReview(
        year=year,
        years=_years(ctx),
        is_complete=complete,
        through=min(today, year_end),
        totals=_totals(months),
        previous=_totals(before) if before and all(m.recorded for m in before) else None,
        months=months,
        notes=note.notes if note else None,
        net_worth=net_worth,
        accounts=_account_lines(accounts, balances, year),
        year_end=_year_end(accounts, balances, year, net_worth, today),
        dividends=sum((t.dividends for t in investments), ZERO),
        realized_gain=sum(gains, ZERO) if gains else None,
        investments=investments,
        largest_expenses=unexpected[CategoryKind.expense],
        largest_income=unexpected[CategoryKind.income],
        # Set when tracking began partway through (or after) the year, so the page can say what's missing.
        dividends_since=ctx.household.dividends_since if ctx.household.dividends_since > start else None,
        ledger_since=first_entry if first_entry and first_entry > start else None,
    )


@router.get("", response_model=YearReview)
def year_review(ctx: HouseholdDep, year: int = YEAR):
    return build(ctx, year)


@router.get("/pdf")
def year_review_pdf(ctx: HouseholdDep, year: int = YEAR):
    review = build(ctx, year)
    name = document.file_name(review, ctx.household.name)
    return Response(
        document.render_pdf(review, ctx.household.name, ctx.today()),
        media_type="application/pdf",
        headers={"Content-Disposition": f"attachment; filename=\"{name}\"; filename*=UTF-8''{quote(name)}"},
    )


@router.put("/notes", status_code=204)
def set_year_notes(body: YearNotesIn, ctx: HouseholdDep):
    db = ctx.db
    notes = (body.notes or "").strip()
    note = db.get(YearNote, (ctx.household_id, body.year))
    if notes and note is None:
        db.add(YearNote(household_id=ctx.household_id, year=body.year, notes=notes))
    elif notes:
        note.notes = notes
    elif note is not None:
        db.delete(note)
    db.commit()
