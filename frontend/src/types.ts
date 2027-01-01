export type CategoryKind = 'income' | 'expense';
export type CategoryColor = 'blue' | 'orange' | 'teal' | 'violet' | 'gold' | 'pink' | 'green' | 'plum' | 'gray';
export type Frequency = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly' | 'quarterly' | 'annual';
export type AccountKind = 'asset' | 'liability';
export type AssetType = 'stock' | 'etf' | 'crypto' | 'cash';
export type DeductionType = 'retirement' | 'insurance' | 'hsa' | 'tax' | 'other';
export type DeductionStage = 'pre_tax' | 'tax' | 'post_tax';

export interface Category {
  id: number;
  name: string;
  kind: CategoryKind;
  color: CategoryColor;
  is_archived: boolean;
  /** The category imported credit card payments go to. */
  is_card_payments: boolean;
}

export interface BudgetItem {
  id: number;
  name: string;
  category: Category;
  amount: number;
  frequency: Frequency;
  monthly_amount: number;
  notes: string | null;
  /** Expenses paid with a credit card; a bank statement only shows them inside card payments. */
  paid_by_card: boolean;
  /** Pay before deductions. When set, `amount` is take-home pay. */
  gross_amount: number | null;
  monthly_gross_amount: number | null;
  deductions: Deduction[];
}

export interface Deduction {
  name: string;
  type: DeductionType;
  pre_tax: boolean;
  amount: number;
}

export interface BudgetItemInput {
  name: string;
  category_id: number;
  amount: number;
  frequency: Frequency;
  notes: string | null;
  paid_by_card: boolean;
  gross_amount: number | null;
  deductions: Deduction[];
}

/** Yearly totals for one paycheck or all combined; divide by 12 for monthly, or paychecks_per_year for one paycheck. */
export interface PaycheckBreakdown {
  budget_item_id: number | null;
  name: string;
  paychecks: number;
  paychecks_per_year: number | null;
  annual_gross: number;
  annual_pre_tax: number;
  annual_taxes: number;
  annual_after_tax: number;
  annual_post_tax: number;
  annual_unitemized: number;
  annual_take_home: number;
  lines: { name: string; type: DeductionType; stage: DeductionStage; annual_amount: number }[];
}

export interface BudgetSummary {
  monthly_income: number;
  monthly_expenses: number;
  monthly_surplus: number;
  by_category: { category_id: number; name: string; kind: CategoryKind; color: CategoryColor; monthly_amount: number }[];
  paycheck: PaycheckBreakdown | null;
  paycheck_items: PaycheckBreakdown[];
}

export interface Account {
  id: number;
  name: string;
  kind: AccountKind;
  subtype: string;
  sync_from_holdings: boolean;
  is_archived: boolean;
  notes: string | null;
}

export interface AccountInput {
  name: string;
  kind: AccountKind;
  subtype: string;
  sync_from_holdings: boolean;
  notes: string | null;
}

export interface BalanceRow {
  account: Account;
  balance: number | null;
  previous_balance: number | null;
}

export interface BalanceSheet {
  month: string;
  rows: BalanceRow[];
  total_assets: number;
  total_liabilities: number;
  net_worth: number;
}

export interface NetWorthPoint {
  month: string;
  /** Null for a month with nothing recorded between recorded months. */
  assets: number | null;
  liabilities: number | null;
  net_worth: number | null;
}

export interface Transaction {
  id: number;
  date: string;
  description: string;
  amount: number;
  category: Category;
  is_unexpected: boolean;
  notes: string | null;
  account_id: number | null;
  /** 'manual' or 'statement' (imported from a bank statement). */
  source: string;
  statement_import_id: number | null;
}

export interface TransactionInput {
  date: string;
  description: string;
  amount: number;
  category_id: number;
  is_unexpected: boolean;
  notes: string | null;
  account_id: number | null;
}

export interface StatementCategory {
  category_id: number;
  name: string;
  kind: CategoryKind;
  color: CategoryColor;
  actual: number;
  unexpected: number;
  budgeted: number;
  /** On the card payments line in a statement month: the paid-by-card budget items it covers. */
  card_items: string[];
}

/** Which transactions make up a month's totals; the other kind only explains them. */
export type TotalsFrom = 'statement' | 'manual';

