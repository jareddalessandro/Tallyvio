import { AreaChart } from '@mantine/charts';
import {
  ActionIcon,
  Alert,
  Anchor,
  Autocomplete,
  Badge,
  Box,
  Button,
  Collapse,
  Grid,
  Group,
  Modal,
  NumberInput,
  Pagination,
  Progress,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { useMediaQuery } from '@mantine/hooks';
import {
  IconAlertTriangle,
  IconArrowsExchange,
  IconCash,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconInfoCircle,
  IconPencil,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconTrash,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';

import { api } from '../api';
import {
  confirmDelete,
  Delta,
  Editable,
  EmptyState,
  Figure,
  PageHeader,
  RowActions,
  SectionCard,
  SortableTh,
  StatCard,
  useAppMutation,
  YearSelect,
  type SortDir,
  type YearFilter,
} from '../components/common';
import { Dividends } from '../components/Dividends';
import { dateLabel, money, moneyCompact, percent, perShare, quantity, signedMoney, signedPercent, thisYear, yearOf } from '../format';
import type {
  AssetType,
  Holding,
  HoldingInput,
  InvestmentTransaction,
  InvestmentTxnKind,
  PortfolioPoint,
  TradeInput,
} from '../types';

const ASSET_LABELS: Record<AssetType, string> = { stock: 'Stock', etf: 'ETF', crypto: 'Crypto', cash: 'Cash' };
const RANGES = ['1M', '3M', '6M', 'YTD', '1Y'] as const;
type Range = (typeof RANGES)[number];
const RANGE_DAYS: Record<Exclude<Range, 'YTD'>, number> = { '1M': 30, '3M': 91, '6M': 182, '1Y': 365 };
const RANGE_LABELS: Record<Range, string> = {
  '1M': 'past month',
  '3M': 'past 3 months',
  '6M': 'past 6 months',
  YTD: 'year to date',
  '1Y': 'past year',
};

// Year to date runs from last year's final close (Dec 31), so the history opens on that day.
const rangeStart = (range: Range) =>
  range === 'YTD' ? dayjs().startOf('year').subtract(1, 'day').startOf('day') : dayjs().subtract(RANGE_DAYS[range], 'day').startOf('day');
const rangeDays = (range: Range) => Math.max(1, dayjs().startOf('day').diff(rangeStart(range), 'day'));

/** Change from the first point to the last; if history doesn't reach back to the range start, say since when. */
function performance(history: PortfolioPoint[], range: Range) {
  const first = history[0];
  const last = history[history.length - 1];
  const change = history.length >= 2 ? last.value - first.value : null;
  return {
    change,
    pct: change != null && first.value > 0 ? change / first.value : null,
    label: first && dayjs(first.date).isAfter(rangeStart(range), 'day') ? `since ${dateLabel(first.date)}` : RANGE_LABELS[range],
  };
}

const paysDividends = (type: AssetType) => type === 'stock' || type === 'etf';

type Editing = { holding: Holding | null } | null;

const UNASSIGNED = 'unassigned';
/** How often an open Investments page re-reads prices. */
const LIVE_MS = 5 * 60_000;

type SortKey = 'ticker' | 'value' | 'allocation' | 'gain' | 'return';
type Sort = { key: SortKey; dir: SortDir };
const DEFAULT_SORT: Sort = { key: 'ticker', dir: 'asc' };
const SORT_STORAGE_KEY = 'tallyvio.holdings-sort';

// The chosen sort is a per-browser convenience; storage can be unavailable, so fall back quietly.
function loadSort(): Sort {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT_STORAGE_KEY) ?? 'null');
    if (saved?.key in COMPARE && (saved.dir === 'asc' || saved.dir === 'desc')) return saved;
  } catch {
    /* ignore */
  }
  return DEFAULT_SORT;
}

function saveSort(sort: Sort) {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sort));
  } catch {
    /* ignore */
  }
}

