import { BarChart } from '@mantine/charts';
import { Anchor, Button, Grid, Group, SimpleGrid, Table, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconDownload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { api } from '../api';
import { AccountBalances } from '../components/AccountBalances';
import { AutosaveNotes, NotesCard } from '../components/Notes';
import { Delta, EmptyState, PageHeader, SectionCard, StatCard, useYearParam, YearSelect } from '../components/common';
import { dateLabel, money, moneyCompact, monthLabel, monthShort, percent, SERIES_ORDER, signedMoney, signedPercent, subtypeLabel } from '../format';
import type { YearEndBalances, YearNetWorth, YearReview, YearReviewItem } from '../types';

const cents = (n: number) => Math.round(n * 100) / 100;
/** Change as a share of the start. Null from zero or less, where a percentage means nothing. */
const changeRate = (start: number, end: number) => (start > 0 ? (end - start) / start : null);

export default function YearInReviewPage() {
  const [year, setYear] = useYearParam();
  const [downloading, setDownloading] = useState(false);
  const queryClient = useQueryClient();
  const { data, isPlaceholderData } = useQuery({ queryKey: ['year-review', year], queryFn: () => api.yearReview(year) });

  // The PDF has the notes in it, so a download waits for the save that clicking the button set off.
  const saving = useRef<Promise<unknown>>(undefined);
  const saveNotes = (notes: string) => (saving.current = api.setYearNotes(year, notes));

  const downloadPdf = async () => {
    setDownloading(true);
    try {
      await saving.current?.catch(() => {}); // a failed save has its own message
      await api.downloadYearReview(year);
    } catch (e) {
      notifications.show({ title: "Couldn't download the PDF", message: (e as Error).message, color: 'red' });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Year in Review"
        description={
          data && !data.is_complete && data.months.length > 0
            ? `${data.year} so far, through ${dateLabel(data.through)}.`
            : 'What you earned, spent and saved, and how your net worth moved.'
        }
        actions={
          <>
            <YearSelect value={year} onChange={setYear} years={data?.years ?? []} />
            <Button leftSection={<IconDownload size={16} />} onClick={downloadPdf} loading={downloading}>
              Download PDF
            </Button>
          </>
        }
      />
      {data && (
        <Review
          review={data}
          notes={
            // The box takes its text when it mounts, so wait for this year's, not the last one shown.
            isPlaceholderData ? (
              <NotesCard name={String(year)} period="year" />
            ) : (
              <AutosaveNotes
                key={year}
                name={String(year)}
                period="year"
                saved={data.notes}
                save={saveNotes}
                cache={(notes) =>
                  queryClient.setQueryData<YearReview>(['year-review', year], (old) => (old ? { ...old, notes } : old))
                }
                refetch={() => queryClient.invalidateQueries({ queryKey: ['year-review', year] })}
              />
            )
          }
        />
      )}
    </>
  );
}

function Review({ review: r, notes }: { review: YearReview; notes: ReactNode }) {
  const { totals, previous, net_worth: nw } = r;
  const recorded = r.months.filter((m) => m.recorded).length;
  const unrecorded = r.months.length - recorded;
  const vsLastYear = `vs. ${r.year - 1}`;
  const nwChange = nw && nw.start_month !== nw.end_month ? cents(nw.end - nw.start) : null;

  return (
    <>
      <SimpleGrid cols={{ base: 2, md: 3 }} spacing={{ base: 'sm', sm: 'lg' }} mb="xl">
        <StatCard
          label="Income"
          value={money(totals.income)}
          footer={
            previous ? (
              <Delta value={cents(totals.income - previous.income)} suffix={vsLastYear} />
            ) : unrecorded > 0 ? (
              `${recorded} of ${r.months.length} months recorded`
            ) : undefined
          }
        />
        <StatCard
          label="Expenses"
          value={money(totals.expenses)}
          footer={previous && <Delta value={cents(totals.expenses - previous.expenses)} goodWhen="down" suffix={vsLastYear} />}
        />
        <StatCard
          label="Net saved"
          value={<span className={totals.net < 0 ? 'delta-down' : undefined}>{money(totals.net)}</span>}
          footer={totals.net < 0 ? 'You spent more than you earned' : 'Income minus expenses'}
        />
        <StatCard
          label="Savings rate"
          value={totals.savings_rate == null ? '—' : percent(totals.savings_rate)}
          footer={
            previous?.savings_rate != null && totals.savings_rate != null
              ? `${percent(previous.savings_rate)} in ${r.year - 1}`
              : 'Net saved as a share of income'
          }
        />
        <StatCard
          label="Net worth change"
          value={nwChange == null ? '—' : signedMoney(nwChange)}
          footer={
            nw && nwChange != null ? (
              <>
                <Delta value={changeRate(nw.start, nw.end)} format={signedPercent} />
                {/* Wraps between the amounts on a narrow card, never inside one. */}
                <div className="num">
                  <span style={{ whiteSpace: 'nowrap' }}>{money(nw.start)}</span>{' '}
                  <span style={{ whiteSpace: 'nowrap' }}>to {money(nw.end)}</span>
                </div>
                {`${monthShort(nw.start_month)} to ${monthShort(nw.end_month)}`}
              </>
            ) : (
              'Needs balances for two months'
            )
          }
        />
        <StatCard
          label="Dividends"
          value={money(r.dividends)}
          footer={r.realized_gain == null ? 'No sales with a gain or loss' : `${signedMoney(r.realized_gain)} realized on sales`}
        />
      </SimpleGrid>

      <Grid gutter="lg">
        <Grid.Col span={12}>{notes}</Grid.Col>
        <Grid.Col span={12}>
          <SectionCard title={`Income vs. expenses · ${r.year}`}>
            <MonthChart review={r} />
          </SectionCard>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 6 }}>
          <SectionCard title="Net worth" fill>
            {nw ? (
              <NetWorth nw={nw} />
            ) : (
              <EmptyState message={`No balances recorded for ${r.year}. Enter them on the Balance Sheet.`} />
            )}
          </SectionCard>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 6 }}>
          <SectionCard title="Dividends and sales" fill>
            <Investments review={r} />
          </SectionCard>
        </Grid.Col>
        {r.accounts.length > 0 && (
          <Grid.Col span={12}>
            <SectionCard title={`Account balances · ${r.year}`}>
              {/* Keyed so another year starts from its own largest accounts. */}
              <AccountBalances key={r.year} accounts={r.accounts} />
            </SectionCard>
          </Grid.Col>
        )}
        {r.year_end && (
          <Grid.Col span={12}>
            <SectionCard title={`Account balances as of ${dateLabel(r.year_end.as_of)}`}>
              <YearEnd end={r.year_end} />
            </SectionCard>
          </Grid.Col>
        )}
        <Grid.Col span={12}>
          <SectionCard title="Largest unexpected items">
            <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl">
              <LargestItems title="Expenses" color="var(--chart-expenses)" items={r.largest_expenses} />
              <LargestItems title="Income" color="var(--chart-income)" items={r.largest_income} />
            </SimpleGrid>
          </SectionCard>
        </Grid.Col>
      </Grid>
    </>
  );
}