export interface IncomeStatement {
  month: string;
  totals_from: TotalsFrom;
  has_statement: boolean;
  /** The household's own notes about the month. */
  notes: string | null;
  total_income: number;
  total_expenses: number;
  net: number;
  unexpected_income: number;
  unexpected_expenses: number;
  budgeted_income: number;
  budgeted_expenses: number;
  categories: StatementCategory[];
}

export interface PreviewAccount {
  key: string;
  name: string;
  kind: string;
  last4: string;
  beginning: number | null;
  ending: number | null;
  row_total: number;
  /** Ending − (beginning + rows); anything but 0 means some lines weren't read. */
  difference: number | null;
  account_id: number | null;
}

export interface PreviewRow {
  key: string;
  date: string;
  account_key: string;
  section: string;
  bank_type: string;
  description: string;
  /** Signed: deposits positive, withdrawals negative. */
  amount: number;
  category_id: number | null;
  skip: boolean;
  reason: string;
  duplicate: boolean;
}

export interface StatementPreview {
  bank: string;
  period_start: string;
  period_end: string;
  month: string;
  accounts: PreviewAccount[];
  rows: PreviewRow[];
}

export interface StatementImportInput {
  bank: string;
  file_name: string;
  period_start: string;
  period_end: string;
  accounts: Pick<PreviewAccount, 'key' | 'name' | 'beginning' | 'ending' | 'account_id'>[];
  rows: Pick<PreviewRow, 'key' | 'date' | 'account_key' | 'description' | 'amount' | 'category_id' | 'skip'>[];
  update_balances: boolean;
}

export interface StatementImport {
  id: number;
  bank: string;
  file_name: string;
  period_start: string;
  period_end: string;
  accounts: { key: string; name: string; beginning: string | null; ending: string | null; account_id: number | null }[];
  transaction_count: number;
  created_at: string;
}

export interface IncomeTrendPoint {
  month: string;
  income: number;
  expenses: number;
  net: number;
  unexpected_income: number;
  unexpected_expenses: number;
}

export interface YearTotals {
  income: number;
  expenses: number;
  net: number;
  /** Net as a share of income; null without income. */
  savings_rate: number | null;
}

export interface YearNetWorth {
  start_month: string;
  end_month: string;
  start: number;
  end: number;
  /** Cash, Investments, Other assets, Liabilities (amounts owed, positive); only those with a balance. */
  groups: { name: string; start: number; end: number }[];
  /** Accounts with no balance at the start. */
  new_accounts: string[];
  /** The last month with any balances, and the active accounts still without one there. */
  latest_month: string;
  missing_accounts: string[];
}

export interface YearAccount {
  id: number;
  name: string;
  /** A liability's balances are positive amounts owed. */
  kind: AccountKind;
  /** The same months for every account; null when nothing was entered. */
  points: { month: string; balance: number | null }[];
}

/** Every account's balance at the end of December, or of the latest month to go by until it has any. */
export interface YearEndBalances {
  month: string;
  /** The month's last day, or today while it's still running. */
  as_of: string;
  /** Balances are null when none was entered for the month; those accounts aren't in the totals. */
  groups: { name: string; total: number; accounts: { id: number; name: string; subtype: string; balance: number | null }[] }[];
  assets: number;
  net_worth: number;
}

export interface YearReviewItem {
  id: number;
  date: string;
  description: string;
  category: string;
  amount: number;
}

export interface YearReview {
  year: number;
  years: number[];
  is_complete: boolean;
  through: string;
  totals: YearTotals;
  /** The year before, when both years have all twelve months recorded. */
  previous: YearTotals | null;
  months: { month: string; income: number; expenses: number; net: number; recorded: boolean }[];
  notes: string | null;
  net_worth: YearNetWorth | null;
  /** Accounts with a balance in the year, largest first. */
  accounts: YearAccount[];
  year_end: YearEndBalances | null;
  dividends: number;
  realized_gain: number | null;
  investments: {
    ticker: string;
    asset_type: AssetType;
    dividends: number;
    sales: number;
    realized_gain: number | null;
    sales_without_cost: number;
  }[];
  /** The ten largest unexpected items of each kind, largest first. */
  largest_expenses: YearReviewItem[];
  largest_income: YearReviewItem[];
  /** Set when dividends or the ledger only started being tracked after January 1. */
  dividends_since: string | null;
  ledger_since: string | null;
}