export default function StocksPage() {
  const [range, setRange] = useState<Range>('3M');
  const [editing, setEditing] = useState<Editing>(null);
  const [trading, setTrading] = useState<Holding | null>(null);
  const [sort, setSort] = useState<Sort>(loadSort);

  // Prices refresh on the server during market hours, so an open page checks back every few minutes
  // (only while it's visible; TanStack skips hidden tabs).
  const { data: holdings = [], isLoading } = useQuery({ queryKey: ['holdings'], queryFn: api.holdings, refetchInterval: LIVE_MS });
  const { data: summary } = useQuery({ queryKey: ['portfolio-summary'], queryFn: api.portfolioSummary, refetchInterval: LIVE_MS });
  const { data: accounts = [] } = useQuery({ queryKey: ['accounts'], queryFn: () => api.accounts() });
  const { data: ledger = [] } = useQuery({ queryKey: ['investment-transactions'], queryFn: api.investmentTransactions });
  const { data: dividends = [] } = useQuery({ queryKey: ['dividends'], queryFn: api.dividends, refetchInterval: LIVE_MS });
  // ?account=<id> (or 'unassigned') narrows the holdings table to one account. Set by the selector above
  // the table and by the "From Investments" link on the Balance Sheet. Without it, all accounts show combined.
  const [params, setParams] = useSearchParams();
  const accountParam = params.get('account');
  const accountFilter = accountParam == null ? null : accountParam === UNASSIGNED ? UNASSIGNED : Number(accountParam);
  const filterName =
    accountFilter === UNASSIGNED ? 'Unassigned' : accounts.find((a) => a.id === accountFilter)?.name ?? 'this account';
  // The Ledger follows the account selector, then the ledger's own holding search.
  const [ledgerSearch, setLedgerSearch] = useState('');
  // Both cards show the current year until you pick another; each has its own choice.
  const [ledgerYear, setLedgerYear] = useState<YearFilter>(thisYear);
  const [dividendYear, setDividendYear] = useState<YearFilter>(thisYear);
  const accountLedger =
    accountFilter == null
      ? ledger
      : ledger.filter((t) => (accountFilter === UNASSIGNED ? t.account_id == null : t.account_id === accountFilter));
  const dividendsShown =
    accountFilter == null
      ? dividends
      : dividends.filter((d) => (accountFilter === UNASSIGNED ? d.account_id == null : d.account_id === accountFilter));
  const yearLedger = ledgerYear === 'all' ? accountLedger : accountLedger.filter((t) => yearOf(t.date) === ledgerYear);
  const ledgerTickers = [...new Set(yearLedger.map(ledgerTicker))].sort((a, b) => a.localeCompare(b));
  const ledgerShown = filterLedger(yearLedger, ledgerSearch);
  const shown =
    accountFilter == null
      ? holdings
      : holdings.filter((h) => (accountFilter === UNASSIGNED ? h.account_id == null : h.account_id === accountFilter));
  // Accounts that hold something, plus the selected one even if it's empty (e.g. linked from the Balance Sheet).
  const accountOptions = [
    { value: '', label: 'All accounts' },
    ...accounts
      .filter((a) => a.id === accountFilter || holdings.some((h) => h.account_id === a.id))
      .map((a) => ({ value: String(a.id), label: a.name })),
    ...(holdings.some((h) => h.account_id == null) ? [{ value: UNASSIGNED, label: 'Unassigned' }] : []),
  ];
  const { data: history = [] } = useQuery({
    queryKey: ['portfolio-history', range],
    queryFn: () => api.portfolioHistory(rangeDays(range)),
    refetchInterval: LIVE_MS,
  });
  // The YTD card always needs this range; it shares the cache with the chart when YTD is selected.
  const { data: ytdHistory = [] } = useQuery({
    queryKey: ['portfolio-history', 'YTD'],
    queryFn: () => api.portfolioHistory(rangeDays('YTD')),
  });
  const refresh = useAppMutation(() => api.refreshPrices(), 'Prices refreshed');
  const remove = useAppMutation((id: number) => api.deleteHolding(id), 'Holding deleted');
  const deleteHolding = (h: Holding) =>
    confirmDelete(
      h.asset_type === 'cash'
        ? `cash${h.account_name ? ` in ${h.account_name}` : ''}`
        : `${h.ticker} holding${h.account_name ? ` in ${h.account_name}` : ''}`,
      () => remove.mutate(h.id),
    );
  // Phones get the holdings as an expandable list instead of the table.
  const phone = useMediaQuery('(max-width: 36em)') ?? false;

  const total = summary?.total_value ?? 0;
  const allocation = (Object.keys(ASSET_LABELS) as AssetType[])
    .map((type) => ({
      type,
      value: holdings.filter((h) => h.asset_type === type).reduce((s, h) => s + (h.market_value ?? 0), 0),
    }))
    .filter((a) => a.value > 0);
  const run = summary?.last_refresh;

  // Clicking the active column flips it; a new column starts A→Z for ticker, largest first for amounts.
  const sortBy = (key: SortKey) => {
    const dir: SortDir = sort.key === key ? (sort.dir === 'asc' ? 'desc' : 'asc') : key === 'ticker' ? 'asc' : 'desc';
    setSort({ key, dir });
    saveSort({ key, dir });
  };
  const header = (key: SortKey, label: string, align?: 'right', className?: string) => (
    <SortableTh
      label={label}
      align={align}
      className={className}
      active={sort.key === key}
      dir={sort.dir}
      onSort={() => sortBy(key)}
    />
  );
  // Allocation is against everything listed, so the rows add up to 100%.
  const holdingsTotal = shown.reduce((s, h) => s + (h.market_value ?? 0), 0);
  // Footer totals: the portfolio summary, or the filtered account's own sums.
  const totals =
    accountFilter == null
      ? { cost: summary?.total_cost, value: summary?.total_value, day: summary?.day_change, gain: summary?.total_gain }
      : {
          cost: sumOf(shown.map((h) => h.cost_basis)),
          value: sumOf(shown.map((h) => h.market_value)),
          day: sumOf(shown.map((h) => h.day_change)),
          gain: sumOf(shown.map((h) => h.gain)),
        };
  const chartData = history.map((p) => ({ date: dayjs(p.date).format('MMM D'), Value: p.value }));
  const rangePerf = performance(history, range);
  const ytd = performance(ytdHistory, 'YTD');
  // In the first days of January there's only last year's final close, until the market opens again.
  const awaitingFirstClose = ytdHistory.length === 1 && !dayjs(ytdHistory[0].date).isAfter(rangeStart('YTD'), 'day');

  return (
    <>
      <PageHeader
        title="Investments"
        description={`Stocks, ETFs, crypto, and cash held in your accounts. ${
          summary?.intraday_minutes
            ? `Prices refresh every ${summary.intraday_minutes} minutes while the market is open, and again each evening.`
            : 'Prices refresh automatically every evening.'
        }`}
        actions={
          <>
            {run?.finished_at && (
              <Tooltip
                label={run.status === 'success' ? 'All prices updated' : run.message ?? `Refresh ${run.status}`}
                multiline
                maw={320}
              >
                <Group gap={4} wrap="nowrap" mr="xs">
                  {run.status === 'success' ? (
                    <IconCheck size={14} className="delta-up" aria-label="Prices updated" />
                  ) : (
                    <IconAlertTriangle size={14} className="delta-down" aria-label="Some prices failed to update" />
                  )}
                  <Text size="xs" c="dimmed">
                    {run.status === 'success' ? 'Prices updated' : 'Price refresh had problems'}{' '}
                    {dayjs(run.finished_at).format('MMM D, h:mm A')}
                  </Text>
                </Group>
              </Tooltip>
            )}
            <Editable>
              <Button
                variant="default"
                leftSection={<IconRefresh size={16} />}
                loading={refresh.isPending}
                onClick={() => refresh.mutate(undefined)}
                disabled={!holdings.some((h) => h.asset_type !== 'cash')}
              >
                Refresh prices
              </Button>
              <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing({ holding: null })}>
                Add holding
              </Button>
            </Editable>
          </>
        }
      />

      <SimpleGrid cols={{ base: 1, sm: 3 }} mb="xl">
        <StatCard
          label="Portfolio value"
          value={money(summary?.total_value)}
          footer={
            summary &&
            holdings.length > 0 && (
              <Delta
                value={summary.day_change}
                suffix={dayPercent(summary.total_value, summary.day_change) ?? 'today'}
              />
            )
          }
        />
        <StatCard
          label="Total gain / loss"
          value={
            summary?.total_gain == null ? (
              '—'
            ) : (
              <span className={summary.total_gain < 0 ? 'delta-down' : 'delta-up'}>
                {summary.total_gain < 0 ? '−' : '+'}
                {money(Math.abs(summary.total_gain))}
              </span>
            )
          }
          footer={
            summary?.total_cost
              ? `${percent((summary.total_gain ?? 0) / summary.total_cost)} on ${money(summary.total_cost)} invested`
              : 'Add what you paid per share to track gains'
          }
        />
        <StatCard
          label="Current holdings YTD"
          value={
            ytd.change == null ? (
              '—'
            ) : (
              <span className={ytd.change < 0 ? 'delta-down' : 'delta-up'}>
                {ytd.change < 0 ? '−' : '+'}
                {money(Math.abs(ytd.change))}
              </span>
            )
          }
          footer={ytd.pct != null ? `${signedPercent(ytd.pct)} ${ytd.label}` : awaitingFirstClose
                ? `Starts with ${thisYear()}'s first close`
                : 'Not enough price history yet'
          }
        />
      </SimpleGrid>

      <Stack gap="lg">
        <SectionCard
          title="Holdings"
          actions={
            holdings.length > 0 && (
              // Phones: the account and a sort dropdown share a row (the list has no sortable headers).
              <Group gap="xs" wrap="nowrap" w={{ base: '100%', xs: 'auto' }}>
                <Select
                  w={{ base: 'auto', xs: 220 }}
                  style={phone ? { flex: 1, minWidth: 0 } : undefined}
                  aria-label="Show holdings for"
                  data={accountOptions}
                  value={accountParam ?? ''}
                  onChange={(v) => setParams(v ? { account: v } : {})}
                  allowDeselect={false}
                  comboboxProps={{ withinPortal: true }}
                />
                {phone && (
                  <Select
                    w={160}
                    aria-label="Sort holdings"
                    data={PHONE_SORTS}
                    // Allocation orders the same as value.
                    value={`${sort.key === 'allocation' ? 'value' : sort.key}-${sort.dir}`}
                    onChange={(v) => {
                      if (!v) return;
                      const [key, dir] = v.split('-') as [SortKey, SortDir];
                      setSort({ key, dir });
                      saveSort({ key, dir });
                    }}
                    allowDeselect={false}
                    comboboxProps={{ withinPortal: true }}
                  />
                )}
              </Group>
            )
          }
        >
          {isLoading ? null : accountFilter != null && shown.length === 0 ? (
            <EmptyState message={`No holdings are linked to ${filterName} yet.`} />
          ) : holdings.length === 0 ? (
            <EmptyState
              message="Add the stocks, ETFs, crypto, and cash you own."
              action={
                <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setEditing({ holding: null })}>
                  Add holding
                </Button>
              }
            />
          ) : phone ? (
            <HoldingsList
              holdings={shown}
              sort={sort}
              total={holdingsTotal}
              totals={totals}
              onEdit={(h) => setEditing({ holding: h })}
              onTrade={setTrading}
              onDelete={deleteHolding}
            />
          ) : (
            <Table.ScrollContainer minWidth={990} className="phone-fit">
              <Table highlightOnHover verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    {header('ticker', 'Ticker')}
                    <Table.Th className="hide-xs">Account</Table.Th>
                    <Table.Th ta="right" className="hide-xs">
                      Quantity
                    </Table.Th>
                    <Table.Th ta="right" className="hide-xs">
                      Avg cost
                    </Table.Th>
                    <Table.Th ta="right" className="hide-xs">
                      Price
                    </Table.Th>
                    {header('value', 'Value', 'right')}
                    {header('allocation', 'Allocation', 'right', 'hide-xs')}
                    <Table.Th ta="right" className="hide-xs">
                      Today
                    </Table.Th>
                    {header('gain', 'Gain / loss', 'right', 'hide-xs')}
                    {header('return', 'Return', 'right', 'hide-xs')}
                    <Table.Th w={100} />
                  </Table.Tr>
                </Table.Thead>
                <HoldingsBody
                  holdings={shown}
                  sort={sort}
                  total={holdingsTotal}
                  onEdit={(h) => setEditing({ holding: h })}
                  onTrade={setTrading}
                  onDelete={deleteHolding}
                />
                <Table.Tfoot>
                  <Table.Tr>
                    <Table.Th>Total</Table.Th>
                    <Table.Th colSpan={2} className="hide-xs" />
                    <Table.Th ta="right" className="num hide-xs">
                      {money(totals.cost)}
                    </Table.Th>
                    <Table.Th className="hide-xs" />
                    <Table.Th ta="right" className="num">
                      {money(totals.value)}
                    </Table.Th>
                    <Table.Th ta="right" className="num hide-xs">
                      {holdingsTotal > 0 ? '100%' : '—'}
                    </Table.Th>
                    <Table.Th ta="right" className="hide-xs">
                      <Group justify="flex-end">
                        <Delta value={totals.day} />
                      </Group>
                    </Table.Th>
                    <Table.Th ta="right" className="hide-xs">
                      <Group justify="flex-end">
                        <Delta value={totals.gain} />
                      </Group>
                    </Table.Th>
                    <Table.Th ta="right" className="hide-xs">
                      <Group justify="flex-end">
                        <Delta value={returnOf(totals.gain, totals.cost)} format={signedPercent} />
                      </Group>
                    </Table.Th>
                    <Table.Th />
                  </Table.Tr>
                </Table.Tfoot>
              </Table>
            </Table.ScrollContainer>
          )}
        </SectionCard>

        {holdings.length > 0 && (
          <Grid gutter="lg">
            <Grid.Col span={{ base: 12, lg: 8 }}>
              <SectionCard
                title="Current holdings over time"
                actions={
                  <SegmentedControl
                    size="xs"
                    value={range}
                    onChange={(v) => setRange(v as Range)}
                    data={[...RANGES]}
                  />
                }
              >
                {chartData.length < 2 ? (
                  <EmptyState message="Not enough price history yet." />
                ) : (
                  <>
                    <Group gap="xs" mb="sm" align="baseline">
                      <Delta
                        value={rangePerf.change}
                        size="md"
                        suffix={rangePerf.pct != null ? `(${signedPercent(rangePerf.pct)})` : undefined}
                      />
                      <Text size="sm" c="dimmed">
                        {rangePerf.label}
                      </Text>
                    </Group>
                    <AreaChart
                      h={260}
                      data={chartData}
                      dataKey="date"
                      series={[{ name: 'Value', color: 'var(--trend)' }]}
                      curveType="linear"
                      strokeWidth={2}
                      fillOpacity={0.2}
                      withDots={false}
                      valueFormatter={(v) => money(v)}
                      yAxisProps={{ tickFormatter: (v: number) => moneyCompact(v), width: 70, domain: ['auto', 'auto'] }}
                      xAxisProps={{ minTickGap: 32 }}
                      gridAxis="x"
                      strokeDasharray="0"
                    />
                    <Text size="xs" c="dimmed" mt="xs">
                      What the shares and cash you hold today would have been worth on each day. It doesn&apos;t show when
                      you added or withdrew money, so past values can differ from your actual balances.
                    </Text>
                  </>
                )}
              </SectionCard>
            </Grid.Col>
            <Grid.Col span={{ base: 12, lg: 4 }}>
              <SectionCard title="Allocation">
                <Stack gap="lg">
                  {allocation.map((a) => (
                    <div key={a.type}>
                      <Group justify="space-between" mb={4}>
                        <Text size="sm">{ASSET_LABELS[a.type]}</Text>
                        <Text size="sm" className="num">
                          {money(a.value)} · {total ? percent(a.value / total) : '—'}
                        </Text>
                      </Group>
                      <Progress value={total ? (a.value / total) * 100 : 0} color="var(--trend)" size="md" />
                    </div>
                  ))}
                </Stack>
              </SectionCard>
            </Grid.Col>
          </Grid>
        )}

        {(dividends.length > 0 || holdings.some((h) => paysDividends(h.asset_type))) && (
          <Dividends
            key={accountParam ?? ''}
            dividends={dividendsShown}
            filtered={accountFilter != null}
            year={dividendYear}
            onYear={setDividendYear}
          />
        )}

        {(holdings.length > 0 || ledger.length > 0) && (
          <SectionCard
            title="Ledger"
            actions={
              accountLedger.length > 0 || ledgerSearch ? (
                // Type to narrow by any part of a ticker; the suggestions list the holdings in the ledger
                // (they filter as you type, so a long list stays usable).
                <Group gap="xs" wrap="nowrap" w={{ base: '100%', xs: 'auto' }}>
                  <Autocomplete
                    placeholder="Search holding"
                    aria-label="Search the ledger by holding"
                    leftSection={<IconSearch size={16} stroke={1.6} />}
                    data={ledgerTickers}
                    value={ledgerSearch}
                    onChange={setLedgerSearch}
                    clearable
                    w={{ base: 'auto', xs: 220 }}
                    style={phone ? { flex: 1, minWidth: 0 } : undefined}
                  />
                  <YearSelect<YearFilter>
                    label="Ledger year"
                    value={ledgerYear}
                    onChange={setLedgerYear}
                    years={accountLedger.map((t) => yearOf(t.date))}
                    all
                  />
                </Group>
              ) : undefined
            }
          >
            <Ledger
              key={`${accountParam ?? ''}|${ledgerYear}|${ledgerSearch}`}
              entries={ledgerShown}
              filtered={accountFilter != null}
              search={ledgerSearch.trim()}
              year={ledgerYear}
              otherYears={accountLedger.length > yearLedger.length}
            />
          </SectionCard>
        )}
      </Stack>

      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing?.holding ? 'Edit holding' : 'Add holding'}>
        {editing && <HoldingForm key={editing.holding?.id ?? 'new'} holding={editing.holding} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal
        opened={trading !== null}
        onClose={() => setTrading(null)}
        title={trading ? (trading.asset_type === 'cash' ? 'Deposit or withdraw cash' : `Buy or sell ${trading.ticker}`) : ''}
      >
        {trading && <TradeForm key={trading.id} holding={trading} onDone={() => setTrading(null)} />}
      </Modal>
    </>
  );
}

