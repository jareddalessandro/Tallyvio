import enum
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    LargeBinary,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base

MONEY = Numeric(14, 2)


def _enum(cls: type[enum.Enum]) -> Enum:
    # Stored as VARCHAR + CHECK constraint so adding values later is a simple migration.
    return Enum(cls, native_enum=False, length=20, values_callable=lambda e: [m.value for m in e])


def _household_id() -> Mapped[int]:
    """The household a row belongs to. Every household-scoped query filters on it (see app.tenancy)."""
    return mapped_column(ForeignKey("households.id", ondelete="CASCADE"), index=True)


class AccessRole(str, enum.Enum):
    # Created it: can share it, change who has access, and delete it.
    owner = "owner"
    # Can change anything inside it, but can't share it.
    editor = "editor"
    # Read-only.
    viewer = "viewer"


# ---------- People and what they can open ----------
#
# Data lives in two kinds of containers, each shared on its own: a household (budget, income statement,
# balance sheet, investments, credit cards) and a company. Sharing a household never reveals the companies
# its members can open, and the reverse.


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    # Lowercased. Invites are matched against it, so it must be an address Google has verified.
    email: Mapped[str] = mapped_column(String(320), unique=True)
    name: Mapped[str | None] = mapped_column(String(200))
    # Google's stable account id ("sub"); null until the person signs in with Google.
    google_sub: Mapped[str | None] = mapped_column(String(255), unique=True)
    picture_url: Mapped[str | None] = mapped_column(String(1000))
    # The single automatic user of an offline install (AUTH_MODE=none). It can't sign in with Google.
    is_local: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Last request in a signed-in session (updated at most hourly, with the session).
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # First-time setup (household name and timezone) finished.
    onboarded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Which Terms of Service and Privacy Policy they agreed to (legal.TERMS_VERSION), and when.
    terms_version: Mapped[str | None] = mapped_column(String(20))
    terms_accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AuthSession(Base):
    """A signed-in browser (AUTH_MODE=google). The cookie holds a random token; only its hash is stored, so
    a leaked database can't be used to sign in."""

    __tablename__ = "sessions"

    # SHA-256 of the cookie's token, hex.
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # Pushed forward as the session is used, so it ends after SESSION_DAYS without use.
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    user_agent: Mapped[str | None] = mapped_column(String(300))