export interface Holding {
  id: number;
  ticker: string;
  asset_type: AssetType;
  quantity: number;
  /** What was paid per share/coin. */
  cost_per_unit: number | null;
  /** Total cost: quantity x cost_per_unit. */
  cost_basis: number | null;
  account_id: number | null;
  account_name: string | null;
  notes: string | null;
  /** Dividends buy more shares instead of going to cash (stocks and ETFs). */
  reinvest_dividends: boolean;
  price: number | null;
  price_date: string | null;
  previous_close: number | null;
  market_value: number | null;
  day_change: number | null;
  gain: number | null;
}

export interface HoldingInput {
  ticker: string;
  asset_type: AssetType;
  quantity: number;
  cost_per_unit: number | null;
  account_id: number | null;
  notes: string | null;
  reinvest_dividends: boolean;
  /** New holdings only: take the cost out of the account's cash holding (logged as a buy). */
  pay_from_cash?: boolean;
}

/** Buy more of a holding or sell some (for cash: deposit or withdraw). `price` is per share, required except for cash. */
export interface TradeInput {
  side: 'buy' | 'sell';
  quantity: number;
  price: number | null;
  /** YYYY-MM-DD; today when left out. */
  date?: string | null;
  /** Pay a buy from the account's cash, or put a sale's proceeds into it. */
  use_cash?: boolean;
}

export type InvestmentTxnKind = 'buy' | 'sell' | 'deposit' | 'withdraw' | 'add' | 'dividend';

/** A line in the investment ledger. Deleting one doesn't change holdings. */
export interface InvestmentTransaction {
  id: number;
  date: string;
  kind: InvestmentTxnKind;
  asset_type: AssetType;
  ticker: string;
  account_id: number | null;
  account_name: string | null;
  /** Shares or coins; dollars for cash. */
  quantity: number;
  price: number | null;
  amount: number | null;
  /** Sells of a holding with an average cost. */
  realized_gain: number | null;
  /** How the account's cash changed (negative when a buy was paid from it). */
  cash_change: number | null;
}

/** A dividend a holding earned: pending from its ex-date, added to cash (or reinvested) on its pay date. */
export interface Dividend {
  id: number;
  ticker: string;
  asset_type: AssetType;
  account_id: number | null;
  account_name: string | null;
  ex_date: string;
  pay_date: string;
  /** The provider doesn't give pay dates for funds, so theirs are estimated from the ex-date. */
  pay_date_estimated: boolean;
  shares: number;
  per_share: number;
  amount: number;
  status: 'pending' | 'paid';
  /** Pending: will buy shares. Paid: bought shares. */
  reinvested: boolean;
  reinvested_shares: number | null;
}

export interface DividendInput {
  amount: number;
  pay_date: string;
}

export interface RefreshRun {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: 'running' | 'success' | 'partial' | 'failed';
  tickers_updated: number;
  message: string | null;
}

export interface PortfolioSummary {
  total_value: number;
  total_cost: number | null;
  total_gain: number | null;
  day_change: number;
  last_refresh: RefreshRun | null;
  /** Minutes between refreshes while the market is open; 0 when prices refresh only in the evening. */
  intraday_minutes: number;
}

export interface PortfolioPoint {
  date: string;
  value: number;
}

/** Reference info for a credit card. Never card numbers or logins. */
export interface CreditCard {
  id: number;
  name: string;
  issuer: string | null;
  payment_url: string | null;
  annual_fee: number;
  /** 1-12: the month the annual fee posts. */
  annual_fee_month: number | null;
  benefits: string[];
  notes: string | null;
}

export type CreditCardInput = Omit<CreditCard, 'id'>;

// ---------- Companies ----------

export interface CompanyMember {
  id: number;
  name: string;
  /** 0-100. A company's members never total more than 100. */
  equity_percent: number;
}

export interface CompanyProduct {
  id: number;
  name: string;
  description: string | null;
}

export type CompanyProductInput = Omit<CompanyProduct, 'id'>;

export interface Company {
  id: number;
  name: string;
  description: string | null;
  members: CompanyMember[];
  products: CompanyProduct[];
  /** Your access to it. */
  role?: AccessRole;
}

export type CompanyInput = { name: string; description: string | null };
export type CompanyMemberInput = Omit<CompanyMember, 'id'>;