/** One ticker's holdings across accounts, with combined figures for the summary row. */
interface Position {
  key: string;
  ticker: string;
  asset_type: AssetType;
  lots: Holding[];
  quantity: number;
  price: number | null;
  price_date: string | null;
  market_value: number | null;
  day_change: number | null;
  /** Share-weighted average over the lots that have a cost entered. */
  cost_per_unit: number | null;
  cost_basis: number | null;
  gain: number | null;
  lotsWithCost: number;
}

/**
 * "(+0.7%) today": the day's change against yesterday's close (value minus the change). Cash is in the
 * base, as in the chart's %. Null when there's no base to divide by.
 */
const dayPercent = (value: number | null | undefined, change: number | null | undefined) => {
  const pct = dayRate(value, change);
  return pct == null ? null : `(${signedPercent(pct)}) today`;
};

/** The day's change as a share of yesterday's value; null without a base. */
const dayRate = (value: number | null | undefined, change: number | null | undefined) => {
  if (value == null || change == null) return null;
  const base = value - change;
  return base > 0 ? change / base : null;
};

/** Gain as a share of what was paid; null without a cost (cash, or none entered). */
const returnOf = (gain: number | null | undefined, cost: number | null | undefined) =>
  gain != null && cost ? gain / cost : null;

const sumOf = (values: (number | null)[]) => {
  const known = values.filter((v): v is number => v != null);
  return known.length ? known.reduce((s, v) => s + v, 0) : null;
};

/** Group by ticker (and type, so cash never merges with the stock that trades as CASH). */
function groupPositions(holdings: Holding[]): Position[] {
  const groups = new Map<string, Holding[]>();
  for (const h of holdings) {
    const key = `${h.asset_type}:${h.ticker}`;
    groups.set(key, [...(groups.get(key) ?? []), h]);
  }
  return [...groups].map(([key, lots]) => {
    const sorted = [...lots].sort((a, b) => (a.account_name ?? '￿').localeCompare(b.account_name ?? '￿'));
    const withCost = lots.filter((l) => l.cost_basis != null);
    const costBasis = sumOf(withCost.map((l) => l.cost_basis));
    const costQty = withCost.reduce((s, l) => s + l.quantity, 0);
    return {
      key,
      ticker: lots[0].ticker,
      asset_type: lots[0].asset_type,
      lots: sorted,
      quantity: lots.reduce((s, l) => s + l.quantity, 0),
      price: lots[0].price,
      price_date: lots[0].price_date,
      market_value: sumOf(lots.map((l) => l.market_value)),
      day_change: sumOf(lots.map((l) => l.day_change)),
      cost_per_unit: costBasis != null && costQty > 0 ? costBasis / costQty : null,
      cost_basis: costBasis,
      gain: sumOf(withCost.map((l) => l.gain)),
      lotsWithCost: withCost.length,
    };
  });
}

const positionLabel = (p: Position) => (p.asset_type === 'cash' ? 'Cash' : p.ticker);
const byTicker = (a: Position, b: Position) => positionLabel(a).localeCompare(positionLabel(b));
const byAmount = (f: (p: Position) => number | null) => (a: Position, b: Position) => (f(a) ?? 0) - (f(b) ?? 0) || byTicker(a, b);
const COMPARE: Record<SortKey, (a: Position, b: Position) => number> = {
  ticker: byTicker,
  value: byAmount((p) => p.market_value),
  // Allocation is value over one shared total, so it orders the same as value.
  allocation: byAmount((p) => p.market_value),
  gain: byAmount((p) => p.gain),
  return: byAmount((p) => returnOf(p.gain, p.cost_basis)),
};
// Rows with no figure for the sorted column (no price yet, no cost entered, cash for gain) go last either way.
const SORT_VALUE: Record<SortKey, ((p: Position) => number | null) | null> = {
  ticker: null,
  value: (p) => p.market_value,
  allocation: (p) => p.market_value,
  gain: (p) => p.gain,
  return: (p) => returnOf(p.gain, p.cost_basis),
};

function sortPositions(positions: Position[], { key, dir }: Sort) {
  const value = SORT_VALUE[key];
  const known = value ? positions.filter((p) => value(p) != null) : positions;
  const missing = value ? positions.filter((p) => value(p) == null).sort(byTicker) : [];
  const sorted = [...known].sort(COMPARE[key]);
  return [...(dir === 'asc' ? sorted : sorted.reverse()), ...missing];
}

type Figures = Pick<Holding, 'asset_type' | 'quantity' | 'price' | 'price_date' | 'market_value' | 'day_change' | 'cost_per_unit' | 'cost_basis' | 'gain'>;