class Household(Base):
    __tablename__ = "households"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    # IANA zone (e.g. America/Phoenix). Decides which month "today" falls in for this household.
    timezone: Mapped[str] = mapped_column(String(64))
    # Dividends paid before this day are never added: the cash typed in by then already includes them.
    dividends_since: Mapped[date] = mapped_column(Date, server_default=func.current_date())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class HouseholdAccess(Base):
    __tablename__ = "household_access"
    __table_args__ = (UniqueConstraint("household_id", "user_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[AccessRole] = mapped_column(_enum(AccessRole))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CompanyAccess(Base):
    """Who can open a company in the app. Not the same as CompanyMember (an owner of equity), though the
    same person is often both."""

    __tablename__ = "company_access"
    __table_args__ = (UniqueConstraint("company_id", "user_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    company_id: Mapped[int] = mapped_column(ForeignKey("companies.id", ondelete="CASCADE"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    role: Mapped[AccessRole] = mapped_column(_enum(AccessRole))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Invite(Base):
    """An offer of access to a household or a company (exactly one), for whoever signs in with this email.
    The invitee accepts or declines it; accepting turns it into an access row. Only the owner invites."""

    __tablename__ = "invites"
    __table_args__ = (
        CheckConstraint("(household_id IS NULL) <> (company_id IS NULL)", name="invites_one_target"),
        UniqueConstraint("email", "household_id"),
        UniqueConstraint("email", "company_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # Lowercased; matched against the invitee's Google-verified email.
    email: Mapped[str] = mapped_column(String(320), index=True)
    household_id: Mapped[int | None] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), index=True)
    company_id: Mapped[int | None] = mapped_column(ForeignKey("companies.id", ondelete="CASCADE"), index=True)
    role: Mapped[AccessRole] = mapped_column(_enum(AccessRole))
    # What the invitee is shown before they have access (they can't read the company's row yet).
    target_name: Mapped[str] = mapped_column(String(200))
    invited_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CategoryKind(str, enum.Enum):
    income = "income"
    expense = "expense"


class CategoryColor(str, enum.Enum):
    """Palette keys, in the validated order (the frontend maps each to a hex). Gray is the neutral."""

    blue = "blue"
    orange = "orange"
    teal = "teal"
    violet = "violet"
    gold = "gold"
    pink = "pink"
    green = "green"
    plum = "plum"
    gray = "gray"


class Frequency(str, enum.Enum):
    weekly = "weekly"
    biweekly = "biweekly"
    semimonthly = "semimonthly"
    monthly = "monthly"
    quarterly = "quarterly"
    annual = "annual"


class AccountKind(str, enum.Enum):
    asset = "asset"
    liability = "liability"


class DeductionType(str, enum.Enum):
    retirement = "retirement"
    insurance = "insurance"
    hsa = "hsa"  # HSA / FSA
    tax = "tax"
    other = "other"


class AssetType(str, enum.Enum):
    stock = "stock"
    etf = "etf"
    crypto = "crypto"
    # Uninvested cash in an account (e.g. a brokerage or IRA). Quantity is the dollar amount;
    # it's worth exactly that, so it has no price history and is never fetched.
    cash = "cash"


CASH_TICKER = "CASH"


class InvestmentTxnKind(str, enum.Enum):
    buy = "buy"
    sell = "sell"
    # Cash put into or taken out of an account (trades on a cash holding).
    deposit = "deposit"
    withdraw = "withdraw"
    # A holding typed in with the Add holding form without paying from the account's cash: usually
    # something already owned, so it isn't called a buy.
    add = "add"
    # A dividend paid out (see DividendPayment). A reinvested one is followed by a buy of its shares.
    dividend = "dividend"


class DividendStatus(str, enum.Enum):
    pending = "pending"  # went ex, not paid yet
    paid = "paid"  # added to cash (or reinvested)
    removed = "removed"  # taken out by the user; kept so it isn't added again


class CompanyEntryKind(str, enum.Enum):
    income = "income"
    expense = "expense"
    # Money a member put into the company. Not income: it's capital, tracked per member.
    contribution = "contribution"
    # Money paid out of the company to a member (a draw or profit distribution). Not an expense.
    distribution = "distribution"
    # Money a revenue-share payee paid the company for their share (a sale of future revenue). Not income:
    # it's a liability, repaid by the payments made to that payee. Always linked to the agreement.
    funding = "funding"


class VehicleEntryKind(str, enum.Enum):
    # Maintenance or a repair. These make up the service history a buyer gets.
    service = "service"
    # Anything else the vehicle costs: fuel, insurance, registration.
    expense = "expense"
    # An odometer reading on its own.
    mileage = "mileage"


class VehicleRenewalKind(str, enum.Enum):
    registration = "registration"
    insurance = "insurance"
    warranty = "warranty"


class RevenueShareBasis(str, enum.Enum):
    # A percentage of the company's recorded income (optionally one product's), less any fee categories.
    income = "income"
    # A percentage of revenue entered by hand each month, e.g. sales from customers someone referred.
    reported = "reported"


class Category(Base):
    __tablename__ = "categories"
    __table_args__ = (UniqueConstraint("household_id", "name", "kind"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    name: Mapped[str] = mapped_column(String(80))
    kind: Mapped[CategoryKind] = mapped_column(_enum(CategoryKind))
    color: Mapped[CategoryColor] = mapped_column(
        _enum(CategoryColor), default=CategoryColor.gray, server_default=CategoryColor.gray.value
    )
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    # The one expense category that imported credit card payments go to. In a month whose totals come
    # from a statement, budget items marked paid_by_card are compared against it as a group.
    is_card_payments: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class BudgetItem(Base):
    __tablename__ = "budget_items"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    name: Mapped[str] = mapped_column(String(120))
    category_id: Mapped[int] = mapped_column(ForeignKey("categories.id", ondelete="RESTRICT"))
    # For a paycheck, amount is take-home pay (what hits the bank account), so budget totals and
    # actual deposits on the income statement line up. gross_amount is pay before deductions.
    amount: Mapped[Decimal] = mapped_column(MONEY)
    gross_amount: Mapped[Decimal | None] = mapped_column(MONEY)
    frequency: Mapped[Frequency] = mapped_column(_enum(Frequency))
    # Expenses only: paid with a credit card, so a bank statement shows it inside a card payment.
    paid_by_card: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    category: Mapped[Category] = relationship(lazy="joined")
    deductions: Mapped[list["PaycheckDeduction"]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", order_by="PaycheckDeduction.position"
    )


class PaycheckDeduction(Base):
    """One line on a pay stub between gross and take-home pay, per paycheck."""

    __tablename__ = "paycheck_deductions"

    id: Mapped[int] = mapped_column(primary_key=True)
    budget_item_id: Mapped[int] = mapped_column(ForeignKey("budget_items.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    type: Mapped[DeductionType] = mapped_column(_enum(DeductionType))
    # Taken out before taxes (traditional 401k, most health insurance). Always false for taxes.
    pre_tax: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    amount: Mapped[Decimal] = mapped_column(MONEY)
    position: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (UniqueConstraint("household_id", "name"), UniqueConstraint("household_id", "statement_key"))

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    name: Mapped[str] = mapped_column(String(100))
    kind: Mapped[AccountKind] = mapped_column(_enum(AccountKind))
    subtype: Mapped[str] = mapped_column(String(30))
    # When true, this account's monthly balance is computed from the holdings linked to it.
    sync_from_holdings: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    notes: Mapped[str | None] = mapped_column(Text)
    # Which account in an imported bank statement this is (e.g. "sofi-2845"), remembered from the last import.
    statement_key: Mapped[str | None] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class BalanceSnapshot(Base):
    __tablename__ = "balance_snapshots"
    __table_args__ = (UniqueConstraint("account_id", "month"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    month: Mapped[date] = mapped_column(Date, index=True)  # always the 1st of the month
    # Liabilities are stored as positive amounts owed.
    balance: Mapped[Decimal] = mapped_column(MONEY)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Transaction(Base):
    __tablename__ = "transactions"
    __table_args__ = (UniqueConstraint("household_id", "import_hash"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    date: Mapped[date] = mapped_column(Date, index=True)
    description: Mapped[str] = mapped_column(String(255))
    # Always positive; income vs expense comes from the category.
    amount: Mapped[Decimal] = mapped_column(MONEY)
    category_id: Mapped[int] = mapped_column(ForeignKey("categories.id", ondelete="RESTRICT"))
    is_unexpected: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    notes: Mapped[str | None] = mapped_column(Text)
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"))
    # "manual" or "statement" (imported from a bank statement PDF).
    source: Mapped[str] = mapped_column(String(20), default="manual", server_default="manual")
    import_hash: Mapped[str | None] = mapped_column(String(64))
    statement_import_id: Mapped[int | None] = mapped_column(
        ForeignKey("statement_imports.id", ondelete="CASCADE"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    category: Mapped[Category] = relationship(lazy="joined")


class StatementImport(Base):
    """One uploaded bank statement. Deleting it removes the transactions it created."""

    __tablename__ = "statement_imports"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    bank: Mapped[str] = mapped_column(String(40))
    file_name: Mapped[str] = mapped_column(String(255))
    period_start: Mapped[date] = mapped_column(Date)
    period_end: Mapped[date] = mapped_column(Date, index=True)
    # Per statement account: [{key, name, beginning, ending, account_id}] (balances as strings).
    accounts: Mapped[list] = mapped_column(JSONB, default=list, server_default="[]")
    # Keys of the lines skipped (e.g. transfers), so importing the statement again finds them too.
    skipped_keys: Mapped[list] = mapped_column(JSONB, default=list, server_default="[]")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ImportRule(Base):
    """What to do with a statement line, learned from the choices made when importing."""

    __tablename__ = "import_rules"
    __table_args__ = (UniqueConstraint("household_id", "pattern", "direction"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    # Normalized description (see statement_import.normalize).
    pattern: Mapped[str] = mapped_column(String(255))
    direction: Mapped[str] = mapped_column(String(3))  # "in" (deposit) or "out" (withdrawal)
    skip: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    category_id: Mapped[int | None] = mapped_column(ForeignKey("categories.id", ondelete="CASCADE"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class MonthSetting(Base):
    """Per-month choices on the Income Statement."""

    __tablename__ = "month_settings"

    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), primary_key=True)
    month: Mapped[date] = mapped_column(Date, primary_key=True)  # the 1st of the month
    # "statement": imported rows are the totals and manual entries only explain them.
    # "manual": manual entries are the totals and imported rows are ignored.
    # Null when only notes were saved: the month then uses the default (statement when it has one).
    totals_from: Mapped[str | None] = mapped_column(String(20))
    # Free-form notes the household keeps about the month.
    notes: Mapped[str | None] = mapped_column(Text)


class YearNote(Base):
    """Free-form notes the household keeps about a year, on the Year in Review. Clearing them deletes the row."""

    __tablename__ = "year_notes"

    household_id: Mapped[int] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), primary_key=True)
    year: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    notes: Mapped[str] = mapped_column(Text)


class Holding(Base):
    __tablename__ = "holdings"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    ticker: Mapped[str] = mapped_column(String(20), index=True)
    asset_type: Mapped[AssetType] = mapped_column(_enum(AssetType))
    quantity: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    # Average price paid per share (or per coin). Total cost basis is derived from it.
    cost_per_unit: Mapped[Decimal | None] = mapped_column(Numeric(20, 6))
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"))
    notes: Mapped[str | None] = mapped_column(Text)
    # Dividends buy more shares (DRIP) instead of going to the account's cash. Stocks and ETFs only.
    reinvest_dividends: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    @property
    def cost_basis(self) -> Decimal | None:
        """Total cost: quantity x cost per unit, to the cent."""
        if self.cost_per_unit is None:
            return None
        return (self.quantity * self.cost_per_unit).quantize(Decimal("0.01"))


class InvestmentTransaction(Base):
    """The investment ledger: one row per buy, sell, deposit, withdrawal or added holding.

    A record only: deleting one doesn't change holdings, and editing a holding (a correction) adds none.
    """

    __tablename__ = "investment_transactions"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    date: Mapped[date] = mapped_column(Date, index=True)
    kind: Mapped[InvestmentTxnKind] = mapped_column(_enum(InvestmentTxnKind))
    asset_type: Mapped[AssetType] = mapped_column(_enum(AssetType))
    ticker: Mapped[str] = mapped_column(String(20))
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"))
    # Shares or coins (dollars for cash).
    quantity: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    price: Mapped[Decimal | None] = mapped_column(Numeric(20, 6))
    # Dollars: quantity x price (the quantity for cash). Null when an added holding had no cost.
    amount: Mapped[Decimal | None] = mapped_column(MONEY)
    # Sells of a holding with an average cost: (price - average cost) x quantity.
    realized_gain: Mapped[Decimal | None] = mapped_column(MONEY)
    # How much the account's cash holding changed because of this (negative when a buy was paid from it).
    cash_change: Mapped[Decimal | None] = mapped_column(MONEY)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PriceQuote(Base):
    __tablename__ = "price_quotes"
    __table_args__ = (UniqueConstraint("ticker", "date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    ticker: Mapped[str] = mapped_column(String(20), index=True)
    date: Mapped[date] = mapped_column(Date)
    close: Mapped[Decimal] = mapped_column(Numeric(20, 6))
    # The close this day's change is measured from, when it isn't the day before's close: on the day a
    # dividend goes ex, the day before's close less the dividend (the price drops by it, but the holder gets
    # it in cash). Null means the day before's close.
    previous_close: Mapped[Decimal | None] = mapped_column(Numeric(20, 6))


class Dividend(Base):
    """A ticker's dividend, from the price provider. Market data like PriceQuote, not anyone's holding."""

    __tablename__ = "dividends"
    __table_args__ = (UniqueConstraint("ticker", "ex_date"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    ticker: Mapped[str] = mapped_column(String(20), index=True)
    ex_date: Mapped[date] = mapped_column(Date)
    amount: Mapped[Decimal] = mapped_column(Numeric(20, 6))  # per share
    # Null when the provider doesn't say (funds on Yahoo, everything on Tiingo); then it's estimated.
    pay_date: Mapped[date | None] = mapped_column(Date)


class DividendPayment(Base):
    """A dividend one of the household's positions earned: pending from its ex-date, paid on its pay date."""

    __tablename__ = "dividend_payments"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    ticker: Mapped[str] = mapped_column(String(20))
    asset_type: Mapped[AssetType] = mapped_column(_enum(AssetType))
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"))
    ex_date: Mapped[date] = mapped_column(Date)
    pay_date: Mapped[date] = mapped_column(Date)
    pay_date_estimated: Mapped[bool] = mapped_column(Boolean, default=False)
    shares: Mapped[Decimal] = mapped_column(Numeric(24, 8))  # held when it went ex
    per_share: Mapped[Decimal] = mapped_column(Numeric(20, 6))
    amount: Mapped[Decimal] = mapped_column(MONEY)
    status: Mapped[DividendStatus] = mapped_column(_enum(DividendStatus))
    # The user corrected it while pending, so refreshes leave it alone.
    is_edited: Mapped[bool] = mapped_column(Boolean, default=False)
    # Shares bought when it was reinvested; null when it went to cash.
    reinvested_shares: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))
    reinvest_price: Mapped[Decimal | None] = mapped_column(Numeric(20, 6))


class PriceRefreshRun(Base):
    __tablename__ = "price_refresh_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    # Set when someone refreshed their own household's tickers; null for the scheduled run over everyone's.
    household_id: Mapped[int | None] = mapped_column(ForeignKey("households.id", ondelete="CASCADE"), index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(20), default="running")  # running/success/partial/failed
    tickers_updated: Mapped[int] = mapped_column(Integer, default=0)
    message: Mapped[str | None] = mapped_column(Text)
    # Tickers that returned no data. A scheduled run covers everyone's tickers, so people are shown only
    # the ones they hold (the message lists all of them and is never shown).
    failed_tickers: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")


class CreditCard(Base):
    """Reference info for a credit card: where to pay it, what it offers, what it costs.

    Deliberately holds no card numbers or logins. Balances owed live on the Balance Sheet.
    """

    __tablename__ = "credit_cards"
    __table_args__ = (UniqueConstraint("household_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    name: Mapped[str] = mapped_column(String(100))
    issuer: Mapped[str | None] = mapped_column(String(100))
    payment_url: Mapped[str | None] = mapped_column(String(500))
    annual_fee: Mapped[Decimal] = mapped_column(MONEY, default=Decimal(0), server_default="0")
    # Month the annual fee posts (1-12), if it has one.
    annual_fee_month: Mapped[int | None] = mapped_column(Integer)
    # Short benefit lines in display order, e.g. "3% back on dining".
    benefits: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Vehicle(Base):
    """A car (or truck, motorcycle...) the household keeps records for."""

    __tablename__ = "vehicles"
    __table_args__ = (UniqueConstraint("household_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    # What the household calls it, e.g. "Dad's truck".
    name: Mapped[str] = mapped_column(String(100))
    year: Mapped[int | None] = mapped_column(Integer)
    make: Mapped[str | None] = mapped_column(String(60))
    model: Mapped[str | None] = mapped_column(String(100))
    vin: Mapped[str | None] = mapped_column(String(17))
    purchase_date: Mapped[date | None] = mapped_column(Date)
    purchase_price: Mapped[Decimal | None] = mapped_column(MONEY)
    purchase_mileage: Mapped[int | None] = mapped_column(Integer)
    # Set once it's sold. Its records are kept.
    sold_date: Mapped[date | None] = mapped_column(Date)
    sold_price: Mapped[Decimal | None] = mapped_column(MONEY)
    sold_mileage: Mapped[int | None] = mapped_column(Integer)
    # The Balance Sheet account that holds its value. Only ever read from here: the Balance Sheet stays the
    # one place the value is entered and counted.
    account_id: Mapped[int | None] = mapped_column(ForeignKey("accounts.id", ondelete="SET NULL"))
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    renewals: Mapped[list["VehicleRenewal"]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", passive_deletes=True, order_by="VehicleRenewal.id"
    )


class VehicleRenewal(Base):
    """A registration, insurance policy or warranty: when it ends and what it costs. The cost is for
    reference; what was actually paid is recorded as expenses."""

    __tablename__ = "vehicle_renewals"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    vehicle_id: Mapped[int] = mapped_column(ForeignKey("vehicles.id", ondelete="CASCADE"), index=True)
    kind: Mapped[VehicleRenewalKind] = mapped_column(_enum(VehicleRenewalKind))
    # The insurer, or what a warranty covers.
    name: Mapped[str | None] = mapped_column(String(100))
    expires_on: Mapped[date | None] = mapped_column(Date)
    # Warranties often end at a mileage too, whichever comes first.
    expires_mileage: Mapped[int | None] = mapped_column(Integer)
    cost: Mapped[Decimal | None] = mapped_column(MONEY)
    # The cost is paid every this many months; null for once.
    cost_months: Mapped[int | None] = mapped_column(Integer)
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class VehicleEntry(Base):
    """A service record, another expense, or an odometer reading."""

    __tablename__ = "vehicle_entries"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    vehicle_id: Mapped[int] = mapped_column(ForeignKey("vehicles.id", ondelete="CASCADE"), index=True)
    kind: Mapped[VehicleEntryKind] = mapped_column(_enum(VehicleEntryKind))
    date: Mapped[date] = mapped_column(Date)
    # What was done or paid for. Null only for odometer readings.
    description: Mapped[str | None] = mapped_column(String(200))
    # The shop, or who was paid.
    vendor: Mapped[str | None] = mapped_column(String(100))
    mileage: Mapped[int | None] = mapped_column(Integer)
    amount: Mapped[Decimal | None] = mapped_column(MONEY)
    notes: Mapped[str | None] = mapped_column(Text)
    # The unexpected expense this entry added to the Income Statement. The two are kept in step; deleting
    # the transaction there only unlinks it.
    transaction_id: Mapped[int | None] = mapped_column(
        ForeignKey("transactions.id", ondelete="SET NULL"), unique=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    attachments: Mapped[list["VehicleAttachment"]] = relationship(
        lazy="selectin", cascade="all, delete-orphan", passive_deletes=True, order_by="VehicleAttachment.id"
    )


class VehicleAttachment(Base):
    """A photo or PDF of a service record or receipt. Kept in the database so the backups, the row-level
    security and deletion cover it like everything else."""

    __tablename__ = "vehicle_attachments"

    id: Mapped[int] = mapped_column(primary_key=True)
    household_id: Mapped[int] = _household_id()
    entry_id: Mapped[int] = mapped_column(ForeignKey("vehicle_entries.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    content_type: Mapped[str] = mapped_column(String(40))
    size: Mapped[int] = mapped_column(Integer)
    # Loaded only when the file itself is asked for.
    data: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Company(Base):
    """A business someone has a stake in, tracked separately from household finances and shared on its own
    (CompanyAccess), never through a household."""

    __tablename__ = "companies"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    # Who created it. The row-level security policy lets its creator read it back before their
    # CompanyAccess row exists.
    created_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    members: Mapped[list["CompanyMember"]] = relationship(
        cascade="all, delete-orphan", order_by="CompanyMember.name", lazy="selectin"
    )
    products: Mapped[list["CompanyProduct"]] = relationship(
        cascade="all, delete-orphan", order_by="CompanyProduct.name", lazy="selectin"
    )


class CompanyMember(Base):
    """An owner of a company and their equity stake."""

    __tablename__ = "company_members"
    __table_args__ = (UniqueConstraint("company_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    company_id: Mapped[int] = mapped_column(ForeignKey("companies.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    # 0-100, e.g. 33.3333. A company's members never total more than 100.
    equity_percent: Mapped[Decimal] = mapped_column(Numeric(7, 4), default=Decimal(0), server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CompanyProduct(Base):
    """Something a company sells (e.g. one app), so income and expenses can be broken out per product."""

    __tablename__ = "company_products"
    __table_args__ = (UniqueConstraint("company_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    company_id: Mapped[int] = mapped_column(ForeignKey("companies.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RevenueShare(Base):
    """An agreement to pay a non-member a percentage of revenue (an investor's share, a sales commission).

    What's earned is calculated per month; payments are expense entries linked by `revenue_share_id`.
    """

    __tablename__ = "revenue_shares"

    id: Mapped[int] = mapped_column(primary_key=True)
    company_id: Mapped[int] = mapped_column(ForeignKey("companies.id", ondelete="CASCADE"), index=True)
    payee: Mapped[str] = mapped_column(String(100))
    basis: Mapped[RevenueShareBasis] = mapped_column(_enum(RevenueShareBasis))
    # Income basis: whose income counts (null = all of the company's). Either basis: the product
    # payments are tagged with.
    product_id: Mapped[int | None] = mapped_column(ForeignKey("company_products.id", ondelete="RESTRICT"))
    rate_percent: Mapped[Decimal] = mapped_column(Numeric(7, 4))
    # Income basis: expense categories subtracted from income before the rate applies (platform fees).
    deduct_categories: Mapped[list[str]] = mapped_column(JSONB, default=list, server_default="[]")
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date | None] = mapped_column(Date)
    # Category given to payment entries; also counted as cost of revenue.
    category: Mapped[str] = mapped_column(String(80))
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class RevenueShareMonth(Base):
    """Revenue entered for one month of a `reported`-basis revenue share."""

    __tablename__ = "revenue_share_months"
    __table_args__ = (UniqueConstraint("revenue_share_id", "month"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    revenue_share_id: Mapped[int] = mapped_column(ForeignKey("revenue_shares.id", ondelete="CASCADE"), index=True)
    month: Mapped[date] = mapped_column(Date)  # first of the month
    revenue: Mapped[Decimal] = mapped_column(MONEY)


class CompanyEntry(Base):
    """One income, expense, member contribution, distribution, or revenue-share funding. Amounts are positive;
    `kind` decides the meaning."""

    __tablename__ = "company_entries"

    id: Mapped[int] = mapped_column(primary_key=True)
    company_id: Mapped[int] = mapped_column(ForeignKey("companies.id", ondelete="CASCADE"), index=True)
    kind: Mapped[CompanyEntryKind] = mapped_column(_enum(CompanyEntryKind))
    date: Mapped[date] = mapped_column(Date, index=True)
    description: Mapped[str] = mapped_column(String(255))
    amount: Mapped[Decimal] = mapped_column(MONEY)
    # Free-text grouping for income and expenses (e.g. "Software"); null for member entries.
    category: Mapped[str | None] = mapped_column(String(80))
    # Who put money in or got paid; set only for contributions and distributions. A member with
    # entries can't be deleted.
    member_id: Mapped[int | None] = mapped_column(ForeignKey("company_members.id", ondelete="RESTRICT"))
    # Income and expenses can belong to a product. A product with entries can't be deleted.
    product_id: Mapped[int | None] = mapped_column(
        ForeignKey("company_products.id", ondelete="RESTRICT"), index=True
    )
    # Set on an expense that pays a revenue share, and on funding received from its payee. An agreement
    # with either can't be deleted.
    revenue_share_id: Mapped[int | None] = mapped_column(
        ForeignKey("revenue_shares.id", ondelete="RESTRICT"), index=True
    )
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