function MonthChart({ review: r }: { review: YearReview }) {
  const phone = useMediaQuery('(max-width: 36em)');
  if (!r.months.some((m) => m.recorded)) return <EmptyState message={`No income or expenses recorded in ${r.year}.`} />;
  const data = r.months.map((m) => ({
    month: dayjs(`${m.month}-01`).format('MMM'),
    Income: m.income,
    Expenses: m.expenses,
    Net: m.net,
  }));
  // The same chart as the Income Statement's, sideways on phones.
  return (
    <BarChart
      h={phone ? data.length * 44 + 64 : 280}
      orientation={phone ? 'vertical' : 'horizontal'}
      data={data}
      dataKey="month"
      series={[
        { name: 'Income', color: 'var(--chart-income)' },
        { name: 'Expenses', color: 'var(--chart-expenses)' },
        { name: 'Net', color: 'var(--chart-net)' },
      ]}
      withLegend
      legendProps={{ verticalAlign: 'top', height: 36, itemSorter: SERIES_ORDER }}
      valueFormatter={(v) => money(v)}
      yAxisProps={phone ? { width: 36 } : { tickFormatter: (v: number) => moneyCompact(v), width: 56 }}
      xAxisProps={phone ? { tickFormatter: (v: number) => moneyCompact(v), tickCount: 4 } : undefined}
      gridAxis={phone ? 'y' : 'x'}
      strokeDasharray="0"
      barProps={{ radius: phone ? [0, 4, 4, 0] : [4, 4, 0, 0] }}
      barChartProps={{ barGap: 2 }}
      maxBarWidth={phone ? 10 : 24}
    />
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <Text size="xs" c="dimmed" mt="sm">
      {children}
    </Text>
  );
}