/** Quantity through return: shared by single holdings, combined rows, and per-account rows. */
function FigureCells({ f, total, costNote }: { f: Figures; total: number; costNote?: string }) {
  const cash = f.asset_type === 'cash';
  const share = f.market_value != null && total > 0 ? f.market_value / total : null;
  // Combined rows count only the lots with a cost, in both the gain and the cost basis.
  const ret = returnOf(f.gain, f.cost_basis);
  return (
    <>
      <Table.Td ta="right" className="num hide-xs">
        {cash ? '—' : quantity(f.quantity)}
      </Table.Td>
      <Table.Td ta="right" className="num hide-xs">
        {money(f.cost_per_unit)}
        {f.cost_basis != null && costNote && (
          <Text size="xs" c="dimmed">
            {costNote}
          </Text>
        )}
      </Table.Td>
      <Table.Td ta="right" className="num hide-xs">
        {money(f.price)}
        {f.price_date && (
          <Text size="xs" c="dimmed">
            {dateLabel(f.price_date)}
          </Text>
        )}
      </Table.Td>
      <Table.Td ta="right" className="num" fw={500}>
        {money(f.market_value)}
        {/* Phones hide the allocation, gain and return columns; they sit under the value instead. */}
        <Stack gap={0} align="flex-end" className="show-xs">
          {f.gain != null && <Delta value={f.gain} size="xs" suffix={ret != null ? `(${signedPercent(ret)})` : undefined} />}
          {share != null && (
            <Text size="xs" c="dimmed" fw={400}>
              {percent(share)}
            </Text>
          )}
        </Stack>
      </Table.Td>
      <Table.Td ta="right" className="num hide-xs">
        {share == null ? (
          '—'
        ) : (
          <>
            {percent(share)}
            <Progress value={share * 100} size={3} w={56} ml="auto" mt={4} color="var(--trend)" aria-hidden />
          </>
        )}
      </Table.Td>
      <Table.Td ta="right" className="hide-xs">
        <Group justify="flex-end">{cash ? <Text size="sm">—</Text> : <Delta value={f.day_change} />}</Group>
      </Table.Td>
      <Table.Td ta="right" className="hide-xs">
        <Group justify="flex-end">{f.gain == null ? <Text size="sm">—</Text> : <Delta value={f.gain} />}</Group>
      </Table.Td>
      <Table.Td ta="right" className="hide-xs">
        <Group justify="flex-end">{ret == null ? <Text size="sm">—</Text> : <Delta value={ret} format={signedPercent} />}</Group>
      </Table.Td>
    </>
  );
}

function TickerLabel({ ticker, asset_type }: { ticker: string; asset_type: AssetType }) {
  const cash = asset_type === 'cash';
  return (
    <Group gap={6} wrap="nowrap">
      {cash && <IconCash size={16} stroke={1.6} aria-hidden />}
      <Text fw={600} size="sm">
        {cash ? 'Cash' : ticker}
      </Text>
      {!cash && (
        <Badge size="xs" variant="light" color="gray" className="hide-xs">
          {ASSET_LABELS[asset_type]}
        </Badge>
      )}
    </Group>
  );
}