export interface CompanyListItem extends Omit<Company, 'products'> {
  year: number;
  income: number;
  expenses: number;
  net: number;
  contributions_total: number;
  distributions_total: number;
  /** Years with entries, newest first. */
  years: number[];
}

/** funding: money a revenue-share payee paid for their share. A liability repaid by payments to them, not income. */
export type CompanyEntryKind = 'income' | 'expense' | 'contribution' | 'distribution' | 'funding';

/** Entry kinds that belong to a member rather than a category. */
export const MEMBER_KINDS: CompanyEntryKind[] = ['contribution', 'distribution'];

export interface CompanyEntry {
  id: number;
  kind: CompanyEntryKind;
  date: string;
  description: string;
  amount: number;
  /** Income and expenses only. */
  category: string | null;
  /** Contributions and distributions only: who put the money in or was paid. */
  member_id: number | null;
  /** Income and expenses only. */
  product_id: number | null;
  /** Set on an expense that pays a revenue share, and on funding (required) from its payee. */
  revenue_share_id: number | null;
  notes: string | null;
  /** On a revenue-share payment: the part that repaid funding, so isn't an expense. */
  funding_repaid?: number | null;
}

export type CompanyEntryInput = Omit<CompanyEntry, 'id' | 'funding_repaid'>;

export interface CompanyMemberSummary {
  member_id: number;
  name: string;
  equity_percent: number;
  contributed_year: number;
  contributed_total: number;
  distributed_year: number;
  distributed_total: number;
  /** The year's net profit times their equity. A paper share, not money paid out. */
  profit_share: number;
}

export interface CompanyProductSummary {
  product_id: number | null;
  name: string;
  income: number;
  cost_of_revenue: number;
  other_expenses: number;
  net: number;
}

export interface CompanySummary {
  company_id: number;
  year: number;
  income: number;
  expenses: number;
  net: number;
  contributions_year: number;
  contributions_total: number;
  distributions_year: number;
  distributions_total: number;
  equity_assigned: number;
  /** Revenue-share payments and the fee categories agreements subtract. Part of `expenses`. */
  cost_of_revenue: number;
  /** Revenue-share funding received this year (a liability, not income). */
  funding_received: number;
  /** The part of this year's revenue-share payments that repaid funding. Not in `expenses`. */
  funding_repaid: number;
  months: { month: string; income: number; expenses: number }[];
  members: CompanyMemberSummary[];
  /** One row per product, then "No product" (product_id null) if anything is untagged. Empty without products. */
  products: CompanyProductSummary[];
  /** Years with entries, newest first. */
  years: number[];
  income_categories: string[];
  expense_categories: string[];
}

/** income: a % of recorded income (optionally one product's) after fee categories. reported: a % of revenue entered monthly. */
export type RevenueShareBasis = 'income' | 'reported';

export interface RevenueShareInput {
  payee: string;
  basis: RevenueShareBasis;
  product_id: number | null;
  rate_percent: number;
  /** Income basis: expense categories subtracted before the rate applies (platform fees). */
  deduct_categories: string[];
  start_date: string;
  end_date: string | null;
  /** Category for payment entries. */
  category: string;
  notes: string | null;
}

export interface RevenueShare extends RevenueShareInput {
  id: number;
  terms: string;
  earned_year: number;
  paid_year: number;
  earned_total: number;
  paid_total: number;
  /** Earned minus paid, all time. Negative means overpaid or paid ahead. */
  balance_due: number;
  /** Reported basis: finished months with no revenue entered ('YYYY-MM'), oldest first. */
  missing_months: string[];
  /** Funding received from the payee, repaid by payments, and still owed, all time. */
  funding_received: number;
  funding_repaid: number;
  funding_outstanding: number;
}

export interface RevenueShareMonth {
  month: string;
  /** Reported basis: null when nothing's been entered. */
  revenue: number | null;
  deductions: number;
  base: number;
  earned: number;
  paid: number;
  /** Balance due at the end of the month. */
  balance: number;
}

/** What an import of a Tallyvio export file brought in. */
export interface ImportResult {
  household: boolean;
  /** Names of the companies added. */
  companies: string[];
  transactions: number;
  entries: number;
  holdings: number;
}

export type AccessRole = 'owner' | 'editor' | 'viewer';