function NetWorth({ nw }: { nw: YearNetWorth }) {
  const rows = [
    ...nw.groups.map((g) => ({ ...g, goodWhen: g.name === 'Liabilities' ? ('down' as const) : ('up' as const) })),
    { name: 'Net worth', start: nw.start, end: nw.end, goodWhen: 'up' as const },
  ];
  const oneMonth = nw.start_month === nw.end_month;
  const rate = (g: (typeof rows)[number]) => changeRate(g.start, g.end);
  const line = (g: (typeof rows)[number], Cell: typeof Table.Td | typeof Table.Th) => (
    <Table.Tr key={g.name}>
      <Cell>
        {g.name}
        {!oneMonth && (
          <Text size="xs" c="dimmed" fw={400} className="show-xs num">
            {money(g.start)} to {money(g.end)}
          </Text>
        )}
      </Cell>
      {!oneMonth && (
        <Cell ta="right" className="num hide-xs">
          {money(g.start)}
        </Cell>
      )}
      <Cell ta="right" className={oneMonth ? 'num' : 'num hide-xs'}>
        {money(g.end)}
      </Cell>
      {!oneMonth && (
        <Cell>
          <Group justify="flex-end">
            <Delta value={cents(g.end - g.start)} goodWhen={g.goodWhen} />
          </Group>
          {rate(g) != null && (
            <Group justify="flex-end">
              <Delta value={rate(g)} goodWhen={g.goodWhen} format={signedPercent} size="xs" />
            </Group>
          )}
        </Cell>
      )}
    </Table.Tr>
  );
  return (
    <>
      <Table.ScrollContainer minWidth={440} className="phone-fit">
        <Table horizontalSpacing={6}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th />
              {!oneMonth && (
                <Table.Th ta="right" className="hide-xs">
                  {monthShort(nw.start_month)}
                </Table.Th>
              )}
              <Table.Th ta="right" className={oneMonth ? undefined : 'hide-xs'}>
                {monthShort(nw.end_month)}
              </Table.Th>
              {!oneMonth && <Table.Th ta="right">Change</Table.Th>}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>{rows.slice(0, -1).map((g) => line(g, Table.Td))}</Table.Tbody>
          <Table.Tfoot>{line(rows[rows.length - 1], Table.Th)}</Table.Tfoot>
        </Table>
      </Table.ScrollContainer>
      {!oneMonth && <Note>Changes include both money you added and investment growth.</Note>}
      {nw.new_accounts.length > 0 && (
        <Note>
          Accounts with no balance in {monthLabel(nw.start_month)} count in full as a change: {nw.new_accounts.join(', ')}.
        </Note>
      )}
      {nw.missing_accounts.length > 0 && (
        <Note>
          {monthLabel(nw.latest_month)} still needs balances for {nw.missing_accounts.join(', ')}. Enter them on the{' '}
          <Anchor component={Link} to="/balance-sheet" inherit className="hit-44">
            Balance Sheet
          </Anchor>
          .
        </Note>
      )}
    </>
  );
}

