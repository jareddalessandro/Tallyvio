import { BarChart } from '@mantine/charts';
import {
  ActionIcon,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Grid,
  Group,
  Modal,
  NumberInput,
  Pagination,
  Paper,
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
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
  IconAlertTriangle,
  IconFileInvoice,
  IconFileUpload,
  IconInfoCircle,
  IconPencil,
  IconPlus,
  IconSearch,
  IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { CategoryBadge, CategoryDot } from '../components/CategoryColor';
import { api } from '../api';
import CategorySelect from '../components/CategorySelect';
import StatementImportModal from '../components/StatementImport';
import {
  confirmDelete,
  Delta,
  Editable,
  EmptyState,
  Figure,
  MonthSwitcher,
  PageHeader,
  RowActions,
  SectionCard,
  SortableTh,
  StatCard,
  useAppMutation,
  useCanEdit,
  YearSelect,
  type SortDir,
} from '../components/common';
import { money, monthLabel, moneyCompact, SERIES_ORDER, signedMoney, thisMonth, thisYear, yearOf } from '../format';
import type {
  CategoryKind,
  IncomeStatement,
  StatementCategory,
  StatementImport,
  TotalsFrom,
  Transaction,
  TransactionInput,
} from '../types';

type Filter = 'all' | 'income' | 'expense';
type Editing = { txn: Transaction | null; unexpected?: boolean; kind?: CategoryKind } | null;

type TxnSortKey = 'date' | 'category' | 'amount';
type TxnSort = { key: TxnSortKey; dir: SortDir };
const TXN_SORT_KEY = 'tallyvio.transactions-sort';
const DEFAULT_TXN_SORT: TxnSort = { key: 'date', dir: 'desc' };

function loadTxnSort(): TxnSort {
  try {
    const saved = JSON.parse(localStorage.getItem(TXN_SORT_KEY) ?? 'null');
    if (['date', 'category', 'amount'].includes(saved?.key) && ['asc', 'desc'].includes(saved?.dir)) return saved;
  } catch {
    /* ignore */
  }
  return DEFAULT_TXN_SORT;
}

function saveTxnSort(sort: TxnSort) {
  try {
    localStorage.setItem(TXN_SORT_KEY, JSON.stringify(sort));
  } catch {
    /* ignore */
  }
}

/** Ties keep the API's order (newest first), since the sort is stable. Amount compares size, ignoring
    whether it's income or an expense, so the biggest items surface either way. */
function sortTransactions(rows: Transaction[], { key, dir }: TxnSort): Transaction[] {
  const sign = dir === 'asc' ? 1 : -1;
  const compare: Record<TxnSortKey, (a: Transaction, b: Transaction) => number> = {
    date: (a, b) => a.date.localeCompare(b.date) || a.id - b.id,
    category: (a, b) => a.category.name.localeCompare(b.category.name),
    amount: (a, b) => a.amount - b.amount,
  };
  return [...rows].sort((a, b) => sign * compare[key](a, b));
}

/** The Unexpected items card's order: newest entry first (by id, since the card shows no dates) or by amount. */
type UnexpectedSort = 'newest' | 'largest' | 'smallest';
const UNEXPECTED_SORT_KEY = 'tallyvio.unexpected-sort';

function loadUnexpectedSort(): UnexpectedSort {
  try {
    const saved = localStorage.getItem(UNEXPECTED_SORT_KEY);
    if (saved === 'newest' || saved === 'largest' || saved === 'smallest') return saved;
  } catch {
    /* ignore */
  }
  return 'newest';
}

const UNEXPECTED_SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'largest', label: 'Largest' },
  { value: 'smallest', label: 'Smallest' },
];

/** Phones: below Mantine's xs breakpoint, like the phone rules in styles.css. */
const PHONE = '(max-width: 36em)';

function saveUnexpectedSort(sort: UnexpectedSort) {
  try {
    localStorage.setItem(UNEXPECTED_SORT_KEY, sort);
  } catch {
    /* ignore */
  }
}

/** Equal amounts keep newest first. */
function sortUnexpected(rows: Transaction[], sort: UnexpectedSort): Transaction[] {
  const newest = (a: Transaction, b: Transaction) => b.id - a.id;
  const compare: Record<UnexpectedSort, (a: Transaction, b: Transaction) => number> = {
    newest,
    largest: (a, b) => b.amount - a.amount || newest(a, b),
    smallest: (a, b) => a.amount - b.amount || newest(a, b),
  };
  return [...rows].sort(compare[sort]);
}

/** Months to ask the trend for: this year so far and the nine full years before it (the API's limit is 120). */
const trendMonths = () => Number(thisMonth().slice(5)) + 9 * 12;

/** Description or category, like the Transactions table's search. */
function matchesSearch(t: Transaction, term: string) {
  return !term || t.description.toLowerCase().includes(term) || t.category.name.toLowerCase().includes(term);
}