function HoldingsBody({
  holdings,
  sort,
  total,
  onEdit,
  onTrade,
  onDelete,
}: {
  holdings: Holding[];
  sort: Sort;
  total: number;
  onEdit: (h: Holding) => void;
  onTrade: (h: Holding) => void;
  onDelete: (h: Holding) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const actions = (h: Holding) => (
    <Table.Td>
      <RowActions
        label={`Actions for ${h.asset_type === 'cash' ? 'cash' : h.ticker}`}
        actions={[
          {
            label: h.asset_type === 'cash' ? 'Deposit or withdraw' : 'Buy or sell',
            tooltip: h.asset_type === 'cash' ? 'Deposit or withdraw' : 'Buy or sell',
            icon: <IconArrowsExchange size={16} />,
            onClick: () => onTrade(h),
          },
          { label: 'Edit', tooltip: 'Edit (fix the shares or average cost)', icon: <IconPencil size={16} />, onClick: () => onEdit(h) },
          { label: 'Delete', icon: <IconTrash size={16} />, color: 'red', onClick: () => onDelete(h) },
        ]}
      />
    </Table.Td>
  );
  const notes = (h: Holding) =>
    h.notes && (
      <Text size="xs" c="dimmed" lineClamp={1}>
        {h.notes}
      </Text>
    );
  const account = (h: Holding) => (
    <>
      <Text size="sm" c={h.account_name ? undefined : 'dimmed'}>
        {h.account_name ?? 'Unassigned'}
      </Text>
      {h.reinvest_dividends && (
        <Text size="xs" c="dimmed">
          Reinvests dividends
        </Text>
      )}
    </>
  );
  // Phones hide the account and quantity columns; this line under the ticker stands in for them.
  const phoneLine = (text: string) => (
    <Text size="xs" c="dimmed" className="show-xs num">
      {text}
    </Text>
  );
  const holdingLine = (h: Holding) =>
    phoneLine(
      [h.asset_type === 'cash' ? null : `${quantity(h.quantity)} @ ${money(h.price)}`, h.account_name ?? 'Unassigned']
        .filter(Boolean)
        .join(' · '),
    );

  return (
    <Table.Tbody>
      {sortPositions(groupPositions(holdings), sort).flatMap((p) => {
        if (p.lots.length === 1) {
          const h = p.lots[0];
          return [
            <Table.Tr key={p.key}>
              <Table.Td>
                <TickerLabel ticker={h.ticker} asset_type={h.asset_type} />
                {holdingLine(h)}
                {notes(h)}
              </Table.Td>
              <Table.Td className="hide-xs">{account(h)}</Table.Td>
              <FigureCells f={h} total={total} />
              {actions(h)}
            </Table.Tr>,
          ];
        }

        const open = expanded.has(p.key);
        const label = p.asset_type === 'cash' ? 'cash' : p.ticker;
        return [
          <Table.Tr key={p.key} onClick={() => toggle(p.key)} style={{ cursor: 'pointer' }}>
            <Table.Td>
              <Group gap={4} wrap="nowrap">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="sm"
                  aria-expanded={open}
                  aria-label={`${open ? 'Hide' : 'Show'} ${label} by account`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(p.key);
                  }}
                >
                  {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                </ActionIcon>
                <TickerLabel ticker={p.ticker} asset_type={p.asset_type} />
              </Group>
              {phoneLine(`${p.lots.length} accounts`)}
            </Table.Td>
            <Table.Td className="hide-xs">
              <Text size="sm">Multiple</Text>
              <Text size="xs" c="dimmed">
                {p.lots.length} accounts
              </Text>
            </Table.Td>
            <FigureCells
              f={p}
              total={total}
              costNote={p.lotsWithCost < p.lots.length ? `${p.lotsWithCost} of ${p.lots.length} accounts` : undefined}
            />
            <Table.Td />
          </Table.Tr>,
          ...(open
            ? p.lots.map((h) => (
                <Table.Tr key={h.id} className="lot-row">
                  <Table.Td pl={{ base: 'md', xs: 42 }}>
                    {notes(h) || <Text size="xs" c="dimmed">{label === 'cash' ? 'Cash' : h.ticker}</Text>}
                    {holdingLine(h)}
                  </Table.Td>
                  <Table.Td className="hide-xs">{account(h)}</Table.Td>
                  <FigureCells f={h} total={total} />
                  {actions(h)}
                </Table.Tr>
              ))
            : []),
        ];
      })}
    </Table.Tbody>
  );
}

/** Sort choices for phones, where the table's sortable headers aren't shown. */
const PHONE_SORTS = [
  { value: 'ticker-asc', label: 'Ticker A–Z' },
  { value: 'ticker-desc', label: 'Ticker Z–A' },
  { value: 'value-desc', label: 'Largest value' },
  { value: 'value-asc', label: 'Smallest value' },
  { value: 'gain-desc', label: 'Largest gain' },
  { value: 'gain-asc', label: 'Largest loss' },
  { value: 'return-desc', label: 'Best return' },
  { value: 'return-asc', label: 'Worst return' },
];

/** Gain with its return in parentheses, or a dash without a cost. */
const gainDelta = (gain: number | null, cost: number | null, size: 'xs' | 'sm' = 'sm') => {
  const ret = returnOf(gain, cost);
  return gain == null ? '—' : <Delta value={gain} size={size} suffix={ret != null ? `(${signedPercent(ret)})` : undefined} />;
};

/**
 * Phones: holdings as a list, like a brokerage app's. A row shows the ticker and price with today's move;
 * tapping it opens the details (value, shares, cost, today's and total return) and the actions. A ticker
 * held in several accounts lists each account inside, each with its own actions.
 */
function HoldingsList({
  holdings,
  sort,
  total,
  totals,
  onEdit,
  onTrade,
  onDelete,
}: {
  holdings: Holding[];
  sort: Sort;
  total: number;
  totals: { cost: number | null | undefined; value: number | null | undefined; day: number | null | undefined; gain: number | null | undefined };
  onEdit: (h: Holding) => void;
  onTrade: (h: Holding) => void;
  onDelete: (h: Holding) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const tradeLabel = (h: Holding) => (h.asset_type === 'cash' ? 'Deposit or withdraw' : 'Buy or sell');

  return (
    <Stack gap={2}>
      {sortPositions(groupPositions(holdings), sort).map((p) => {
        const cash = p.asset_type === 'cash';
        const isOpen = open.has(p.key);
        const single = p.lots.length === 1 ? p.lots[0] : null;
        const share = p.market_value != null && total > 0 ? p.market_value / total : null;
        const today = dayRate(p.market_value, p.day_change);
        const units = p.asset_type === 'crypto' ? 'Quantity' : 'Shares';
        const subline = cash
          ? single?.account_name ?? (single ? 'Unassigned' : `${p.lots.length} accounts`)
          : `${quantity(p.quantity)} ${p.asset_type === 'crypto' ? 'units' : 'shares'}${single ? '' : ` · ${p.lots.length} accounts`}`;
        const detailsId = `holding-${p.key}`;
        return (
          <div key={p.key} className="expand-row" data-open={isOpen || undefined}>
            <UnstyledButton
              className="expand-row-head"
              onClick={() => toggle(p.key)}
              aria-expanded={isOpen}
              aria-controls={detailsId}
            >
              <Group justify="space-between" wrap="nowrap" gap="sm">
                <div style={{ minWidth: 0 }}>
                  <TickerLabel ticker={p.ticker} asset_type={p.asset_type} />
                  <Text size="xs" c="dimmed" className="num" truncate>
                    {subline}
                  </Text>
                </div>
                <Group gap={6} wrap="nowrap">
                  <Stack gap={0} align="flex-end">
                    {/* Cash has no price; its amount is the figure that matters. */}
                    <Text size="sm" fw={600} className="num">
                      {money(cash ? p.market_value : p.price)}
                    </Text>
                    {/* Delta's text takes its parent's size, so the wrapper sets it. */}
                    {!cash && today != null && (
                      <Text component="div" size="xs">
                        <Delta value={today} size="xs" format={signedPercent} />
                      </Text>
                    )}
                  </Stack>
                  <IconChevronDown size={16} className="expand-chevron" aria-hidden />
                </Group>
              </Group>
            </UnstyledButton>
            <Collapse in={isOpen}>
              <div className="expand-details" id={detailsId}>
                <SimpleGrid cols={2} spacing="sm" verticalSpacing="sm">
                  <Figure label="Market value">{money(p.market_value)}</Figure>
                  <Figure label="Allocation">{share == null ? '—' : percent(share)}</Figure>
                  {!cash && (
                    <>
                      <Figure label={units}>{quantity(p.quantity)}</Figure>
                      <Figure label="Avg cost">
                        {money(p.cost_per_unit)}
                        {p.cost_basis != null && p.lotsWithCost < p.lots.length && (
                          <Text size="xs" c="dimmed" fw={400}>
                            {p.lotsWithCost} of {p.lots.length} accounts
                          </Text>
                        )}
                      </Figure>
                      <Figure label="Today">{p.day_change == null ? '—' : <Delta value={p.day_change} suffix={today != null ? `(${signedPercent(today)})` : undefined} />}</Figure>
                      <Figure label="Total return">{gainDelta(p.gain, p.cost_basis)}</Figure>
                      <Figure label="Cost basis">{money(p.cost_basis)}</Figure>
                      <Figure label="Price as of">{p.price_date ? dateLabel(p.price_date) : '—'}</Figure>
                    </>
                  )}
                </SimpleGrid>

                {single ? (
                  <>
                    <Text size="sm" mt="sm">
                      <Text span c="dimmed" size="sm">
                        Account:{' '}
                      </Text>
                      {single.account_name ?? 'Unassigned'}
                    </Text>
                    {single.reinvest_dividends && (
                      <Text size="xs" c="dimmed" mt={2}>
                        Reinvests dividends
                      </Text>
                    )}
                    {single.notes && (
                      <Text size="xs" c="dimmed" mt={2}>
                        {single.notes}
                      </Text>
                    )}
                    {/* The trade is the common action, so it gets the wide button; edit and delete are icons. */}
                    <Editable>
                      <Group gap="xs" mt="sm" wrap="nowrap">
                        <Button
                          variant="default"
                          leftSection={<IconArrowsExchange size={16} />}
                          onClick={() => onTrade(single)}
                          style={{ flex: 1 }}
                        >
                          {tradeLabel(single)}
                        </Button>
                        <Tooltip label="Edit (fix the shares or average cost)">
                          <ActionIcon variant="default" aria-label="Edit" onClick={() => onEdit(single)}>
                            <IconPencil size={16} />
                          </ActionIcon>
                        </Tooltip>
                        <ActionIcon variant="default" aria-label="Delete" onClick={() => onDelete(single)}>
                          <IconTrash size={16} color="var(--delta-down)" />
                        </ActionIcon>
                      </Group>
                    </Editable>
                  </>
                ) : (
                  <>
                    <Text className="label-sm" mt="md" mb={4}>
                      By account
                    </Text>
                    <Stack gap={4}>
                      {p.lots.map((h) => (
                        // Name, shares and gain stack on the left so each gets a full line; the value and
                        // the actions menu stay on the right.
                        <Group key={h.id} className="holding-lot" justify="space-between" wrap="nowrap" gap="xs" align="flex-start">
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <Text size="sm" fw={500}>
                              {h.account_name ?? 'Unassigned'}
                            </Text>
                            <Text size="xs" c="dimmed" className="num">
                              {cash
                                ? h.notes ?? 'Cash'
                                : `${quantity(h.quantity)} ${units.toLowerCase()} @ ${money(h.cost_per_unit)} avg`}
                            </Text>
                            {!cash && h.gain != null && (
                              <Text component="div" size="xs">
                                {gainDelta(h.gain, h.cost_basis, 'xs')}
                              </Text>
                            )}
                          </div>
                          <Group gap={0} wrap="nowrap">
                            <Text size="sm" fw={500} className="num">
                              {money(h.market_value)}
                            </Text>
                            <RowActions
                              label={`Actions for ${cash ? 'cash' : h.ticker} in ${h.account_name ?? 'Unassigned'}`}
                              actions={[
                                { label: tradeLabel(h), icon: <IconArrowsExchange size={16} />, onClick: () => onTrade(h) },
                                { label: 'Edit', icon: <IconPencil size={16} />, onClick: () => onEdit(h) },
                                { label: 'Delete', icon: <IconTrash size={16} />, color: 'red', onClick: () => onDelete(h) },
                              ]}
                            />
                          </Group>
                        </Group>
                      ))}
                    </Stack>
                  </>
                )}
              </div>
            </Collapse>
          </div>
        );
      })}

      {/* One line per figure, label left and amount right, so the long amounts never wrap. */}
      <Stack gap={6} className="list-total" mt="xs">
        <Group justify="space-between" wrap="nowrap">
          <Text fw={700}>Total</Text>
          <Text fw={700} className="num">
            {money(totals.value)}
          </Text>
        </Group>
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm" c="dimmed">
            Today
          </Text>
          <Text component="div" size="sm">
            {totals.day == null ? '—' : <Delta value={totals.day} suffix={dayPercent(totals.value, totals.day)?.replace(' today', '')} />}
          </Text>
        </Group>
        <Group justify="space-between" wrap="nowrap">
          <Text size="sm" c="dimmed">
            Total return
          </Text>
          <Text component="div" size="sm">
            {gainDelta(totals.gain ?? null, totals.cost ?? null)}
          </Text>
        </Group>
      </Stack>
    </Stack>
  );
}

/**
 * Dot color per ledger entry type. Buy and sell match the paired --series-1/--series-2; the dot always
 * sits beside the type's name, so color never carries it alone.
 */
const LEDGER_KINDS: Record<InvestmentTxnKind, { label: string; color: string }> = {
  buy: { label: 'Buy', color: 'var(--series-1)' },
  sell: { label: 'Sell', color: 'var(--series-2)' },
  deposit: { label: 'Deposit', color: 'var(--cat-green)' },
  withdraw: { label: 'Withdraw', color: 'var(--cat-pink)' },
  add: { label: 'Added', color: 'var(--cat-gray)' },
  dividend: { label: 'Dividend', color: 'var(--cat-teal)' },
};
const LEDGER_PAGE_SIZE = 15;

function LedgerKindBadge({ kind }: { kind: InvestmentTxnKind }) {
  return (
    <Badge
      size="sm"
      variant="light"
      color="gray"
      leftSection={<Box w={7} h={7} style={{ borderRadius: '50%', background: LEDGER_KINDS[kind].color }} aria-hidden />}
    >
      {LEDGER_KINDS[kind].label}
    </Badge>
  );
}

/** "+$520.00 to cash" / "−$750.30 from cash" */
const cashLabel = (change: number) => `${signedMoney(change)} ${change < 0 ? 'from' : 'to'} cash`;

const ledgerPrice = (t: InvestmentTransaction) => (t.kind === 'dividend' ? perShare(t.price ?? 0) : money(t.price));

/** How a ledger entry's holding reads in the search: its ticker, or "Cash". */
const ledgerTicker = (t: InvestmentTransaction) => (t.asset_type === 'cash' ? 'Cash' : t.ticker);

/**
 * Entries whose holding matches the search. A picked suggestion (an exact ticker) matches only that
 * holding, so choosing "BTC-USD" doesn't also show "BTC-EUR"; anything else matches any part of a ticker.
 */
function filterLedger(entries: InvestmentTransaction[], search: string) {
  const q = search.trim().toLowerCase();
  if (!q) return entries;
  const exact = entries.filter((t) => ledgerTicker(t).toLowerCase() === q);
  return exact.length > 0 ? exact : entries.filter((t) => ledgerTicker(t).toLowerCase().includes(q));
}

/** The chosen year's buys, sells, deposits, withdrawals and dividends, newest first. Deleting an entry only removes the record. */
function Ledger({
  entries,
  filtered,
  search,
  year,
  otherYears,
}: {
  entries: InvestmentTransaction[];
  filtered: boolean;
  search: string;
  year: YearFilter;
  /** Whether the ledger has entries outside the chosen year. */
  otherYears: boolean;
}) {
  const [page, setPage] = useState(1);
  const remove = useAppMutation((id: number) => api.deleteInvestmentTransaction(id), 'Ledger entry deleted');
  const pages = Math.max(1, Math.ceil(entries.length / LEDGER_PAGE_SIZE));
  const current = Math.min(page, pages);
  const first = (current - 1) * LEDGER_PAGE_SIZE;
  const shown = entries.slice(first, first + LEDGER_PAGE_SIZE);
  const sales = entries.filter((t) => t.realized_gain != null);
  const realized = sales.reduce((s, t) => s + (t.realized_gain ?? 0), 0);
  const phone = useMediaQuery('(max-width: 36em)') ?? false;
  const [open, setOpen] = useState<Set<number>>(new Set());
  const toggle = (id: number) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const confirmRemove = (t: InvestmentTransaction) =>
    confirmDelete(
      'this ledger entry',
      () => remove.mutate(t.id),
      `This removes the record only. Your holdings and cash stay as they are.${
        t.kind === 'dividend' ? ' To take the dividend back out, remove it in the Dividends card.' : ''
      }`,
    );

  if (entries.length === 0) {
    return (
      <EmptyState
        message={
          search
            ? `No entries${year === 'all' ? '' : ` in ${year}`} for a holding matching “${search}”${filtered ? ' in this account' : ''}.${
                otherYears ? ' Other years are in the year menu.' : ''
              }`
            : otherYears
            ? `Nothing recorded in ${year}${filtered ? ' for this account' : ''}. Other years are in the year menu.`
            : filtered
            ? 'Nothing recorded for this account yet.'
            : 'Buys, sells, deposits, withdrawals and dividends show up here as you record them (use Buy or sell on a holding).'
        }
      />
    );
  }
  const describe = (t: InvestmentTransaction) =>
    t.asset_type === 'cash' ? null : `${quantity(t.quantity)}${t.price != null ? ` @ ${ledgerPrice(t)}` : ''}`;

  return (
    <>
      {phone ? (
        // Phones: what and how much on the row (holding, action, amount, date); tap for the rest.
        <Stack gap={2}>
          {shown.map((t) => {
            const isOpen = open.has(t.id);
            return (
              <div key={t.id} className="expand-row" data-open={isOpen || undefined}>
                <UnstyledButton
                  className="expand-row-head"
                  onClick={() => toggle(t.id)}
                  aria-expanded={isOpen}
                  aria-controls={`ledger-${t.id}`}
                >
                  <Group justify="space-between" wrap="nowrap" gap="sm">
                    <div style={{ minWidth: 0 }}>
                      <Group gap={8} wrap="nowrap">
                        <TickerLabel ticker={t.ticker} asset_type={t.asset_type} />
                        <LedgerKindBadge kind={t.kind} />
                      </Group>
                      <Text size="xs" c="dimmed" className="num" mt={2}>
                        {dateLabel(t.date)}
                      </Text>
                    </div>
                    <Group gap={6} wrap="nowrap">
                      <Text size="sm" fw={600} className="num">
                        {t.amount != null ? money(t.amount) : '—'}
                      </Text>
                      <IconChevronDown size={16} className="expand-chevron" aria-hidden />
                    </Group>
                  </Group>
                </UnstyledButton>
                <Collapse in={isOpen}>
                  <div className="expand-details" id={`ledger-${t.id}`}>
                    <SimpleGrid cols={2} spacing="sm" verticalSpacing="sm">
                      <Figure label="Account">{t.account_name ?? 'No account'}</Figure>
                      {t.asset_type !== 'cash' && (
                        <>
                          <Figure label={t.asset_type === 'crypto' ? 'Quantity' : 'Shares'}>{quantity(t.quantity)}</Figure>
                          <Figure label="Price">{t.price != null ? ledgerPrice(t) : '—'}</Figure>
                        </>
                      )}
                      <Figure label="Cash">{t.cash_change != null ? cashLabel(t.cash_change) : '—'}</Figure>
                      {t.realized_gain != null && (
                        <Figure label="Realized gain">
                          <Delta value={t.realized_gain} />
                        </Figure>
                      )}
                    </SimpleGrid>
                    <Editable>
                      <Button
                        variant="default"
                        fullWidth
                        mt="sm"
                        leftSection={<IconTrash size={16} color="var(--delta-down)" />}
                        onClick={() => confirmRemove(t)}
                      >
                        Delete entry
                      </Button>
                    </Editable>
                  </div>
                </Collapse>
              </div>
            );
          })}
        </Stack>
      ) : (
      <Table.ScrollContainer minWidth={900} className="phone-fit">
        <Table highlightOnHover verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th className="hide-xs">Date</Table.Th>
              <Table.Th className="hide-xs">Type</Table.Th>
              <Table.Th>Holding</Table.Th>
              <Table.Th className="hide-xs">Account</Table.Th>
              <Table.Th ta="right" className="hide-xs">
                Quantity
              </Table.Th>
              <Table.Th ta="right" className="hide-xs">
                Price
              </Table.Th>
              <Table.Th ta="right">Amount</Table.Th>
              <Table.Th ta="right" className="hide-xs">
                Cash
              </Table.Th>
              <Table.Th ta="right" className="hide-xs">
                Realized gain
              </Table.Th>
              <Table.Th w={60} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {shown.map((t) => (
              <Table.Tr key={t.id}>
                <Table.Td className="hide-xs num" style={{ whiteSpace: 'nowrap' }}>
                  {dateLabel(t.date)}
                </Table.Td>
                <Table.Td className="hide-xs">
                  <LedgerKindBadge kind={t.kind} />
                </Table.Td>
                <Table.Td>
                  <TickerLabel ticker={t.ticker} asset_type={t.asset_type} />
                  {/* Phones hide the other columns; these lines stand in for them. */}
                  <Group gap={6} mt={2} className="show-xs" wrap="nowrap">
                    <LedgerKindBadge kind={t.kind} />
                    <Text size="xs" c="dimmed" className="num">
                      {dayjs(t.date).format('MMM D')}
                    </Text>
                  </Group>
                  <Text size="xs" c="dimmed" className="show-xs num">
                    {[describe(t), t.account_name ?? 'No account', t.cash_change != null ? cashLabel(t.cash_change) : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </Table.Td>
                <Table.Td className="hide-xs">
                  <Text size="sm" c={t.account_name ? undefined : 'dimmed'}>
                    {t.account_name ?? 'No account'}
                  </Text>
                </Table.Td>
                <Table.Td ta="right" className="num hide-xs">
                  {t.asset_type === 'cash' ? '—' : quantity(t.quantity)}
                </Table.Td>
                <Table.Td ta="right" className="num hide-xs">
                  {t.price != null ? ledgerPrice(t) : '—'}
                </Table.Td>
                <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                  {t.amount != null ? money(t.amount) : '—'}
                </Table.Td>
                <Table.Td ta="right" className="num hide-xs" style={{ whiteSpace: 'nowrap' }}>
                  {t.cash_change != null ? (
                    cashLabel(t.cash_change)
                  ) : (
                    <Text span size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right" className="hide-xs">
                  {t.realized_gain != null ? (
                    <Group justify="flex-end">
                      <Delta value={t.realized_gain} />
                    </Group>
                  ) : (
                    <Text span size="sm" c="dimmed">
                      —
                    </Text>
                  )}
                </Table.Td>
                <Table.Td>
                  <RowActions
                    label={`Actions for this ${LEDGER_KINDS[t.kind].label.toLowerCase()}`}
                    actions={[
                      {
                        label: 'Delete',
                        icon: <IconTrash size={16} />,
                        color: 'red',
                        onClick: () => confirmRemove(t),
                      },
                    ]}
                  />
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      )}
      <Group justify="space-between" mt="xs" gap="xs">
        {sales.length > 0 ? (
          <Group gap={6}>
            <Text size="sm" c="dimmed">
              Realized gain{year === 'all' ? '' : ` in ${year}`}
              {search ? ` on ${search.toUpperCase()}` : ''}
              {filtered ? ' in this account' : ''}:
            </Text>
            <Delta value={realized} />
            <Text size="sm" c="dimmed">
              from {sales.length} {sales.length === 1 ? 'sale' : 'sales'}
            </Text>
          </Group>
        ) : (
          <span />
        )}
        {pages > 1 && (
          <Group gap="xs" wrap="nowrap">
            <Text size="xs" c="dimmed" className="num">
              {first + 1}–{first + shown.length} of {entries.length}
            </Text>
            {/* Phones: just the arrows, so the control stays on one row. */}
            {phone ? (
              <Pagination.Root size="sm" total={pages} value={current} onChange={setPage}>
                <Group gap="xs" wrap="nowrap">
                  <Pagination.Previous aria-label="Previous page" />
                  <Pagination.Next aria-label="Next page" />
                </Group>
              </Pagination.Root>
            ) : (
              <Pagination size="sm" total={pages} value={current} onChange={setPage} />
            )}
          </Group>
        )}
      </Group>
    </>
  );
}

/** The account's cash holding, if it has one. */
const cashIn = (holdings: Holding[], accountId: number | null) =>
  accountId == null ? undefined : holdings.find((h) => h.asset_type === 'cash' && h.account_id === accountId);

/** Same rule as the server's normalize_ticker: uppercase, and BTC means BTC-USD. */
const normalizeTicker = (ticker: string, type: AssetType) => {
  const t = ticker.trim().toUpperCase();
  return type === 'crypto' && t && !t.includes('-') ? `${t}-USD` : t;
};

/** Where buying more leaves a holding: shares add up, the cost per share becomes the share-weighted average. */
function afterBuy(h: Holding, qty: number, price: number | null) {
  const total = h.quantity + qty;
  const cost =
    h.asset_type === 'cash' || h.cost_per_unit == null || price == null
      ? null
      : (h.quantity * h.cost_per_unit + qty * price) / total;
  return { quantity: total, cost_per_unit: cost };
}

const unitsOf = (h: Pick<Holding, 'asset_type'>, n: number) =>
  h.asset_type === 'cash'
    ? money(n)
    : `${quantity(n)} ${h.asset_type === 'crypto' ? (n === 1 ? 'coin' : 'coins') : n === 1 ? 'share' : 'shares'}`;

/** "200 shares at $15.30 average" */
const holdingSummary = (h: Holding) =>
  `${unitsOf(h, h.quantity)}${h.cost_per_unit != null ? ` at ${money(h.cost_per_unit)} average` : ''}`;

function HoldingForm({ holding, onDone }: { holding: Holding | null; onDone: () => void }) {
  const { data: accounts = [] } = useQuery({ queryKey: ['accounts'], queryFn: () => api.accounts() });
  const { data: holdings = [] } = useQuery({ queryKey: ['holdings'], queryFn: api.holdings });
  const form = useForm({
    initialValues: {
      ticker: holding?.ticker ?? '',
      asset_type: holding?.asset_type ?? ('stock' as AssetType),
      quantity: holding?.quantity ?? ('' as number | ''),
      cost_per_unit: holding?.cost_per_unit ?? ('' as number | ''),
      account_id: holding?.account_id == null ? null : String(holding.account_id),
      notes: holding?.notes ?? '',
      reinvest_dividends: holding?.reinvest_dividends ?? false,
      pay_from_cash: false,
    },
    validate: {
      ticker: (v, values) => (values.asset_type === 'cash' || v.trim() ? null : 'Required'),
      quantity: (v, values) =>
        typeof v === 'number' && v > 0 ? null : values.asset_type === 'cash' ? 'Enter an amount' : 'Enter a quantity greater than 0',
    },
  });
  const assetAccounts = accounts.filter((a) => a.kind === 'asset');
  const selected = assetAccounts.find((a) => String(a.id) === form.values.account_id);
  const isCrypto = form.values.asset_type === 'crypto';
  const isCash = form.values.asset_type === 'cash';
  // Adding a ticker already held in that account buys more of it (the server merges them); say so up front.
  const accountId = form.values.account_id == null ? null : Number(form.values.account_id);
  const ticker = normalizeTicker(form.values.ticker, form.values.asset_type);
  const existing = holding
    ? undefined
    : holdings.find(
        (h) =>
          h.asset_type === form.values.asset_type && h.account_id === accountId && (isCash || (ticker !== '' && h.ticker === ticker)),
      );
  const needsPrice = existing != null && !isCash && existing.cost_per_unit != null;
  const qty = typeof form.values.quantity === 'number' ? form.values.quantity : null;
  const price = typeof form.values.cost_per_unit === 'number' ? form.values.cost_per_unit : null;
  const merged = existing && qty ? afterBuy(existing, qty, price) : null;
  const where = existing?.account_name ?? 'Unassigned';
  // A new holding can be paid for from the account's cash (then it's a buy in the ledger).
  const canPayFromCash = !holding && !isCash && selected != null;
  const payFromCash = canPayFromCash && form.values.pay_from_cash;
  const cashHeld = cashIn(holdings, accountId)?.quantity ?? 0;
  const cost = qty != null && price != null ? Math.round(qty * price * 100) / 100 : null;
  const shortOfCash = payFromCash && cost != null && cost > cashHeld;

  const save = useAppMutation(
    (body: HoldingInput) => (holding ? api.updateHolding(holding.id, body) : api.createHolding(body)),
    holding ? 'Holding updated' : existing ? `Added to your ${isCash ? 'cash' : existing.ticker} in ${where}` : 'Holding added',
  );

  return (
    <form
      onSubmit={form.onSubmit((v) => {
        if (needsPrice && price == null) {
          form.setFieldError('cost_per_unit', 'Enter the price paid, so the average cost stays accurate');
          return;
        }
        if (payFromCash && price == null) {
          form.setFieldError('cost_per_unit', "Enter the price paid, so it can come out of the account's cash");
          return;
        }
        save.mutate(
          {
            ticker: isCash ? '' : v.ticker.trim().toUpperCase(),
            asset_type: v.asset_type,
            quantity: v.quantity as number,
            cost_per_unit: isCash || v.cost_per_unit === '' ? null : v.cost_per_unit,
            account_id: v.account_id == null ? null : Number(v.account_id),
            notes: v.notes.trim() || null,
            reinvest_dividends: paysDividends(v.asset_type) && v.reinvest_dividends,
            ...(holding ? {} : { pay_from_cash: payFromCash }),
          },
          { onSuccess: onDone },
        );
      })}
    >
      <Stack>
        <SegmentedControl
          data={Object.entries(ASSET_LABELS).map(([value, label]) => ({ value, label }))}
          {...form.getInputProps('asset_type')}
        />
        {isCash ? (
          <NumberInput
            label={existing ? 'Amount to add' : 'Cash balance'}
            description="Uninvested cash sitting in the account, including a money market sweep"
            prefix="$"
            decimalScale={2}
            thousandSeparator=","
            min={0}
            data-autofocus
            {...form.getInputProps('quantity')}
          />
        ) : (
          <>
            <TextInput
              label="Ticker"
              placeholder={isCrypto ? 'BTC or ETH' : 'e.g. AAPL or VOO'}
              description={isCrypto ? 'Saved as BTC-USD / ETH-USD for pricing' : undefined}
              data-autofocus
              styles={{ input: { textTransform: 'uppercase' } }}
              {...form.getInputProps('ticker')}
            />
            <Group grow align="flex-start">
              <NumberInput
                label={(isCrypto ? 'Coins' : 'Shares') + (existing ? ' bought' : '')}
                decimalScale={8}
                thousandSeparator=","
                min={0}
                {...form.getInputProps('quantity')}
              />
              <NumberInput
                label={existing ? (isCrypto ? 'Price per coin' : 'Price per share') : isCrypto ? 'Cost per coin' : 'Cost per share'}
                description={
                  existing
                    ? needsPrice
                      ? 'What you paid for these'
                      : 'Optional: your existing shares have no cost entered'
                    : 'Optional: your average price paid'
                }
                // Hint under the box, so it lines up with Shares beside it.
                inputWrapperOrder={['label', 'input', 'description', 'error']}
                prefix="$"
                decimalScale={6}
                thousandSeparator=","
                min={0}
                {...form.getInputProps('cost_per_unit')}
              />
            </Group>
            {!existing && qty != null && price != null && (
              <Text size="sm" c="dimmed" mt={-8}>
                Total cost basis: {money(qty * price)}
              </Text>
            )}
          </>
        )}
        <Select
          label="Account"
          placeholder="Unassigned"
          clearable
          data={assetAccounts.map((a) => ({ value: String(a.id), label: a.name }))}
          description={
            selected
              ? selected.sync_from_holdings
                ? 'This holding will count toward that account on the Balance Sheet.'
                : 'Tip: turn on "Get balance from Investments tab" for this account to sync its value.'
              : isCash
                ? 'The account holding this cash (e.g. your brokerage or IRA).'
                : 'Link to a Balance Sheet account (e.g. your brokerage or 401k).'
          }
          {...form.getInputProps('account_id')}
        />
        {canPayFromCash && (
          <Switch
            label={`Paid from cash in ${selected.name}`}
            description={
              payFromCash
                ? `${money(cashHeld)} available${cost != null ? `; takes ${money(cost)}` : ''}`
                : 'Leave off for something you already own'
            }
            error={shortOfCash ? `Only ${money(cashHeld)} in cash there` : undefined}
            {...form.getInputProps('pay_from_cash', { type: 'checkbox' })}
          />
        )}
        {/* Buying more of a holding keeps its setting, so it isn't asked again. */}
        {paysDividends(form.values.asset_type) && !existing && (
          <Switch
            label="Reinvest dividends (DRIP)"
            description={
              form.values.reinvest_dividends
                ? 'Dividends buy more shares, at the closing price on the pay date'
                : selected
                  ? `Dividends are added to the cash in ${selected.name}`
                  : 'Turn on if your broker uses this holding’s dividends to buy more shares'
            }
            {...form.getInputProps('reinvest_dividends', { type: 'checkbox' })}
          />
        )}
        <Textarea label="Notes" autosize minRows={1} {...form.getInputProps('notes')} />
        {existing && (
          <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />} p="sm">
            <Text size="sm">
              You already hold {isCash ? `${money(existing.quantity)} in cash` : holdingSummary(existing)} in {where}. Saving
              adds to it{merged ? ':' : '.'}
            </Text>
            {merged && (
              <Text size="sm" fw={600} mt={4} className="num">
                {unitsOf(existing, merged.quantity)}
                {merged.cost_per_unit != null &&
                  ` at ${money(merged.cost_per_unit)} average (${money(merged.quantity * merged.cost_per_unit)} cost basis)`}
              </Text>
            )}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending}>
            {save.isPending && !isCash ? 'Checking ticker…' : existing ? 'Add to holding' : 'Save'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

/**
 * Buy more of a holding or sell some (cash: deposit or withdraw), on a date. Sales keep the average cost
 * per share. In an account, a buy can be paid from its cash and a sale's proceeds go into it.
 */
function TradeForm({ holding, onDone }: { holding: Holding; onDone: () => void }) {
  const { data: holdings = [] } = useQuery({ queryKey: ['holdings'], queryFn: api.holdings });
  const cash = holding.asset_type === 'cash';
  const [side, setSide] = useState<TradeInput['side']>('buy');
  // NumberInput reports a string while a number is half typed, so keep both.
  const [qtyInput, setQtyInput] = useState<number | string>('');
  const [priceInput, setPriceInput] = useState<number | string>('');
  const [date, setDate] = useState<string | null>(dayjs().format('YYYY-MM-DD'));
  // null until the switch is touched: then the default for the side applies.
  const [useCashChoice, setUseCashChoice] = useState<boolean | null>(null);
  const [errors, setErrors] = useState<{ quantity?: string; price?: string; date?: string }>({});
  const qty = qtyInput === '' ? null : Number(qtyInput);
  const price = priceInput === '' ? null : Number(priceInput);
  const buying = side === 'buy';
  const valid = qty != null && qty > 0;
  const tooMany = !buying && valid && qty > holding.quantity;
  const sellsAll = !buying && qty === holding.quantity;
  const label = cash ? 'cash' : holding.ticker;

  const cashHolding = cashIn(holdings, holding.account_id);
  const cashHeld = cashHolding?.quantity ?? 0;
  const canUseCash = !cash && holding.account_id != null;
  // Sales go to cash by default; buys come out of it when the account has some.
  const useCash = canUseCash && (useCashChoice ?? (!buying || cashHolding != null));
  const total = valid && price != null ? Math.round(qty * price * 100) / 100 : null;
  const shortOfCash = useCash && buying && total != null && total > cashHeld;
  const gain = !buying && !cash && valid && price != null && holding.cost_per_unit != null ? (price - holding.cost_per_unit) * qty : null;

  const trade = useAppMutation(
    (body: TradeInput) => api.tradeHolding(holding.id, body),
    cash
      ? `${buying ? 'Deposited' : 'Withdrew'} ${money(qty ?? 0)}`
      : `${buying ? 'Bought' : 'Sold'} ${unitsOf(holding, qty ?? 0)} of ${label}${
          useCash && total != null ? ` (${money(total)} ${buying ? 'from' : 'to'} cash)` : ''
        }${sellsAll ? '; the holding was removed' : ''}`,
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: { quantity?: string; price?: string; date?: string } = {};
    if (!valid) found.quantity = cash ? 'Enter an amount' : 'Enter a quantity greater than 0';
    else if (tooMany) found.quantity = `You hold ${unitsOf(holding, holding.quantity)}`;
    if (!cash && price == null) found.price = buying ? 'Enter the price you paid' : 'Enter the price you sold at';
    if (!date) found.date = 'Required';
    setErrors(found);
    if (Object.keys(found).length || qty == null || shortOfCash) return;
    trade.mutate({ side, quantity: qty, price: cash ? null : price, date, use_cash: useCash }, { onSuccess: onDone });
  };

  let preview: string | null = null;
  if (valid && !tooMany) {
    if (buying) {
      // Buys show no "after" line (the user found it clutter); a deposit still shows the new balance.
      if (cash) preview = `New balance: ${money(holding.quantity + qty)}`;
    } else if (sellsAll) {
      preview = cash ? 'Withdraws all of it; the cash holding is removed.' : `Sells your whole position; the ${label} holding is removed.`;
    } else {
      preview = `After: ${unitsOf(holding, holding.quantity - qty)}${
        cash || holding.cost_per_unit == null ? '' : ` (average cost stays ${money(holding.cost_per_unit)})`
      }`;
    }
  }

  return (
    <form onSubmit={submit}>
      <Stack>
        <Text size="sm" c="dimmed">
          {holding.account_name ?? 'Unassigned'}: you hold {holdingSummary(holding)}.
        </Text>
        <SegmentedControl
          value={side}
          onChange={(v) => {
            setSide(v as TradeInput['side']);
            setUseCashChoice(null);
            setErrors({});
          }}
          data={[
            { value: 'buy', label: cash ? 'Deposit' : 'Buy' },
            { value: 'sell', label: cash ? 'Withdraw' : 'Sell' },
          ]}
        />
        <Group grow align="flex-start">
          <NumberInput
            label={cash ? 'Amount' : holding.asset_type === 'crypto' ? 'Coins' : 'Shares'}
            prefix={cash ? '$' : undefined}
            decimalScale={cash ? 2 : 8}
            thousandSeparator=","
            min={0}
            data-autofocus
            value={qtyInput}
            onChange={setQtyInput}
            error={errors.quantity}
            inputWrapperOrder={['label', 'input', 'description', 'error']}
            description={
              !buying && (
                <Anchor component="button" type="button" size="xs" className="hit-44" onClick={() => setQtyInput(holding.quantity)}>
                  {cash ? 'Withdraw all' : 'Sell all'}
                </Anchor>
              )
            }
          />
          {!cash && (
            <NumberInput
              label={holding.asset_type === 'crypto' ? 'Price per coin' : 'Price per share'}
              description={total != null ? `Total ${money(total)}` : buying ? 'What you paid' : 'What you sold at'}
              inputWrapperOrder={['label', 'input', 'description', 'error']}
              placeholder={holding.price != null ? money(holding.price) : undefined}
              prefix="$"
              decimalScale={6}
              thousandSeparator=","
              min={0}
              value={priceInput}
              onChange={setPriceInput}
              error={errors.price}
            />
          )}
        </Group>
        <DateInput
          label="Date"
          valueFormat="MMM D, YYYY"
          maxDate={dayjs().format('YYYY-MM-DD')}
          value={date}
          onChange={setDate}
          error={errors.date}
        />
        {canUseCash && (
          <Switch
            label={buying ? `Pay from cash in ${holding.account_name}` : `Add proceeds to cash in ${holding.account_name}`}
            description={`${money(cashHeld)} in cash there${
              useCash && total != null && !shortOfCash ? `; ${money(buying ? cashHeld - total : cashHeld + total)} after` : ''
            }`}
            error={shortOfCash ? 'Not enough cash: deposit some first, or turn this off' : undefined}
            checked={useCash}
            onChange={(e) => setUseCashChoice(e.currentTarget.checked)}
          />
        )}
        {(preview || gain != null) && (
          <Stack gap={4}>
            {preview && (
              <Text size="sm" className="num">
                {preview}
              </Text>
            )}
            {gain != null && (
              <Group gap={6}>
                <Text size="sm">Gain on this sale:</Text>
                <Delta value={Math.round(gain * 100) / 100} />
              </Group>
            )}
          </Stack>
        )}
        <Group justify="flex-end">
          <Button type="submit" loading={trade.isPending} disabled={shortOfCash}>
            {cash ? (buying ? 'Deposit' : 'Withdraw') : buying ? 'Buy' : 'Sell'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
