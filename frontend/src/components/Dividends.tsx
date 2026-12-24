import { Badge, Button, Group, Modal, NumberInput, Pagination, Stack, Table, Text } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { IconPencil, IconTrash } from '@tabler/icons-react';
import dayjs from 'dayjs';
import { useState, type FormEvent } from 'react';

import { api } from '../api';
import { dateLabel, money, perShare, quantity, thisYear, yearOf } from '../format';
import type { Dividend, DividendInput } from '../types';
import { confirmDelete, EmptyState, RowActions, SectionCard, useAppMutation, YearSelect, type YearFilter } from './common';

const PAGE_SIZE = 8;
const total = (rows: Dividend[]) => rows.reduce((s, d) => s + d.amount, 0);

/**
 * Dividends on their way (soonest first), then the ones received in the chosen year, with its total.
 * The ones on their way belong to now, so a past year leaves them out.
 */
export function Dividends({
  dividends,
  filtered,
  year,
  onYear,
}: {
  dividends: Dividend[];
  filtered: boolean;
  year: YearFilter;
  onYear: (year: YearFilter) => void;
}) {
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Dividend | null>(null);
  const remove = useAppMutation((id: number) => api.deleteDividend(id), 'Dividend removed');

  // The server lists the latest pay date first.
  const isPast = year !== 'all' && year < thisYear();
  const pending = isPast ? [] : dividends.filter((d) => d.status === 'pending').reverse();
  const received = dividends.filter((d) => d.status === 'paid');
  const paid = year === 'all' ? received : received.filter((d) => yearOf(d.pay_date) === year);
  const rows = [...pending, ...paid];
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const first = (current - 1) * PAGE_SIZE;
  const shown = rows.slice(first, first + PAGE_SIZE);

  const confirmRemove = (d: Dividend) =>
    confirmDelete(
      `this ${d.ticker} dividend`,
      () => remove.mutate(d.id),
      d.status === 'pending'
        ? "It won't be added when it's paid."
        : d.reinvested
          ? `This takes the ${quantity(d.reinvested_shares ?? 0)} shares it bought back out of the holding.`
          : d.account_name
            ? `This takes ${money(d.amount)} back out of the cash in ${d.account_name}.`
            : 'This removes it from your dividends and the ledger.',
    );
  const where = (d: Dividend) => {
    if (d.reinvested) return d.reinvested_shares != null ? `Bought ${quantity(d.reinvested_shares)} shares` : 'Reinvest';
    return d.account_id == null ? 'Not in an account' : 'Cash';
  };
  const when = (d: Dividend) => `${d.pay_date_estimated ? 'about ' : ''}${dateLabel(d.pay_date)}`;

  return (
    <SectionCard
      title="Dividends"
      actions={
        dividends.length > 0 && (
          <YearSelect<YearFilter>
            label="Dividends year"
            value={year}
            onChange={(y) => {
              onYear(y);
              setPage(1);
            }}
            years={received.map((d) => yearOf(d.pay_date))}
            all
          />
        )
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          message={
            dividends.length > 0 && year !== 'all'
              ? `No dividends${isPast ? '' : ' yet'} in ${year}${filtered ? ' for this account' : ''}. Other years are in the year menu.`
              : filtered
              ? 'No dividends for this account yet.'
              : "Dividends from your stocks and ETFs show up here once they go ex-dividend, and are added to the account's cash when they're paid."
          }
        />
      ) : (
        <>
          <Group gap="xl" mb="md">
            {!isPast && (
              <div>
                <Text className="label-sm">On the way</Text>
                <Text className="headline num" fw={700} fz="lg">
                  {money(total(pending))}
                </Text>
              </div>
            )}
            <div>
              <Text className="label-sm">{year === 'all' ? 'Received, all years' : `Received in ${year}`}</Text>
              <Text className="headline num" fw={700} fz="lg">
                {money(total(paid))}
              </Text>
            </div>
          </Group>
          <Table.ScrollContainer minWidth={760} className="phone-fit">
            <Table highlightOnHover verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Holding</Table.Th>
                  <Table.Th className="hide-xs">Account</Table.Th>
                  <Table.Th className="hide-xs">Pay date</Table.Th>
                  <Table.Th ta="right" className="hide-xs">
                    Shares
                  </Table.Th>
                  <Table.Th ta="right" className="hide-xs">
                    Per share
                  </Table.Th>
                  <Table.Th className="hide-xs">Goes to</Table.Th>
                  <Table.Th ta="right">Amount</Table.Th>
                  <Table.Th w={80} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {shown.map((d) => (
                  <Table.Tr key={d.id}>
                    <Table.Td>
                      <Group gap={8} wrap="nowrap">
                        <Text size="sm" fw={600}>
                          {d.ticker}
                        </Text>
                        <Badge size="sm" variant="light" color="gray">
                          {d.status === 'pending' ? 'On the way' : 'Received'}
                        </Badge>
                      </Group>
                      {/* Phones hide the other columns; these lines stand in for them. */}
                      <Text size="xs" c="dimmed" className="show-xs num">
                        {when(d)} · {where(d)}
                      </Text>
                      <Text size="xs" c="dimmed" className="show-xs num">
                        {quantity(d.shares)} × {perShare(d.per_share)} · {d.account_name ?? 'No account'}
                      </Text>
                    </Table.Td>
                    <Table.Td className="hide-xs">
                      <Text size="sm" c={d.account_name ? undefined : 'dimmed'}>
                        {d.account_name ?? 'No account'}
                      </Text>
                    </Table.Td>
                    <Table.Td className="hide-xs num" style={{ whiteSpace: 'nowrap' }}>
                      {dateLabel(d.pay_date)}
                      <Text size="xs" c="dimmed">
                        {d.pay_date_estimated ? 'Estimated · ' : ''}ex {dayjs(d.ex_date).format('MMM D')}
                      </Text>
                    </Table.Td>
                    <Table.Td ta="right" className="num hide-xs">
                      {quantity(d.shares)}
                    </Table.Td>
                    <Table.Td ta="right" className="num hide-xs">
                      {perShare(d.per_share)}
                    </Table.Td>
                    <Table.Td className="hide-xs num">{where(d)}</Table.Td>
                    <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                      {money(d.amount)}
                    </Table.Td>
                    <Table.Td>
                      <RowActions
                        label={`Actions for this ${d.ticker} dividend`}
                        actions={[
                          // Reinvested ones are corrected on the holding itself (its shares and average cost).
                          ...(d.status === 'paid' && d.reinvested
                            ? []
                            : [{ label: 'Edit', icon: <IconPencil size={16} />, onClick: () => setEditing(d) }]),
                          { label: 'Remove', icon: <IconTrash size={16} />, color: 'red', onClick: () => confirmRemove(d) },
                        ]}
                      />
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {pages > 1 && (
            <Group justify="flex-end" mt="xs" gap="xs" wrap="nowrap">
              <Text size="xs" c="dimmed" className="num">
                {first + 1}–{first + shown.length} of {rows.length}
              </Text>
              <Pagination.Root size="sm" total={pages} value={current} onChange={setPage}>
                <Group gap="xs" wrap="nowrap">
                  <Pagination.Previous aria-label="Previous page" />
                  <Pagination.Next aria-label="Next page" />
                </Group>
              </Pagination.Root>
            </Group>
          )}
        </>
      )}
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing ? `Edit ${editing.ticker} dividend` : ''}>
        {editing && <DividendForm key={editing.id} dividend={editing} onDone={() => setEditing(null)} />}
      </Modal>
    </SectionCard>
  );
}

function DividendForm({ dividend, onDone }: { dividend: Dividend; onDone: () => void }) {
  const [amount, setAmount] = useState<number | string>(dividend.amount);
  const [date, setDate] = useState<string | null>(dividend.pay_date);
  const paid = dividend.status === 'paid';
  const value = amount === '' ? null : Number(amount);
  const valid = value != null && value > 0 && date != null;
  const save = useAppMutation((body: DividendInput) => api.updateDividend(dividend.id, body), 'Dividend updated');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) save.mutate({ amount: value, pay_date: date }, { onSuccess: onDone });
  };
  return (
    <form onSubmit={submit}>
      <Stack>
        <Text size="sm" c="dimmed">
          {paid
            ? dividend.account_name
              ? `Changing the amount moves the cash in ${dividend.account_name} by the difference.`
              : 'Correct what was paid, or when.'
            : "It's added automatically on the pay date. Your changes here are kept."}
        </Text>
        <Group grow align="flex-start">
          <NumberInput
            label="Amount"
            prefix="$"
            decimalScale={2}
            thousandSeparator=","
            min={0}
            data-autofocus
            value={amount}
            onChange={setAmount}
          />
          <DateInput
            label="Pay date"
            valueFormat="MMM D, YYYY"
            maxDate={paid ? dayjs().format('YYYY-MM-DD') : undefined}
            value={date}
            onChange={setDate}
          />
        </Group>
        <Group justify="flex-end">
          <Button type="submit" loading={save.isPending} disabled={!valid}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