export default function IncomeStatementPage() {
  const [month, setMonth] = useState(thisMonth);
  // The year chart's year: the current one until you pick another or open a month from a different year.
  const [chartYear, setChartYear] = useState(thisYear);
  const changeMonth = (next: string) => {
    setMonth(next);
    if (yearOf(next) !== yearOf(month)) setChartYear(Math.min(yearOf(next), thisYear()));
  };
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(false);
  const [sort, setSort] = useState<TxnSort>(loadTxnSort);
  const [unexpectedSearch, setUnexpectedSearch] = useState('');
  const [unexpectedSort, setUnexpectedSort] = useState<UnexpectedSort>(loadUnexpectedSort);
  const [byCategory, setByCategory] = useState(loadByCategory);
  const phone = useMediaQuery(PHONE) ?? false;
  const changeUnexpectedSort = (next: UnexpectedSort) => {
    setUnexpectedSort(next);
    saveUnexpectedSort(next);
  };

  const { data: txns = [] } = useQuery({ queryKey: ['transactions', month], queryFn: () => api.transactions(month) });
  // While a month loads, `statement` still holds the previous month's (placeholderData); isPlaceholderData says so.
  const { data: statement, isPlaceholderData: statementLoading } = useQuery({
    queryKey: ['income-statement', month],
    queryFn: () => api.incomeStatement(month),
  });
  const { data: trend = [] } = useQuery({ queryKey: ['income-trend'], queryFn: () => api.incomeTrend(trendMonths()) });
  const { data: imports = [] } = useQuery({ queryKey: ['statement-imports', month], queryFn: () => api.statementImports(month) });
  const { data: accounts = [] } = useQuery({ queryKey: ['accounts', 'all'], queryFn: () => api.accounts(true) });
  const { data: categories = [] } = useQuery({ queryKey: ['categories'], queryFn: () => api.categories() });
  const remove = useAppMutation((id: number) => api.deleteTransaction(id), 'Transaction deleted');
  // Unexpected items start in Miscellaneous / Other Income; most are one-offs that fit no budget category.
  const unexpectedDefaults = useMemo(
    () => ({
      expense: categories.find((c) => c.kind === 'expense' && c.name === 'Miscellaneous')?.id,
      income: categories.find((c) => c.kind === 'income' && c.name === 'Other Income')?.id,
    }),
    [categories],
  );
  const cardCategoryId = categories.find((c) => c.is_card_payments)?.id;

  const accountNames = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts]);
  const totalsFrom = statement?.totals_from ?? 'manual';
  // In a statement month, manual entries explain the totals instead of adding to them (and vice versa).
  const counted = (t: Transaction) => (t.source === 'statement') === (totalsFrom === 'statement');

  // Manual unexpected items are listed in their own card, so the transactions table leaves them out.
  // (An imported statement line flagged unexpected is a real bank transaction and stays.)
  const listed = useMemo(() => txns.filter((t) => !(t.is_unexpected && t.source !== 'statement')), [txns]);
  // Budget vs. actual stays empty until the month has real records (a statement or regular entries);
  // unexpected items alone only explain a month, so against the budget they'd read as a huge shortfall.
  const hasRecords = listed.length > 0;

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const shown = listed.filter((t) => (filter === 'all' || t.category.kind === filter) && matchesSearch(t, term));
    return sortTransactions(shown, sort);
  }, [listed, filter, search, sort]);

  const sortBy = (key: TxnSortKey) => {
    // Amount opens largest first; date opens newest first; category opens A–Z.
    const dir: SortDir = sort.key === key ? (sort.dir === 'asc' ? 'desc' : 'asc') : key === 'category' ? 'asc' : 'desc';
    const next = { key, dir };
    setSort(next);
    saveTxnSort(next);
  };
  const header = (key: TxnSortKey, label: string, props: { align?: 'right'; w?: number; className?: string } = {}) => (
    <SortableTh label={label} active={sort.key === key} dir={sort.dir} onSort={() => sortBy(key)} {...props} />
  );

  const allUnexpected = useMemo(() => txns.filter((t) => t.is_unexpected), [txns]);
  // One search for both lists (expenses and income), so there's a single field.
  const unexpectedTerm = unexpectedSearch.trim().toLowerCase();
  const unexpected = useMemo(
    () => sortUnexpected(allUnexpected.filter((t) => matchesSearch(t, unexpectedTerm)), unexpectedSort),
    [allUnexpected, unexpectedTerm, unexpectedSort],
  );
  // The chart and its totals cover one calendar year (through now, for the current one). Each month
  // follows its own totals source (statement or manual).
  const yearTrend = trend.filter((p) => yearOf(p.month) === chartYear);
  const trendYears = trend.filter((p) => p.income || p.expenses).map((p) => yearOf(p.month));
  const isThisYear = chartYear === thisYear();
  // Just the month's name: the card title gives the year.
  const trendData = yearTrend.map((p) => ({
    month: dayjs(`${p.month}-01`).format('MMM'),
    Income: p.income,
    Expenses: p.expenses,
    Net: p.net,
  }));
  const hasTrend = yearTrend.some((p) => p.income || p.expenses);
  const ytd = yearTrend.reduce(
    (t, p) => ({ income: t.income + p.income, expenses: t.expenses + p.expenses }),
    { income: 0, expenses: 0 },
  );

  const rowActions = (t: Transaction) => (
    <RowActions
      label={`Actions for ${t.description}`}
      actions={[
        { label: 'Edit', icon: <IconPencil size={16} />, onClick: () => setEditing({ txn: t }) },
        { label: 'Delete', icon: <IconTrash size={16} />, color: 'red', onClick: () => confirmDelete(`"${t.description}"`, () => remove.mutate(t.id)) },
      ]}
    />
  );

  const source = (t: Transaction) =>
    [
      t.source === 'statement' ? (t.account_id != null && accountNames.get(t.account_id)) || 'Imported' : 'Manual',
      counted(t) ? null : 'Not in totals',
      t.notes,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <>
      <PageHeader
        title="Income Statement"
        description={
          imports.length > 0 || statement?.has_statement ? (
            <StatementHeader month={month} imports={imports} statement={statement} />
          ) : (
            'What actually came in and went out each month.'
          )
        }
        actions={
          <>
            <MonthSwitcher value={month} onChange={changeMonth} />
            <Editable>
              <Button variant="default" leftSection={<IconPlus size={16} />} onClick={() => setEditing({ txn: null })}>
                Add transaction
              </Button>
              <Button leftSection={<IconFileUpload size={16} />} onClick={() => setImporting(true)}>
                Import statement
              </Button>
            </Editable>
          </>
        }
      />


      {/* Summary cards with the month's notes beside them (below them on smaller screens). */}
      <Grid gutter={{ base: 'sm', sm: 'md' }} mb="xl">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing={{ base: 'sm', sm: 'md' }} h="100%">
            <StatCard
              compact
              label="Income"
              value={money(statement?.total_income)}
              footer={statement && budgetFooter(statement.total_income, statement.budgeted_income, 'income')}
            />
            <StatCard
              compact
              label="Expenses"
              value={money(statement?.total_expenses)}
              footer={statement && budgetFooter(statement.total_expenses, statement.budgeted_expenses, 'expense')}
            />
            <StatCard
              compact
              label="Net"
              value={<span className={statement && statement.net < 0 ? 'delta-down' : undefined}>{money(statement?.net)}</span>}
              footer={statement && statement.net >= 0 ? 'Saved this month' : 'Spent more than earned'}
            />
            <StatCard
              compact
              label="Unexpected"
              value={money(statement?.unexpected_expenses)}
              footer={
                statement && statement.unexpected_income > 0
                  ? `in expenses · ${money(statement.unexpected_income)} in income`
                  : 'in unplanned expenses'
              }
            />
          </SimpleGrid>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          {/* The editor takes its text when it mounts, so wait for this month's notes, not the last month's. */}
          {statement && !statementLoading ? (
            <MonthNotes key={month} month={month} saved={statement.notes} />
          ) : (
            <MonthNotesCard month={month} />
          )}
        </Grid.Col>
      </Grid>

      <Stack gap="lg">
        <SectionCard
          title="Unexpected items"
          actions={
            allUnexpected.length > 0 && (
              // Phones: the search and a sort dropdown share one row.
              <Group gap="xs" wrap="nowrap" w={{ base: '100%', xs: 'auto' }}>
                <TextInput
                  size="xs"
                  placeholder="Search"
                  aria-label="Search unexpected items"
                  leftSection={<IconSearch size={14} />}
                  value={unexpectedSearch}
                  onChange={(e) => setUnexpectedSearch(e.currentTarget.value)}
                  w={{ base: 'auto', xs: 180 }}
                  style={phone ? { flex: 1, minWidth: 0 } : undefined}
                />
                {phone ? (
                  <Select
                    aria-label="Sort unexpected items"
                    w={124}
                    allowDeselect={false}
                    value={unexpectedSort}
                    onChange={(v) => v && changeUnexpectedSort(v as UnexpectedSort)}
                    data={UNEXPECTED_SORTS}
                  />
                ) : (
                  <SegmentedControl
                    size="xs"
                    aria-label="Sort unexpected items"
                    value={unexpectedSort}
                    onChange={(v) => changeUnexpectedSort(v as UnexpectedSort)}
                    data={UNEXPECTED_SORTS}
                  />
                )}
              </Group>
            )
          }
        >
          <Editable>
            <QuickUnexpected key={month} month={month} defaults={unexpectedDefaults} phone={phone} />
          </Editable>
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl" verticalSpacing="xl">
            {(['expense', 'income'] as const).map((kind) => (
              <UnexpectedList
                // A new search or order starts back on page 1.
                key={`${kind}-${month}-${unexpectedTerm}-${unexpectedSort}`}
                kind={kind}
                items={unexpected.filter((t) => t.category.kind === kind)}
                searching={unexpectedTerm !== ''}
                rowActions={rowActions}
                phone={phone}
              />
            ))}
          </SimpleGrid>
        </SectionCard>
        <SectionCard
          title="Budget vs. actual"
          actions={
            hasRecords && (
            <Switch
              size="sm"
              label="By category"
              checked={byCategory}
              onChange={(e) => {
                setByCategory(e.currentTarget.checked);
                saveByCategory(e.currentTarget.checked);
              }}
            />
            )
          }
        >
          {!hasRecords ? (
            <EmptyState
              message={`Nothing to compare yet. Import a statement or add transactions for ${monthLabel(month)} to see how it stacks up against the budget.`}
            />
          ) : statement && statement.categories.length > 0 ? (
            <>
              <BudgetSummary statement={statement} />
              {byCategory && (
                <>
                  <CardBudgetTip statement={statement} cardCategoryId={cardCategoryId} />
                  <BudgetVsActual statement={statement} />
                </>
              )}
            </>
          ) : (
            <EmptyState message="Add budget items or transactions to compare plan vs. reality." />
          )}
        </SectionCard>

        <SectionCard
          title={`Transactions · ${monthLabel(month)}`}
          actions={
            <>
              <TextInput
                size="xs"
                placeholder="Search"
                leftSection={<IconSearch size={14} />}
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
                w={{ base: '100%', xs: 180 }}
              />
              {/* Phones: full width with regular-size text, so the three options aren't crammed together. */}
              <SegmentedControl
                size={phone ? 'sm' : 'xs'}
                fullWidth={phone}
                w={phone ? '100%' : undefined}
                value={filter}
                onChange={(v) => setFilter(v as Filter)}
                data={[
                  { value: 'all', label: 'All' },
                  { value: 'income', label: 'Income' },
                  { value: 'expense', label: 'Expenses' },
                ]}
              />
              {/* Phones hide the category column header, so sorting gets its own control there. */}
              <Select
                className="show-xs"
                w="100%"
                aria-label="Sort transactions"
                allowDeselect={false}
                value={`${sort.key}-${sort.dir}`}
                onChange={(v) => {
                  if (!v) return;
                  const [key, dir] = v.split('-') as [TxnSortKey, SortDir];
                  setSort({ key, dir });
                  saveTxnSort({ key, dir });
                }}
                data={[
                  { value: 'date-desc', label: 'Newest first' },
                  { value: 'date-asc', label: 'Oldest first' },
                  { value: 'category-asc', label: 'Category A–Z' },
                  { value: 'category-desc', label: 'Category Z–A' },
                  { value: 'amount-desc', label: 'Largest amount first' },
                  { value: 'amount-asc', label: 'Smallest amount first' },
                ]}
              />
            </>
          }
        >
          {listed.length === 0 ? (
            <EmptyState
              message={`No transactions for ${monthLabel(month)} yet.`}
              action={
                <Group gap="xs" justify="center">
                  <Button size="xs" variant="light" leftSection={<IconFileUpload size={14} />} onClick={() => setImporting(true)}>
                    Import statement
                  </Button>
                  <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={() => setEditing({ txn: null })}>
                    Add transaction
                  </Button>
                </Group>
              }
            />
          ) : (
            <Table.ScrollContainer minWidth={640} maxHeight={480} className="phone-fit">
              <Table highlightOnHover stickyHeader verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    {header('date', 'Date', { w: 70 })}
                    <Table.Th>Description</Table.Th>
                    {header('category', 'Category', { className: 'hide-xs' })}
                    {header('amount', 'Amount', { align: 'right' })}
                    <Table.Th w={70} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {visible.map((t) => (
                    <Table.Tr key={t.id} className={counted(t) ? undefined : 'row-muted'}>
                      <Table.Td className="num">{dayjs(t.date).format('MMM D')}</Table.Td>
                      <Table.Td>
                        <Group gap={6} wrap="wrap" style={{ rowGap: 2 }}>
                          <Text size="sm">{t.description}</Text>
                          {t.is_unexpected && (
                            <Badge size="xs" color="orange" variant="light" leftSection={<IconAlertTriangle size={10} />}>
                              Unexpected
                            </Badge>
                          )}
                        </Group>
                        <Text size="xs" c="dimmed" lineClamp={1}>
                          {source(t)}
                        </Text>
                        {/* On phones the category column is hidden, so it sits under the description. */}
                        <Group className="show-xs" mt={4}>
                          <CategoryBadge category={t.category} />
                        </Group>
                      </Table.Td>
                      <Table.Td className="hide-xs">
                        <CategoryBadge category={t.category} />
                      </Table.Td>
                      <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                        {t.category.kind === 'income' ? '+' : '−'}
                        {money(t.amount)}
                      </Table.Td>
                      <Table.Td className="keep-opaque">{rowActions(t)}</Table.Td>
                    </Table.Tr>
                  ))}
                  {visible.length === 0 && (
                    <Table.Tr>
                      <Table.Td colSpan={5}>
                        <Text size="sm" c="dimmed" ta="center" py="md">
                          No transactions match.
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  )}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </SectionCard>

        <SectionCard
          title={`Income vs. expenses · ${chartYear}`}
          actions={<YearSelect label="Chart year" value={chartYear} onChange={setChartYear} years={trendYears} />}
        >
          {hasTrend && (
            <SimpleGrid cols={3} spacing="sm" mb="md">
              {/* The card title names the year; phones drop "YTD", which wrapped the labels there. */}
              {[
                { label: 'Income', value: ytd.income },
                { label: 'Expenses', value: ytd.expenses },
                { label: 'Net', value: ytd.income - ytd.expenses },
              ].map((f) => (
                <div key={f.label}>
                  <Text className="label-sm">{phone || !isThisYear ? f.label : `${f.label} YTD`}</Text>
                  <Text
                    className={`headline num${f.label.startsWith('Net') && f.value < 0 ? ' delta-down' : ''}`}
                    fw={700}
                    fz={{ base: 'md', sm: 'lg' }}
                    mt={4}
                  >
                    {f.label.startsWith('Net') ? signedMoney(Math.round(f.value * 100) / 100) : money(f.value)}
                  </Text>
                </div>
              ))}
            </SimpleGrid>
          )}
          {hasTrend ? (
            // Phones turn the bars sideways, one row per month, so every month is labeled and the bars
            // aren't squeezed to slivers. Each row keeps the same order: income, expenses, net.
            <BarChart
              h={phone ? trendData.length * 44 + 64 : 280}
              orientation={phone ? 'vertical' : 'horizontal'}
              data={trendData}
              dataKey="month"
              series={[
                { name: 'Income', color: 'var(--chart-income)' },
                { name: 'Expenses', color: 'var(--chart-expenses)' },
                { name: 'Net', color: 'var(--chart-net)' },
              ]}
              withLegend
              legendProps={{ verticalAlign: 'top', height: 36, itemSorter: SERIES_ORDER }}
              valueFormatter={(v) => money(v)}
              // Money ticks go on the value axis: y normally, x when the bars run sideways.
              yAxisProps={phone ? { width: 36 } : { tickFormatter: (v: number) => moneyCompact(v), width: 56 }}
              xAxisProps={phone ? { tickFormatter: (v: number) => moneyCompact(v), tickCount: 4 } : undefined}
              gridAxis={phone ? 'y' : 'x'}
              strokeDasharray="0"
              barProps={{ radius: phone ? [0, 4, 4, 0] : [4, 4, 0, 0] }}
              barChartProps={{ barGap: 2 }}
              maxBarWidth={phone ? 10 : 24}
            />
          ) : (
            <EmptyState
              message={
                isThisYear
                  ? `Your ${chartYear} months will appear here as you add transactions.`
                  : `No income or expenses recorded in ${chartYear}.`
              }
            />
          )}
        </SectionCard>
      </Stack>

      <StatementImportModal opened={importing} onClose={() => setImporting(false)} onImported={changeMonth} />

      <Modal
        opened={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.txn ? 'Edit transaction' : editing?.unexpected ? `Add unexpected ${editing.kind}` : 'Add transaction'}
      >
        {editing && (
          <TransactionForm
            key={editing.txn?.id ?? 'new'}
            editing={editing}
            month={month}
            onDone={() => setEditing(null)}
          />
        )}
      </Modal>
    </>
  );
}

/** The page header's subtitle in a month with a statement: the import (with undo) and the totals switch. */
function StatementHeader({
  month,
  imports,
  statement,
}: {
  month: string;
  imports: StatementImport[];
  statement: IncomeStatement | undefined;
}) {
  const setSource = useAppMutation((v: TotalsFrom) => api.setTotalsFrom(month, v));
  const undo = useAppMutation((id: number) => api.undoStatementImport(id), 'Import undone');
  const canEdit = useCanEdit();

  return (
    <Group gap="xs" wrap="wrap" style={{ rowGap: 6 }}>
      {imports.map((i) => (
        <Group key={i.id} gap={6} wrap="wrap" style={{ rowGap: 0 }}>
          <IconFileInvoice size={16} stroke={1.6} aria-hidden />
          <Text size="sm" c="dimmed">
            {i.bank} statement · {dayjs(i.period_start).format('MMM D')} – {dayjs(i.period_end).format('MMM D')} ·{' '}
            {i.transaction_count} transactions
          </Text>
          <Editable>
          <Anchor
            component="button"
            type="button"
            size="sm"
            c="red.4"
            className="hit-44"
            onClick={() =>
              confirmDelete(
                `the ${i.bank} statement import`,
                () => undo.mutate(i.id),
                `This removes the ${i.transaction_count} transactions it added, including any edits made to them. Balance Sheet balances stay as they are.`,
              )
            }
          >
            Undo import
          </Anchor>
          </Editable>
        </Group>
      ))}
      {statement?.has_statement && (
        <Group gap={6} wrap="nowrap">
          <Text size="sm" c="dimmed">
            Totals from
          </Text>
          {canEdit ? (
            <SegmentedControl
              size="xs"
              value={statement.totals_from}
              onChange={(v) => setSource.mutate(v as TotalsFrom)}
              data={[
                { value: 'statement', label: 'Statement' },
                { value: 'manual', label: 'Manual entries' },
              ]}
            />
          ) : (
            <Text size="sm">{statement.totals_from === 'statement' ? 'the statement' : 'manual entries'}</Text>
          )}
          <Tooltip
            multiline
            w={260}
            label={
              statement.totals_from === 'statement'
                ? "The statement's lines are the totals. Manual entries explain differences from the budget but don't add to them."
                : 'Your manual entries are the totals, and the imported lines are ignored this month.'
            }
          >
            <IconInfoCircle size={16} color="var(--mantine-color-dimmed)" aria-label="About totals" />
          </Tooltip>
        </Group>
      )}
    </Group>
  );
}

const BY_CATEGORY_KEY = 'tallyvio.budget-by-category';

function loadByCategory(): boolean {
  try {
    return localStorage.getItem(BY_CATEGORY_KEY) === 'true';
  } catch {
    return false;
  }
}

function saveByCategory(on: boolean) {
  try {
    localStorage.setItem(BY_CATEGORY_KEY, String(on));
  } catch {
    /* ignore */
  }
}

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Income and expenses against the budget, next to what the month's unexpected items add up to.
 * "Everything else" is the part of the difference the unexpected items don't account for.
 */
function BudgetSummary({ statement: s }: { statement: IncomeStatement }) {
  const inProgress = s.totals_from !== 'statement' && s.month >= thisMonth();
  const rows = [
    {
      label: 'Income',
      budget: s.budgeted_income,
      actual: s.total_income,
      unexpected: s.unexpected_income,
      goodWhen: 'up' as const,
    },
    {
      label: 'Expenses',
      budget: s.budgeted_expenses,
      actual: s.total_expenses,
      unexpected: s.unexpected_expenses,
      goodWhen: 'down' as const,
    },
  ];

  return (
    <>
      {/* Phones: five columns don't fit, so each row becomes a block with its figures in a 2×2 grid. */}
      <Stack gap="sm" className="show-xs">
        {rows.map((r) => {
          const diff = cents(r.actual - r.budget);
          return (
            <div key={r.label} className="budget-block">
              <Group justify="space-between" gap="xs" wrap="nowrap" mb="xs">
                <Text fw={600}>{r.label}</Text>
                <Delta value={diff} goodWhen={r.goodWhen} suffix="vs. budget" />
              </Group>
              <SimpleGrid cols={2} spacing="sm" verticalSpacing="xs">
                <Figure label="Budget">{money(r.budget)}</Figure>
                <Figure label="Actual">{money(r.actual)}</Figure>
                <Figure label="Unexpected items">{r.unexpected ? signedMoney(cents(r.unexpected)) : '—'}</Figure>
                <Figure label="Everything else">
                  <Delta value={cents(diff - r.unexpected)} goodWhen={r.goodWhen} />
                </Figure>
              </SimpleGrid>
            </div>
          );
        })}
      </Stack>
      <Table.ScrollContainer minWidth={560} className="hide-xs">
        <Table verticalSpacing={6}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th />
              <Table.Th ta="right">Budget</Table.Th>
              <Table.Th ta="right">Actual</Table.Th>
              <Table.Th ta="right">vs. budget</Table.Th>
              <Table.Th ta="right">Unexpected items</Table.Th>
              <Table.Th ta="right">Everything else</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((r) => {
              const diff = cents(r.actual - r.budget);
              return (
                <Table.Tr key={r.label}>
                  <Table.Td fw={500}>{r.label}</Table.Td>
                  <Table.Td ta="right" className="num">
                    {money(r.budget)}
                  </Table.Td>
                  <Table.Td ta="right" className="num">
                    {money(r.actual)}
                  </Table.Td>
                  <Table.Td ta="right">
                    <Group justify="flex-end">
                      <Delta value={diff} goodWhen={r.goodWhen} />
                    </Group>
                  </Table.Td>
                  <Table.Td ta="right" className="num">
                    {r.unexpected ? signedMoney(cents(r.unexpected)) : '—'}
                  </Table.Td>
                  <Table.Td ta="right">
                    <Group justify="flex-end">
                      <Delta value={cents(diff - r.unexpected)} goodWhen={r.goodWhen} />
                    </Group>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      <Text size="xs" c="dimmed" mt="xs" mb="lg">
        {inProgress
          ? "This month isn't over yet, so income and expenses still read low against the budget. "
          : ''}
        Everything else is the difference from budget that your unexpected items don&apos;t account for.
      </Text>
    </>
  );
}

/** In a statement month, card payments with no paid-by-card budget items all read as overspending. */
function CardBudgetTip({ statement: s, cardCategoryId }: { statement: IncomeStatement; cardCategoryId?: number }) {
  const card = s.categories.find((c) => c.category_id === cardCategoryId);
  if (s.totals_from !== 'statement' || card == null || card.actual <= 0 || card.card_items.length > 0) return null;
  return (
    <Text size="xs" c="dimmed" mb="sm">
      Card payments have no budget yet, so they show as unbudgeted while categories like Groceries look underspent.
      Mark the budget items you pay by card on the{' '}
      <Anchor component={Link} to="/budget" size="xs" className="hit-44">
        Budget page
      </Anchor>{' '}
      (&ldquo;Paid by credit card&rdquo;) to compare them with card payments as one line.
    </Text>
  );
}

function CardItems({ names }: { names: string[] }) {
  const more = names.length - 3;
  return (
    <Tooltip label={names.join(', ')} multiline w={260} disabled={more <= 0}>
      <Text size="xs" c="dimmed">
        Covers {names.slice(0, 3).join(', ')}
        {more > 0 ? `, +${more} more` : ''}
      </Text>
    </Tooltip>
  );
}

/**
 * Inline entry for unexpected items, which get logged often: type a description, Tab to the amount,
 * press Enter. Type and category stay as they were for the next one, and focus returns to the
 * description. Expenses default to Miscellaneous and income to Other Income.
 */
function QuickUnexpected({
  month,
  defaults,
  phone,
}: {
  month: string;
  defaults: Record<CategoryKind, number | undefined>;
  phone: boolean;
}) {
  const [kind, setKind] = useState<CategoryKind>('expense');
  const [description, setDescription] = useState('');
  // Kept as the input gives it: a string while typing (e.g. "12."), a number once it parses.
  const [amount, setAmount] = useState<number | string>('');
  const [categoryId, setCategoryId] = useState<number | null>(defaults.expense ?? null);
  // The card doesn't ask for a date: today in the current month, else the month's 1st.
  const date = month === thisMonth() ? dayjs().format('YYYY-MM-DD') : `${month}-01`;
  const amountRef = useRef<HTMLInputElement>(null);
  const add = useAppMutation((body: TransactionInput) => api.createTransaction(body));

  // The categories load after the first render; fill in the default once they arrive.
  useEffect(() => {
    if (categoryId == null && defaults[kind] != null) setCategoryId(defaults[kind]!);
  }, [defaults, kind, categoryId]);

  const value = typeof amount === 'number' ? amount : Number(amount);
  const valid = description.trim() !== '' && amount !== '' && value > 0 && categoryId != null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    add.mutate(
      {
        date,
        description: description.trim(),
        amount: value,
        category_id: categoryId!,
        is_unexpected: true,
        notes: null,
        account_id: null,
      },
      {
        onSuccess: () => {
          setDescription('');
          setAmount('');
          amountRef.current?.focus();
        },
      },
    );
  };

  return (
    <form onSubmit={submit}>
      {/* One line on wide screens; wraps to two on narrow ones. Phones get two rows (quick-entry in
          styles.css): what you type each time (amount, description, Add), then type and category,
          which stay as they were between entries. */}
      <Group gap="xs" wrap="wrap" mb="lg" align="flex-start" className="quick-entry">
          <NumberInput
            ref={amountRef}
            size="sm"
            placeholder="Amount"
            aria-label="Amount"
            prefix="$"
            decimalScale={2}
            thousandSeparator=","
            min={0}
            hideControls
            value={amount}
            onChange={setAmount}
            w={140}
            className="qe-amount"
          />
          <TextInput
            size="sm"
            placeholder={phone ? 'What was it?' : kind === 'expense' ? 'What was it? e.g. Car repair' : 'What was it? e.g. Birthday money'}
            aria-label="Description"
            value={description}
            onChange={(e) => setDescription(e.currentTarget.value)}
            style={{ flex: '2 1 220px' }}
            className="qe-description"
          />
          <SegmentedControl
            size="sm"
            className="qe-kind"
            value={kind}
            onChange={(v) => {
              const next = v as CategoryKind;
              setKind(next);
              setCategoryId(defaults[next] ?? null);
            }}
            data={[
              { value: 'expense', label: 'Expense' },
              { value: 'income', label: 'Income' },
            ]}
          />
          <CategorySelect
            label={null}
            aria-label="Category"
            size="sm"
            kind={kind}
            value={categoryId}
            onChange={setCategoryId}
            style={{ flex: '1 1 160px' }}
            className="qe-category"
          />
          {phone ? (
            <ActionIcon
              type="submit"
              variant="gradient"
              radius="xl"
              aria-label="Add"
              className="qe-add"
              disabled={!valid}
              loading={add.isPending}
            >
              <IconPlus size={20} />
            </ActionIcon>
          ) : (
            <Button type="submit" size="sm" leftSection={<IconPlus size={16} />} disabled={!valid} loading={add.isPending}>
              Add
            </Button>
          )}
      </Group>
    </form>
  );
}

/** One side of the Unexpected items card (expenses or income): the noted items and their total. How they
    compare with the budget is in the Budget vs. actual card. While searching, `items` are the matches
    and the total is theirs. */
const UNEXPECTED_PAGE_SIZE = 8;

function UnexpectedList({
  kind,
  items,
  searching,
  rowActions,
  phone,
}: {
  kind: CategoryKind;
  items: Transaction[];
  searching: boolean;
  rowActions: (t: Transaction) => ReactNode;
  phone: boolean;
}) {
  const expenses = kind === 'expense';
  const noted = cents(items.reduce((t, i) => t + i.amount, 0));
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(items.length / UNEXPECTED_PAGE_SIZE));
  const current = Math.min(page, pages); // e.g. after deleting the last item on the last page
  const first = (current - 1) * UNEXPECTED_PAGE_SIZE;
  const shown = items.slice(first, first + UNEXPECTED_PAGE_SIZE);

  // A new item lands at the top of the list (sorted newest first), so jump back to the first page to show it.
  const count = useRef(items.length);
  useEffect(() => {
    if (items.length > count.current) setPage(1);
    count.current = items.length;
  }, [items.length]);

  return (
    <div>
      {/* A real heading with the chart's income/expense color as a marker, so the two lists are easy to
          tell apart (the words still say which is which). */}
      <Group gap={8} wrap="nowrap" mb={6}>
        <span className="list-marker" style={{ background: expenses ? 'var(--chart-expenses)' : 'var(--chart-income)' }} aria-hidden />
        <Text className="headline" fw={700} size="md">
          {expenses ? 'Unexpected expenses' : 'Unexpected income'}
        </Text>
        {items.length > 0 && (
          <Text size="sm" c="dimmed" className="num">
            {items.length}
          </Text>
        )}
      </Group>
      {items.length === 0 ? (
        <Text size="sm" c="dimmed" py={6}>
          {searching ? 'No matches.' : 'None noted yet.'}
        </Text>
      ) : (
        <Table verticalSpacing={6}>
          <Table.Tbody>
            {shown.map((t) => (
              <Table.Tr key={t.id}>
                <Table.Td>
                  <Text size="sm">{t.description}</Text>
                  <Text size="xs" c="dimmed">
                    {t.category.name}
                  </Text>
                </Table.Td>
                <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                  {money(t.amount)}
                </Table.Td>
                <Table.Td w={70}>{rowActions(t)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th>{searching ? 'Total of matches' : 'Total'}</Table.Th>
              <Table.Th ta="right" className="num">
                {money(noted)}
              </Table.Th>
              <Table.Th />
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      )}
      {pages > 1 && (
        <Group justify="space-between" mt="xs" gap="xs" wrap="nowrap">
          <Text size="xs" c="dimmed" className="num">
            {first + 1}–{first + shown.length} of {items.length}
          </Text>
          {/* Phones: just the arrows (page numbers at 44px wrapped to a second row); the count says where you are. */}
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
    </div>
  );
}

const NOTES_SAVE_DELAY = 800;

/**
 * Free-form notes about the month. Saves on its own a moment after typing stops, on blur, and when
 * leaving the month, so there's no Save button to forget.
 */
function MonthNotes({ month, saved }: { month: string; saved: string | null }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(saved ?? '');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  // What the server has; null after a failed save, so the next change or blur retries.
  const lastSaved = useRef<string | null>(saved ?? '');
  const latest = useRef(text);
  latest.current = text;

  const cache = (notes: string) =>
    queryClient.setQueryData<IncomeStatement>(['income-statement', month], (old) =>
      old ? { ...old, notes: notes.trim() || null } : old,
    );
  const save = useMutation({
    mutationFn: (notes: string) => api.setMonthNotes(month, notes),
    onSuccess: (_, notes) => {
      cache(notes);
      setStatus('saved');
    },
    onError: (error: Error) => {
      lastSaved.current = null;
      setStatus('idle');
      notifications.show({ title: "Couldn't save notes", message: error.message, color: 'red' });
    },
  });
  const flush = () => {
    if (latest.current === lastSaved.current) return;
    lastSaved.current = latest.current;
    save.mutate(latest.current);
  };

  useEffect(() => {
    if (text === lastSaved.current) return;
    setStatus('saving');
    const timer = setTimeout(flush, NOTES_SAVE_DELAY);
    return () => clearTimeout(timer);
  }, [text]);

  // Switching months unmounts this; save anything typed in the last moment. The cache is updated too,
  // or coming back to this month (before it's refetched) would show the notes from before that edit.
  useEffect(
    () => () => {
      if (latest.current === lastSaved.current) return;
      cache(latest.current);
      api.setMonthNotes(month, latest.current).catch((error: Error) => {
        queryClient.invalidateQueries({ queryKey: ['income-statement', month] });
        notifications.show({ title: "Couldn't save notes", message: error.message, color: 'red' });
      });
    },
    [month],
  );

  return (
    <MonthNotesCard
      month={month}
      status={status}
      value={text}
      onChange={(value) => setText(value)}
      onBlur={flush}
    />
  );
}

/** The notes card itself; without `value` it's the read-only stand-in shown while the month loads. */
function MonthNotesCard({
  month,
  status = 'idle',
  value,
  onChange,
  onBlur,
}: {
  month: string;
  status?: 'idle' | 'saving' | 'saved';
  value?: string;
  onChange?: (value: string) => void;
  onBlur?: () => void;
}) {
  const loading = value === undefined;
  const canEdit = useCanEdit();
  // Sized like the summary cards beside it: a label row, then a box that grows as notes get longer.
  return (
    <Paper p={{ base: '0.75rem', sm: '0.9rem' }} h="100%">
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text className="label-sm">Notes</Text>
        <Text size="xs" c="dimmed" aria-live="polite">
          {status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : ''}
        </Text>
      </Group>
      <Textarea
        mt={6}
        size="sm"
        aria-label={`Notes for ${monthLabel(month)}`}
        placeholder={loading ? 'Loading…' : canEdit ? 'Anything to remember about this month…' : 'No notes for this month.'}
        readOnly={!canEdit}
        autosize
        minRows={3}
        maxRows={8}
        disabled={loading}
        value={value ?? ''}
        onChange={(e) => onChange?.(e.currentTarget.value)}
        onBlur={onBlur}
      />
    </Paper>
  );
}

function budgetFooter(actual: number, budgeted: number, kind: CategoryKind) {
  if (!budgeted) return 'No budget set';
  // For income, beating the budget is good; for expenses, staying under it is.
  return <Delta value={actual - budgeted} goodWhen={kind === 'income' ? 'up' : 'down'} suffix="vs. budget" />;
}

function BudgetVsActual({ statement }: { statement: IncomeStatement }) {
  const section = (kind: CategoryKind, rows: StatementCategory[]) =>
    rows.length > 0 && (
      <>
        <Table.Tr>
          {/* Split so the cells hidden on phones are their own (CLAUDE.md: keep cells aligned). */}
          <Table.Th colSpan={2} bg="var(--mantine-color-default-hover)">
            {kind === 'income' ? 'Income' : 'Expenses'}
          </Table.Th>
          <Table.Th colSpan={2} className="hide-xs" bg="var(--mantine-color-default-hover)" />
        </Table.Tr>
        {rows.map((c) => {
          const ratio = c.budgeted > 0 ? c.actual / c.budgeted : null;
          const over = kind === 'expense' && c.actual > c.budgeted;
          return (
            <Table.Tr key={c.category_id}>
              <Table.Td>
                <Group gap={6} wrap="nowrap">
                  <CategoryDot color={c.color} />
                  <Text size="sm">{c.name}</Text>
                </Group>
                {/* Phones hide the budget column too; it sits under the name, leaving the name room. */}
                <Text size="xs" c="dimmed" className="show-xs num">
                  {c.budgeted ? `Budget ${money(c.budgeted)}` : 'Unbudgeted'}
                </Text>
                {c.card_items.length > 0 && <CardItems names={c.card_items} />}
                {ratio != null && (
                  <Progress
                    value={Math.min(ratio, 1) * 100}
                    color={over ? 'var(--delta-down)' : kind === 'income' ? 'var(--series-1)' : 'var(--series-2)'}
                    size="sm"
                    mt={4}
                    aria-label={`${Math.round(ratio * 100)}% of budget`}
                  />
                )}
              </Table.Td>
              <Table.Td ta="right" className="num hide-xs">
                {c.budgeted ? money(c.budgeted) : '—'}
              </Table.Td>
              <Table.Td ta="right" className="num">
                {money(c.actual)}
                {/* Phones hide the difference column; it sits under the actual amount instead. */}
                {c.budgeted > 0 && (
                  <Group justify="flex-end" className="show-xs" mt={2}>
                    <Delta value={c.actual - c.budgeted} goodWhen={kind === 'income' ? 'up' : 'down'} size="xs" />
                  </Group>
                )}
              </Table.Td>
              <Table.Td ta="right" className="hide-xs">
                {c.budgeted ? (
                  <Group justify="flex-end">
                    <Delta value={c.actual - c.budgeted} goodWhen={kind === 'income' ? 'up' : 'down'} />
                  </Group>
                ) : (
                  <Text size="sm" c="dimmed">
                    Unbudgeted
                  </Text>
                )}
              </Table.Td>
            </Table.Tr>
          );
        })}
      </>
    );

  return (
    <Table.ScrollContainer minWidth={480} className="phone-fit">
      <Table verticalSpacing={6}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Category</Table.Th>
            <Table.Th ta="right" className="hide-xs">
              Budgeted
            </Table.Th>
            <Table.Th ta="right">Actual</Table.Th>
            <Table.Th ta="right" className="hide-xs">
              Difference
            </Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {section('income', statement.categories.filter((c) => c.kind === 'income'))}
          {section('expense', statement.categories.filter((c) => c.kind === 'expense'))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function TransactionForm({ editing, month, onDone }: { editing: NonNullable<Editing>; month: string; onDone: () => void }) {
  const { txn } = editing;
  const defaultDate = month === thisMonth() ? dayjs().format('YYYY-MM-DD') : `${month}-01`;
  const initial = {
    date: txn?.date ?? defaultDate,
    description: txn?.description ?? '',
    amount: txn?.amount ?? ('' as number | ''),
    category_id: txn?.category.id ?? (null as number | null),
    is_unexpected: txn?.is_unexpected ?? editing.unexpected ?? false,
    notes: txn?.notes ?? '',
  };
  const form = useForm({
    initialValues: initial,
    validate: {
      date: (v) => (v ? null : 'Required'),
      description: (v) => (v.trim() ? null : 'Required'),
      amount: (v) => (typeof v === 'number' && v > 0 ? null : 'Enter an amount greater than 0'),
      category_id: (v) => (v ? null : 'Required'),
    },
  });
  const save = useAppMutation(
    (body: TransactionInput) => (txn ? api.updateTransaction(txn.id, body) : api.createTransaction(body)),
    txn ? 'Transaction updated' : 'Transaction added',
  );

  const submit = (addAnother: boolean) =>
    form.onSubmit((v) =>
      save.mutate(
        {
          date: v.date,
          description: v.description.trim(),
          amount: v.amount as number,
          category_id: v.category_id!,
          is_unexpected: v.is_unexpected,
          notes: v.notes.trim() || null,
          account_id: txn?.account_id ?? null,
        },
        {
          onSuccess: () => {
            if (addAnother) {
              // Keep the date and category; most people enter several from the same statement.
              form.setValues({ description: '', amount: '', notes: '' });
              form.resetDirty();
            } else onDone();
          },
        },
      ),
    );

  return (
    <form onSubmit={submit(false)}>
      <Stack>
        <SimpleGrid cols={{ base: 1, xs: 2 }}>
          <DateInput label="Date" valueFormat="MMM D, YYYY" {...form.getInputProps('date')} />
          <NumberInput label="Amount" prefix="$" decimalScale={2} thousandSeparator="," min={0} {...form.getInputProps('amount')} />
        </SimpleGrid>
        <TextInput label="Description" placeholder="e.g. Costco" data-autofocus {...form.getInputProps('description')} />
        <CategorySelect kind={editing.kind} {...form.getInputProps('category_id')} />
        <Checkbox
          label="Unexpected"
          description="Something you didn't plan or budget for"
          {...form.getInputProps('is_unexpected', { type: 'checkbox' })}
        />
        <Textarea label="Notes" autosize minRows={1} {...form.getInputProps('notes')} />
        <Group justify="flex-end">
          {!txn && (
            <Button variant="default" loading={save.isPending} onClick={() => submit(true)()}>
              Save &amp; add another
            </Button>
          )}
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
