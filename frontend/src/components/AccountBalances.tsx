import { LineChart } from '@mantine/charts';
import { Button, Group, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useState } from 'react';

import { fittedAxis, zeroAxis } from '../chartAxis';
import { money, moneyCompact, monthShort } from '../format';
import type { CategoryColor, YearAccount } from '../types';
import { categoryColor, CategoryDot } from './CategoryColor';
import { EmptyState } from './common';

// The category hues, reordered so the lines shown at first are the easiest to tell apart: any two lines can
// cross, unlike a donut's neighbors. One line each, so this is also the most shown at once.
const COLORS: CategoryColor[] = ['blue', 'orange', 'pink', 'green', 'violet', 'gold', 'teal', 'plum'];
const SHOWN_AT_FIRST = 4;

/**
 * A line per account, the largest few at first. The buttons are the legend too: each turns its account on
 * or off, and pointing at one brings its line forward (eight hues can't all be told apart by color alone).
 * An account keeps its color while others come and go.
 */
export function AccountBalances({ accounts }: { accounts: YearAccount[] }) {
  const phone = useMediaQuery('(max-width: 36em)');
  // Account id per color.
  const [slots, setSlots] = useState<(number | null)[]>(() =>
    COLORS.map((_, i) => (i < SHOWN_AT_FIRST ? (accounts[i]?.id ?? null) : null)),
  );
  const [pointed, setPointed] = useState<number | null>(null);
  const toggle = (id: number, rank: number) => {
    if (slots.includes(id)) {
      setSlots(slots.map((s) => (s === id ? null : s)));
      return;
    }
    // The color its place in the list gives it, so turning it off and on again doesn't change it; or a free one.
    const own = rank % COLORS.length;
    const slot = slots[own] == null ? own : slots.indexOf(null);
    if (slot >= 0) setSlots(slots.map((s, i) => (i === slot ? id : s)));
  };
  const full = !slots.includes(null);
  const shown = accounts.filter((a) => slots.includes(a.id));
  const months = accounts[0]?.points.map((p) => p.month) ?? [];
  // Keyed by id: two accounts' names could clash with "month" or, trimmed, each other.
  const data = months.map((month, i) => ({
    month: monthShort(month),
    ...Object.fromEntries(shown.map((a) => [`a${a.id}`, a.points[i].balance])),
  }));
  const values = shown.flatMap((a) => a.points.flatMap((p) => (p.balance == null ? [] : [p.balance])));
  // Fitted to the lines, but its padding shouldn't reach below $0 when no balance does.
  const fitted = fittedAxis(values);
  const axis = fitted && fitted.domain[0] < 0 && Math.min(...values) >= 0 ? zeroAxis(values) : fitted;
  const gaps = shown.some((a) => {
    const recorded = a.points.map((p) => p.balance != null);
    return recorded.slice(recorded.indexOf(true), recorded.lastIndexOf(true)).includes(false);
  });
  const label = (a: YearAccount) => (a.kind === 'liability' ? `${a.name} (owed)` : a.name);

  return (
    <>
      {shown.length === 0 ? (
        <EmptyState message="Pick an account below to show its balance." />
      ) : (
        <LineChart
          h={300}
          data={data}
          dataKey="month"
          series={shown.map((a) => ({
            name: `a${a.id}`,
            label: label(a),
            color: categoryColor(COLORS[slots.indexOf(a.id)]),
            strokeDasharray: a.kind === 'liability' ? '6 4' : undefined,
          }))}
          curveType="linear"
          connectNulls
          strokeWidth={2}
          // Lines need two months; a single one shows as dots.
          withDots={months.length < 2}
          valueFormatter={(v) => money(v)}
          yAxisProps={{ tickFormatter: (v: number) => moneyCompact(v), width: phone ? 52 : 70, ...axis }}
          // Room for the first and last month's labels.
          xAxisProps={{ padding: { left: 24, right: 24 } }}
          lineProps={(s) => ({
            strokeOpacity: pointed == null || !slots.includes(pointed) || s.name === `a${pointed}` ? 1 : 0.2,
          })}
          gridAxis="x"
          strokeDasharray="0"
        />
      )}
      <Group gap="xs" mt="md" role="group" aria-label="Accounts shown">
        {accounts.map((a, rank) => {
          const slot = slots.indexOf(a.id);
          return (
            <Button
              key={a.id}
              size="xs"
              variant="default"
              aria-pressed={slot >= 0}
              disabled={slot < 0 && full}
              opacity={slot < 0 ? 0.6 : 1}
              leftSection={<CategoryDot color={slot >= 0 ? COLORS[slot] : 'gray'} />}
              onClick={() => toggle(a.id, rank)}
              // Mouse only: a tap would leave the other lines dimmed.
              onPointerEnter={(e) => e.pointerType === 'mouse' && setPointed(a.id)}
              onPointerLeave={() => setPointed(null)}
            >
              {label(a)}
            </Button>
          );
        })}
      </Group>
      <Text size="xs" c="dimmed" mt="sm">
        Tap an account to show or hide it{accounts.length > COLORS.length ? ` (up to ${COLORS.length} at once)` : ''}.
        {shown.some((a) => a.kind === 'liability') && ' Dashed lines are debts.'}
        {gaps && ' Months with no balance entered are bridged with a straight line.'}
      </Text>
    </>
  );
}