/** Who's signed in, and what they can open. */
export interface Me {
  auth_mode: 'none' | 'google';
  user: { id: number; email: string; name: string | null; picture_url: string | null; is_local: boolean; terms_version: string | null };
  /** Signed-in accounts: first-time setup isn't done / the current terms haven't been agreed to. */
  needs_setup: boolean;
  needs_terms: boolean;
  /** Can open the Admin page (ADMIN_EMAILS). */
  is_admin: boolean;
  /** Their own household first, then ones shared with them. */
  households: { id: number; name: string; timezone: string; role: AccessRole; owner_name: string | null }[];
  companies: { id: number; name: string; role: AccessRole }[];
}

/** The Admin page: account details only, never anything inside a household or company. */
export interface AdminUser {
  id: number;
  email: string;
  name: string | null;
  picture_url: string | null;
  created_at: string;
  last_login_at: string | null;
  last_seen_at: string | null;
  onboarded: boolean;
  /** Agreed to the current Terms and Privacy Policy. */
  terms_current: boolean;
  active_sessions: number;
  /** How many households / companies they can open (own or shared). */
  households: number;
  companies: number;
  is_admin: boolean;
}

export interface AdminOverview {
  stats: {
    users: number;
    new_7d: number;
    new_30d: number;
    active_7d: number;
    active_30d: number;
    onboarded: number;
    households: number;
    companies: number;
    pending_invites: number;
  };
  /** Newest sign-up first. */
  users: AdminUser[];
}

/** Who can open a household or company. Invites are only listed for the owner. */
export interface AccessList {
  people: { user_id: number; name: string | null; email: string; picture_url: string | null; role: AccessRole; is_you: boolean }[];
  invites: { id: number; email: string; role: AccessRole; created_at: string }[];
  can_manage: boolean;
}

/** An invite waiting for you. */
export interface MyInvite {
  id: number;
  kind: 'household' | 'company';
  name: string;
  role: AccessRole;
  invited_by: string | null;
  created_at: string;
}

/** Public facts about this install (no sign-in needed). */
export interface Site {
  auth_mode: 'none' | 'google';
  operator_name: string | null;
  contact_email: string | null;
  governing_law: string | null;
  /** The date of the current Terms and Privacy Policy, YYYY-MM-DD. */
  terms_version: string;
  /** APP_VERSION from the compose file, if set. */
  version: string | null;
}

// ---------- Vehicles ----------

export type VehicleEntryKind = 'service' | 'expense' | 'mileage';
export type VehicleRenewalKind = 'registration' | 'insurance' | 'warranty';

export interface VehicleInput {
  name: string;
  year: number | null;
  make: string | null;
  model: string | null;
  vin: string | null;
  purchase_date: string | null;
  purchase_price: number | null;
  purchase_mileage: number | null;
  sold_date: string | null;
  sold_price: number | null;
  sold_mileage: number | null;
  /** The Balance Sheet account its value is read from. */
  account_id: number | null;
  notes: string | null;
}

export interface VehicleRenewalInput {
  kind: VehicleRenewalKind;
  name: string | null;
  expires_on: string | null;
  /** Warranties only. */
  expires_mileage: number | null;
  cost: number | null;
  /** Paid every this many months; null for once. */
  cost_months: number | null;
  notes: string | null;
}

export interface VehicleRenewal extends VehicleRenewalInput {
  id: number;
}

export interface Vehicle extends VehicleInput {
  id: number;
  renewals: VehicleRenewal[];
  mileage: number | null;
  mileage_date: string | null;
  spent_this_year: number;
  spent_total: number;
  last_service_date: string | null;
  last_service: string | null;
  value: number | null;
  value_month: string | null;
  net_cost: number | null;
}

export interface VehicleEntryInput {
  kind: VehicleEntryKind;
  date: string;
  description: string | null;
  vendor: string | null;
  mileage: number | null;
  amount: number | null;
  notes: string | null;
  on_income_statement: boolean;
}

export interface VehicleAttachment {
  id: number;
  name: string;
  content_type: string;
  size: number;
}

export interface VehicleEntry extends Omit<VehicleEntryInput, 'on_income_statement'> {
  id: number;
  vehicle_id: number;
  /** The unexpected expense it added to the Income Statement. */
  transaction_id: number | null;
  attachments: VehicleAttachment[];
}