/** Every account's balance, grouped like the Balance Sheet: assets beside liabilities. */
function YearEnd({ end }: { end: YearEndBalances }) {
  const assets = end.groups.filter((g) => g.name !== 'Liabilities');
  const liabilities = end.groups.filter((g) => g.name === 'Liabilities');
  const table = (groups: YearEndBalances['groups'], total?: number) => (
    <Table verticalSpacing={6}>
      {groups.map((g) => (
        <Fragment key={g.name}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{g.name}</Table.Th>
              <Table.Th ta="right" className="num">
                <Text span size="sm" fw={600} c="var(--mantine-color-text)" style={{ letterSpacing: 0 }}>
                  {money(g.total)}
                </Text>
              </Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {g.accounts.map((a) => (
              <Table.Tr key={a.id}>
                <Table.Td>
                  <Text size="sm">{a.name}</Text>
                  <Text size="xs" c="dimmed">
                    {subtypeLabel(a.subtype)}
                  </Text>
                </Table.Td>
                <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                  {a.balance == null ? (
                    <Text span size="sm" c="dimmed">
                      Not entered
                    </Text>
                  ) : (
                    money(a.balance)
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Fragment>
      ))}
      {total != null && (
        <Table.Tfoot>
          <Table.Tr>
            <Table.Th>Total assets</Table.Th>
            <Table.Th ta="right" className="num">
              {money(total)}
            </Table.Th>
          </Table.Tr>
        </Table.Tfoot>
      )}
    </Table>
  );
  return (
    <>
      <SimpleGrid cols={{ base: 1, md: liabilities.length && assets.length ? 2 : 1 }} spacing="xl">
        {/* In boxes, or the shorter table's rows would stretch to the taller one's height. */}
        {assets.length > 0 && <div>{table(assets, end.assets)}</div>}
        {liabilities.length > 0 && <div>{table(liabilities)}</div>}
      </SimpleGrid>
      <Group justify="space-between" mt="md">
        <Text className="headline" fw={700}>
          Net worth
        </Text>
        <Text className="headline num" fw={700}>
          {money(end.net_worth)}
        </Text>
      </Group>
      {end.groups.some((g) => g.accounts.some((a) => a.balance == null)) && (
        <Note>
          Accounts not entered for {monthLabel(end.month)} aren't part of the totals. Enter them on the{' '}
          <Anchor component={Link} to="/balance-sheet" inherit className="hit-44">
            Balance Sheet
          </Anchor>
          .
        </Note>
      )}
    </>
  );
}

function LargestItems({ title, color, items }: { title: string; color: string; items: YearReviewItem[] }) {
  return (
    <div>
      <Group gap={8} wrap="nowrap" mb={6}>
        <span className="list-marker" style={{ background: color }} aria-hidden />
        <Text className="headline" fw={700} size="md">
          {title}
        </Text>
      </Group>
      {items.length === 0 ? (
        <Text size="sm" c="dimmed" py={6}>
          None noted.
        </Text>
      ) : (
        <Table verticalSpacing={6}>
          <Table.Tbody>
            {items.map((i) => (
              <Table.Tr key={i.id}>
                <Table.Td>
                  <Text size="sm">{i.description}</Text>
                  <Text size="xs" c="dimmed">
                    {i.category} · {dayjs(i.date).format('MMMM')}
                  </Text>
                </Table.Td>
                <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                  {money(i.amount)}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </div>
  );
}

function Investments({ review: r }: { review: YearReview }) {
  const withoutCost = r.investments.reduce((s, i) => s + i.sales_without_cost, 0);
  const since = (
    <>
      {r.dividends_since && <Note>Dividends are counted from {dateLabel(r.dividends_since)}.</Note>}
      {r.ledger_since && <Note>Sales are counted from your first ledger entry, {dateLabel(r.ledger_since)}.</Note>}
    </>
  );
  if (r.investments.length === 0) {
    return (
      <>
        <EmptyState message={`No dividends or sales recorded in ${r.year}.`} />
        {since}
      </>
    );
  }
  return (
    <>
      <Table.ScrollContainer minWidth={440} className="phone-fit">
        <Table>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Holding</Table.Th>
              <Table.Th ta="right">Dividends</Table.Th>
              <Table.Th ta="right" className="hide-xs">
                Sale proceeds
              </Table.Th>
              <Table.Th ta="right">Realized gain</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {r.investments.map((i) => (
              <Table.Tr key={`${i.asset_type}-${i.ticker}`}>
                <Table.Td>
                  <Text size="sm" fw={600}>
                    {i.ticker}
                  </Text>
                  {i.sales > 0 && (
                    <Text size="xs" c="dimmed" className="show-xs num">
                      Sold {money(i.sales)}
                    </Text>
                  )}
                </Table.Td>
                <Table.Td ta="right" className="num">
                  {i.dividends ? money(i.dividends) : '—'}
                </Table.Td>
                <Table.Td ta="right" className="num hide-xs">
                  {i.sales ? money(i.sales) : '—'}
                </Table.Td>
                <Table.Td ta="right" className="num">
                  {signedMoney(i.realized_gain)}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
          <Table.Tfoot>
            <Table.Tr>
              <Table.Th>Total</Table.Th>
              <Table.Th ta="right" className="num">
                {money(r.dividends)}
              </Table.Th>
              <Table.Th ta="right" className="num hide-xs">
                {money(r.investments.reduce((s, i) => s + i.sales, 0))}
              </Table.Th>
              <Table.Th ta="right" className="num">
                {signedMoney(r.realized_gain)}
              </Table.Th>
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </Table.ScrollContainer>
      <Note>Realized gains use each holding's average cost, so they can differ from your brokerage's tax forms.</Note>
      {withoutCost > 0 && (
        <Note>
          {withoutCost} {withoutCost === 1 ? 'sale has' : 'sales have'} no gain because the holding had no cost recorded.
        </Note>
      )}
      {since}
    </>
  );
}
