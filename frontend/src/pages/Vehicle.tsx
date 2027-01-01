import { LineChart } from '@mantine/charts';
import {
  ActionIcon,
  Alert,
  Anchor,
  Autocomplete,
  Badge,
  Box,
  Button,
  Grid,
  Group,
  Menu,
  Modal,
  NumberInput,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { notifications } from '@mantine/notifications';
import { IconArrowLeft, IconCoin, IconDots, IconFileTypePdf, IconInfoCircle, IconPencil, IconPlus, IconTrash, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';

import { api } from '../api';
import { fittedAxis } from '../chartAxis';
import {
  confirmDelete,
  Editable,
  EmptyState,
  FilterControl,
  PageHeader,
  RowActions,
  SectionCard,
  StatCard,
  useAppMutation,
  YearSelect,
  type YearFilter,
} from '../components/common';
import { FileLinks, FilePicker } from '../components/VehicleFiles';
import { RenewalForm, Renewals, RENEWAL_LABELS, renewalTitle } from '../components/VehicleRenewals';
import { dateLabel, miles, money, monthLabel, thisYear, yearOf } from '../format';
import type { Vehicle, VehicleEntry, VehicleEntryInput, VehicleEntryKind, VehicleRenewal } from '../types';
import { VehicleForm, vehicleInput, vehicleModel } from './Vehicles';

const KIND_LABELS: Record<VehicleEntryKind, string> = { service: 'Service', expense: 'Expense', mileage: 'Mileage' };
/** The dot always sits beside the type's name, never on its own. */
const KIND_COLORS: Record<VehicleEntryKind, string> = {
  service: 'var(--series-1)',
  expense: 'var(--series-2)',
  mileage: 'var(--cat-violet)',
};

function KindBadge({ kind }: { kind: VehicleEntryKind }) {
  return (
    <Badge
      size="sm"
      variant="light"
      color="gray"
      leftSection={<Box w={7} h={7} style={{ borderRadius: '50%', background: KIND_COLORS[kind] }} aria-hidden />}
    >
      {KIND_LABELS[kind]}
    </Badge>
  );
}

const entryTitle = (e: VehicleEntry) => e.description ?? 'Mileage reading';
const cents = (n: number) => Math.round(n * 100) / 100;
const spent = (entries: VehicleEntry[]) => cents(entries.reduce((s, e) => s + (e.amount ?? 0), 0));

type Filter = 'all' | VehicleEntryKind;
type EntryEditing = { entry: VehicleEntry | null; kind: VehicleEntryKind; renewal?: VehicleRenewal } | null;

export default function VehiclePage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  // A service history is read as a whole, so it opens on every year.
  const [year, setYear] = useState<YearFilter>('all');
  const [editing, setEditing] = useState<EntryEditing>(null);
  const [editingVehicle, setEditingVehicle] = useState(false);
  const [selling, setSelling] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [renewal, setRenewal] = useState<{ renewal: VehicleRenewal | null } | null>(null);

  const { data: vehicle, isError } = useQuery({
    queryKey: ['vehicle', id],
    queryFn: () => api.vehicle(id),
    enabled: Number.isFinite(id),
    retry: false,
  });
  const { data: entries = [] } = useQuery({
    queryKey: ['vehicle-entries', id],
    queryFn: () => api.vehicleEntries(id),
    enabled: !!vehicle,
  });
  const removeVehicle = useAppMutation(() => api.deleteVehicle(id), 'Vehicle deleted');
  const removeEntry = useAppMutation((entryId: number) => api.deleteVehicleEntry(id, entryId), 'Record deleted');
  const undoSale = useAppMutation(
    (v: Vehicle) => api.updateVehicle(v.id, { ...vehicleInput(v), sold_date: null, sold_price: null, sold_mileage: null }),
    'No longer marked as sold',
  );

  if (!Number.isFinite(id) || isError) return <Navigate to="/vehicles" replace />;
  if (!vehicle) return null;

  // Newest first; the same day's by when they were added.
  const visible = entries
    .filter((e) => (filter === 'all' || e.kind === filter) && (year === 'all' || yearOf(e.date) === year))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const sold = vehicle.sold_date;

  return (
    <>
      <Anchor
        component={Link}
        to="/vehicles"
        size="sm"
        c="dimmed"
        mb="xs"
        display="inline-flex"
        className="hit-44"
        style={{ alignItems: 'center', gap: 4 }}
      >
        <IconArrowLeft size={14} /> All vehicles
      </Anchor>
      <PageHeader
        title={vehicle.name}
        description={
          [vehicleModel(vehicle), vehicle.vin && `VIN ${vehicle.vin}`, sold && `Sold ${dateLabel(sold)}`].filter(Boolean).join(' · ') ||
          'Service records, expenses and mileage.'
        }
        actions={
          <>
            <Button variant="default" leftSection={<IconFileTypePdf size={16} />} onClick={() => setExporting(true)}>
              Export PDF
            </Button>
            <Editable>
              <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing({ entry: null, kind: 'service' })}>
                Add record
              </Button>
              <Menu position="bottom-end">
                <Menu.Target>
                  <ActionIcon variant="default" size="lg" aria-label="Vehicle actions">
                    <IconDots size={18} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item leftSection={<IconPencil size={14} />} onClick={() => setEditingVehicle(true)}>
                    Edit vehicle
                  </Menu.Item>
                  <Menu.Item leftSection={<IconCoin size={14} />} onClick={() => setSelling(true)}>
                    {sold ? 'Edit sale' : 'Mark as sold'}
                  </Menu.Item>
                  {sold && (
                    <Menu.Item leftSection={<IconX size={14} />} onClick={() => undoSale.mutate(vehicle)}>
                      Not sold after all
                    </Menu.Item>
                  )}
                  <Menu.Item
                    color="red"
                    leftSection={<IconTrash size={14} />}
                    onClick={() =>
                      confirmDelete(
                        `"${vehicle.name}"`,
                        () => removeVehicle.mutate(undefined, { onSuccess: () => navigate('/vehicles') }),
                        'Its records, photos and PDFs are deleted too. Expenses it added to the Income Statement stay there. ' +
                          'If you sold it, you can mark it as sold instead and keep its history. This cannot be undone.',
                      )
                    }
                  >
                    Delete vehicle
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Editable>
          </>
        }
      />

      <SimpleGrid cols={{ base: 2, lg: 4 }} spacing={{ base: 'sm', sm: 'lg' }} mb="xl">
        <StatCard
          label="Mileage"
          value={vehicle.mileage == null ? '—' : vehicle.mileage.toLocaleString('en-US')}
          footer={vehicle.mileage_date ? `as of ${dateLabel(vehicle.mileage_date)}` : 'No readings yet'}
        />
        <StatCard label={`Spent · ${thisYear()}`} value={money(vehicle.spent_this_year)} footer={`${money(vehicle.spent_total)} all time`} />
        {sold ? (
          <StatCard
            label="Sale price"
            value={money(vehicle.sold_price)}
            footer={vehicle.purchase_price == null ? 'Add the purchase price to see what it cost overall' : `Bought for ${money(vehicle.purchase_price)}`}
          />
        ) : (
          <StatCard
            label="Purchased"
            value={vehicle.purchase_date ? dayjs(vehicle.purchase_date).format('MMM YYYY') : '—'}
            footer={
              [
                vehicle.purchase_price != null && money(vehicle.purchase_price),
                vehicle.purchase_mileage != null && `at ${miles(vehicle.purchase_mileage)}`,
              ]
                .filter(Boolean)
                .join(' ') || (vehicle.purchase_date ? dateLabel(vehicle.purchase_date) : 'Add a purchase date')
            }
          />
        )}
        {sold ? (
          <StatCard label="Cost overall" value={money(vehicle.net_cost)} footer="Purchase price plus everything recorded here, minus the sale price" />
        ) : vehicle.value != null ? (
          <StatCard label="Value" value={money(vehicle.value)} footer={`From the Balance Sheet, ${monthLabel(vehicle.value_month!)}`} />
        ) : (
          <StatCard
            label="Last service"
            value={vehicle.last_service_date ? dayjs(vehicle.last_service_date).format('MMM YYYY') : '—'}
            footer={vehicle.last_service ?? 'No service records yet'}
          />
        )}
      </SimpleGrid>

      {sold && vehicle.value != null && vehicle.value > 0 && dayjs(`${vehicle.value_month}-01`).endOf('month').isAfter(sold) && (
        <Alert variant="light" color="gray" icon={<IconInfoCircle size={18} />} mb="xl">
          Your Balance Sheet still counts {money(vehicle.value)} for it in {monthLabel(vehicle.value_month!)}.{' '}
          <Anchor component={Link} to="/balance-sheet" inherit>
            Set it to $0 there
          </Anchor>{' '}
          so it isn&apos;t part of your net worth.
        </Alert>
      )}

      <Stack gap="xl">
        <SectionCard
          title="Records"
          actions={
            <>
              <YearSelect<YearFilter> value={year} onChange={setYear} years={entries.map((e) => yearOf(e.date))} all />
              <FilterControl
                label="Show"
                value={filter}
                onChange={(v) => setFilter(v as Filter)}
                data={[
                  { value: 'all', label: 'All' },
                  { value: 'service', label: 'Service' },
                  { value: 'expense', label: 'Expenses' },
                  { value: 'mileage', label: 'Mileage' },
                ]}
              />
            </>
          }
        >
          {visible.length === 0 ? (
            <EmptyState
              message={entries.length ? 'Nothing matches these filters.' : 'Add service records, expenses and mileage readings as they happen. You can attach photos or PDFs of receipts.'}
            />
          ) : (
            <Table.ScrollContainer minWidth={720} className="phone-fit">
              <Table highlightOnHover verticalSpacing="xs">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th w={120} className="hide-xs">
                      Date
                    </Table.Th>
                    <Table.Th>Description</Table.Th>
                    <Table.Th w={130} className="hide-xs">
                      Type
                    </Table.Th>
                    <Table.Th w={120} ta="right" className="hide-xs">
                      Mileage
                    </Table.Th>
                    <Table.Th w={120} ta="right">
                      Amount
                    </Table.Th>
                    <Table.Th w={80} />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {visible.map((e) => (
                    <Table.Tr key={e.id}>
                      <Table.Td className="num hide-xs">{dateLabel(e.date)}</Table.Td>
                      <Table.Td>
                        <Text size="sm" fw={500}>
                          {entryTitle(e)}
                        </Text>
                        {/* Phones hide the date, type and mileage columns; they're here instead. */}
                        <Stack className="show-xs" gap={2} my={4} align="flex-start">
                          <KindBadge kind={e.kind} />
                          <Text size="xs" c="dimmed" className="num">
                            {[dateLabel(e.date), e.mileage != null && miles(e.mileage)].filter(Boolean).join(' · ')}
                          </Text>
                        </Stack>
                        {(e.vendor || e.notes) && (
                          <Text size="xs" c="dimmed" lineClamp={2}>
                            {[e.vendor, e.notes].filter(Boolean).join(' · ')}
                          </Text>
                        )}
                        {e.transaction_id != null && (
                          <Text size="xs" c="dimmed">
                            On the Income Statement
                          </Text>
                        )}
                        {e.attachments.length > 0 && (
                          <Group gap="sm" mt={4}>
                            <FileLinks vehicleId={id} files={e.attachments} />
                          </Group>
                        )}
                      </Table.Td>
                      <Table.Td className="hide-xs">
                        <KindBadge kind={e.kind} />
                      </Table.Td>
                      <Table.Td ta="right" className="num hide-xs">
                        {e.mileage == null ? '—' : e.mileage.toLocaleString('en-US')}
                      </Table.Td>
                      <Table.Td ta="right" className="num" fw={500} style={{ whiteSpace: 'nowrap' }}>
                        {money(e.amount)}
                      </Table.Td>
                      <Table.Td>
                        <RowActions
                          label={`Actions for ${entryTitle(e)}`}
                          actions={[
                            { label: 'Edit', icon: <IconPencil size={16} />, onClick: () => setEditing({ entry: e, kind: e.kind }) },
                            {
                              label: 'Delete',
                              icon: <IconTrash size={16} />,
                              color: 'red',
                              onClick: () =>
                                confirmDelete(
                                  `"${entryTitle(e)}"`,
                                  () => removeEntry.mutate(e.id),
                                  [
                                    e.attachments.length > 0 && 'Its photos and PDFs are deleted too.',
                                    e.transaction_id != null && 'The unexpected expense it added to the Income Statement is removed.',
                                    'This cannot be undone.',
                                  ]
                                    .filter(Boolean)
                                    .join(' '),
                                ),
                            },
                          ]}
                        />
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
                <Table.Tfoot>
                  <Table.Tr>
                    <Table.Th className="hide-xs">Total</Table.Th>
                    <Table.Th>
                      <Text size="xs" c="dimmed" fw={500}>
                        {visible.length} record{visible.length === 1 ? '' : 's'}
                      </Text>
                    </Table.Th>
                    <Table.Th colSpan={2} className="hide-xs" />
                    <Table.Th ta="right" className="num">
                      {money(spent(visible))}
                    </Table.Th>
                    <Table.Th />
                  </Table.Tr>
                </Table.Tfoot>
              </Table>
            </Table.ScrollContainer>
          )}
        </SectionCard>

        <Grid gutter="lg">
          <Grid.Col span={{ base: 12, lg: 6 }}>
            <Renewals
              vehicle={vehicle}
              onAdd={() => setRenewal({ renewal: null })}
              onEdit={(r) => setRenewal({ renewal: r })}
              onPay={(r) => setEditing({ entry: null, kind: 'expense', renewal: r })}
            />
          </Grid.Col>
          <Grid.Col span={{ base: 12, lg: 6 }}>
            <SpendingByYear entries={entries} />
          </Grid.Col>
        </Grid>

        <MileageCard vehicle={vehicle} entries={entries} onLog={() => setEditing({ entry: null, kind: 'mileage' })} />

        {vehicle.notes && (
          <SectionCard title="Notes">
            <Text size="sm" style={{ whiteSpace: 'pre-line' }}>
              {vehicle.notes}
            </Text>
          </SectionCard>
        )}
      </Stack>

      <Modal opened={editingVehicle} onClose={() => setEditingVehicle(false)} title="Edit vehicle" size="lg">
        {editingVehicle && <VehicleForm vehicle={vehicle} onDone={() => setEditingVehicle(false)} />}
      </Modal>
      <Modal opened={selling} onClose={() => setSelling(false)} title={sold ? 'Edit sale' : 'Mark as sold'}>
        {selling && <SaleForm vehicle={vehicle} onDone={() => setSelling(false)} />}
      </Modal>
      <Modal opened={exporting} onClose={() => setExporting(false)} title="Export service history">
        {exporting && <ExportForm vehicle={vehicle} entries={entries} onDone={() => setExporting(false)} />}
      </Modal>
      <Modal
        opened={renewal !== null}
        onClose={() => setRenewal(null)}
        title={renewal?.renewal ? `Edit ${RENEWAL_LABELS[renewal.renewal.kind].toLowerCase()}` : 'Add registration, insurance or warranty'}
      >
        {renewal && <RenewalForm vehicleId={id} renewal={renewal.renewal} onDone={() => setRenewal(null)} />}
      </Modal>
      <Modal opened={editing !== null} onClose={() => setEditing(null)} title={editing?.entry ? 'Edit record' : 'Add record'} size="lg">
        {editing && <EntryForm vehicle={vehicle} editing={editing} onDone={() => setEditing(null)} />}
      </Modal>
    </>
  );
}

/** What was spent each year. The purchase price isn't part of it. */
function SpendingByYear({ entries }: { entries: VehicleEntry[] }) {
  const paid = entries.filter((e) => e.amount != null);
  const years = [...new Set(paid.map((e) => yearOf(e.date)))].sort((a, b) => b - a);
  const row = (label: string, list: VehicleEntry[]) => (
    <>
      <Table.Td>{label}</Table.Td>
      <Table.Td ta="right" className="num">
        {money(spent(list.filter((e) => e.kind === 'service')))}
      </Table.Td>
      <Table.Td ta="right" className="num">
        {money(spent(list.filter((e) => e.kind === 'expense')))}
      </Table.Td>
      <Table.Td ta="right" className="num" fw={600}>
        {money(spent(list))}
      </Table.Td>
    </>
  );
  return (
    <SectionCard title="Spending by year" fill>
      {years.length === 0 ? (
        <EmptyState message="What you spend on service and other expenses will add up here." />
      ) : (
        <Table verticalSpacing={6}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Year</Table.Th>
              <Table.Th ta="right">Service</Table.Th>
              <Table.Th ta="right">Other</Table.Th>
              <Table.Th ta="right">Total</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {years.map((y) => (
              <Table.Tr key={y}>{row(String(y), paid.filter((e) => yearOf(e.date) === y))}</Table.Tr>
            ))}
          </Table.Tbody>
          {years.length > 1 && (
            <Table.Tfoot>
              <Table.Tr>{row('All time', paid)}</Table.Tr>
            </Table.Tfoot>
          )}
        </Table>
      )}
    </SectionCard>
  );
}

/** Every odometer reading over time: the purchase, service records, readings on their own, and the sale. */
function MileageCard({ vehicle, entries, onLog }: { vehicle: Vehicle; entries: VehicleEntry[]; onLog: () => void }) {
  const readings = [
    { date: vehicle.purchase_date, mileage: vehicle.purchase_mileage },
    ...entries,
    { date: vehicle.sold_date, mileage: vehicle.sold_mileage },
  ]
    .filter((r): r is { date: string; mileage: number } => r.date != null && r.mileage != null)
    .map((r) => ({ at: dayjs(r.date).valueOf(), Mileage: r.mileage }))
    .sort((a, b) => a.at - b.at || a.Mileage - b.Mileage);
  const long = readings.length > 0 && readings[readings.length - 1].at - readings[0].at > 300 * 86_400_000;
  return (
    <SectionCard
      title="Mileage"
      actions={
        <Editable>
          <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={onLog}>
            Log mileage
          </Button>
        </Editable>
      }
    >
      {readings.length < 2 ? (
        <EmptyState message="Two or more readings will chart here. Mileage on service records counts too." />
      ) : (
        <LineChart
          h={240}
          data={readings}
          dataKey="at"
          series={[{ name: 'Mileage', color: 'var(--trend)' }]}
          curveType="linear"
          gridAxis="x"
          strokeDasharray="0"
          // Mantine names its axis; without this the grid can't find it and draws only the top and bottom lines.
          gridProps={{ yAxisId: 'left' }}
          valueFormatter={(v) => miles(v)}
          // Placed by date, so uneven gaps between readings look uneven.
          xAxisProps={{
            type: 'number',
            scale: 'time',
            domain: ['dataMin', 'dataMax'],
            tickFormatter: (v: number) => dayjs(v).format(long ? "MMM 'YY" : 'MMM D'),
          }}
          tooltipProps={{ labelFormatter: (v) => dayjs(Number(v)).format('MMM D, YYYY') }}
          yAxisProps={{ tickFormatter: (v: number) => v.toLocaleString('en-US'), width: 64, ...fittedAxis(readings.map((r) => r.Mileage)) }}
        />
      )}
    </SectionCard>
  );
}

const SUGGESTIONS: Record<'service' | 'expense', string[]> = {
  service: ['Oil change', 'Tire rotation', 'New tires', 'Brake pads', 'Battery', 'Air filter', 'Alignment', 'Inspection', 'Transmission fluid', 'Coolant flush'],
  expense: ['Fuel', 'Insurance', 'Registration', 'Car wash', 'Parking', 'Tolls', 'Accessories'],
};

type EntrySave = { body: VehicleEntryInput; files: File[]; expires: string | null };

function EntryForm({ vehicle, editing, onDone }: { vehicle: Vehicle; editing: NonNullable<EntryEditing>; onDone: () => void }) {
  const { entry, renewal } = editing;
  const today = dayjs().format('YYYY-MM-DD');
  const [files, setFiles] = useState<File[]>([]);
  // The renewal's new expiration date, when this pays for it.
  const [expires, setExpires] = useState<string | null>(null);
  // null until the person touches the switch; until then it follows `suggested` below.
  const [onStatement, setOnStatement] = useState<boolean | null>(entry ? entry.transaction_id != null : null);
  const form = useForm({
    initialValues: {
      kind: editing.kind,
      date: (entry?.date ?? today) as string | null,
      description: entry?.description ?? (renewal ? RENEWAL_LABELS[renewal.kind] : ''),
      vendor: entry?.vendor ?? (renewal?.kind === 'insurance' ? (renewal.name ?? '') : ''),
      mileage: entry?.mileage ?? ('' as number | ''),
      amount: entry?.amount ?? renewal?.cost ?? ('' as number | ''),
      notes: entry?.notes ?? '',
    },
    validate: {
      date: (v) => (v ? null : 'Required'),
      description: (v, all) => (all.kind === 'mileage' || v.trim() ? null : 'Required'),
      mileage: (v, all) => (all.kind === 'mileage' && v === '' ? 'Required' : null),
      amount: (v, all) => (v === 0 ? 'Enter an amount above $0, or leave it empty' : all.kind === 'expense' && v === '' ? 'Required' : null),
    },
  });
  const v = form.values;
  const isMileage = v.kind === 'mileage';
  const hasAmount = !isMileage && v.amount !== '' && v.amount > 0;
  const linked = entry?.transaction_id != null;

  const { data: matches = [], isPlaceholderData } = useQuery({
    queryKey: ['vehicle-duplicates', v.date, v.amount, entry?.id],
    queryFn: () => api.vehicleDuplicates({ date: v.date!, amount: Number(v.amount), ...(entry ? { entry_id: entry.id } : {}) }),
    enabled: hasAmount && !!v.date && !linked,
  });
  const match = hasAmount && !linked && !isPlaceholderData ? matches[0] : undefined;
  // Old records typed in later shouldn't change months that are finished, and insurance is a planned bill.
  const recent = !!v.date && v.date >= dayjs().subtract(1, 'month').startOf('month').format('YYYY-MM-DD');
  const suggested = recent && !match && renewal?.kind !== 'insurance';
  const addToStatement = onStatement ?? suggested;

  const save = useAppMutation(async ({ body, files, expires }: EntrySave) => {
    const saved = entry ? await api.updateVehicleEntry(vehicle.id, entry.id, body) : await api.createVehicleEntry(vehicle.id, body);
    // The record is saved by now, so trouble with what follows is reported rather than failing the form
    // (saving it again would add the record twice).
    const problems: string[] = [];
    for (const file of files) {
      await api.addVehicleFile(vehicle.id, saved.id, file).catch((e: Error) => problems.push(`${file.name}: ${e.message}`));
    }
    if (renewal && expires) {
      const { id, ...rest } = renewal;
      await api
        .updateVehicleRenewal(vehicle.id, id, { ...rest, expires_on: expires })
        .catch((e: Error) => problems.push(`New expiration date: ${e.message}`));
    }
    return problems;
  });
  const removeFile = useAppMutation((fileId: number) => api.deleteVehicleFile(vehicle.id, fileId), 'File deleted');
  const [removed, setRemoved] = useState<number[]>([]);
  const attached = (entry?.attachments ?? []).filter((a) => !removed.includes(a.id));

  return (
    <form
      onSubmit={form.onSubmit(() =>
        save.mutate(
          {
            body: {
              kind: v.kind,
              date: v.date!,
              description: v.description.trim() || null,
              vendor: v.vendor.trim() || null,
              mileage: v.mileage === '' ? null : v.mileage,
              amount: v.amount === '' ? null : v.amount,
              notes: v.notes.trim() || null,
              on_income_statement: hasAmount && addToStatement,
            },
            files: isMileage ? [] : files,
            expires,
          },
          {
            onSuccess: (problems) => {
              onDone();
              if (problems.length === 0) notifications.show({ message: 'Record saved', color: 'green' });
              else {
                notifications.show({
                  title: "The record is saved, but something wasn't added",
                  message: `${problems.join('. ')}. Edit the record to try again.`,
                  color: 'red',
                  autoClose: false,
                });
              }
            },
          },
        ),
      )}
    >
      <Stack>
        {/* A record with files can't become a mileage reading, which has none. */}
        <SegmentedControl
          aria-label="Type"
          data={(['service', 'expense', 'mileage'] as const).map((k) => ({
            value: k,
            label: KIND_LABELS[k],
            disabled: k === 'mileage' && attached.length > 0,
          }))}
          {...form.getInputProps('kind')}
        />
        {!isMileage && (
          <Autocomplete
            label={v.kind === 'service' ? 'What was done' : 'What it was for'}
            placeholder={v.kind === 'service' ? 'Oil change' : 'Fuel'}
            data={SUGGESTIONS[v.kind as 'service' | 'expense']}
            maxLength={200}
            // Focusing it opens its suggestions, which only help when it's empty.
            data-autofocus={(!entry && !renewal) || undefined}
            {...form.getInputProps('description')}
          />
        )}
        <Group grow align="flex-start">
          <DateInput label="Date" valueFormat="MMM D, YYYY" maxDate={today} {...form.getInputProps('date')} />
          <NumberInput
            label={isMileage ? 'Mileage' : 'Mileage (optional)'}
            placeholder={vehicle.mileage != null ? `Last: ${vehicle.mileage.toLocaleString('en-US')}` : undefined}
            thousandSeparator=","
            min={0}
            allowDecimal={false}
            data-autofocus={isMileage || undefined}
            {...form.getInputProps('mileage')}
          />
        </Group>
        {!isMileage && (
          <Group grow align="flex-start">
            <NumberInput
              label={v.kind === 'service' ? 'Cost (optional)' : 'Amount'}
              prefix="$"
              decimalScale={2}
              thousandSeparator=","
              min={0}
              {...form.getInputProps('amount')}
            />
            <TextInput label={v.kind === 'service' ? 'Shop (optional)' : 'Paid to (optional)'} maxLength={100} {...form.getInputProps('vendor')} />
          </Group>
        )}
        {renewal && (
          <DateInput
            label={`New expiration date for ${renewalTitle(renewal)}`}
            description={renewal.expires_on ? `Now ${dateLabel(renewal.expires_on)}. Leave empty to keep it.` : 'Leave empty to keep it unset.'}
            valueFormat="MMM D, YYYY"
            clearable
            value={expires}
            onChange={setExpires}
          />
        )}
        {hasAmount && (
          <div>
            <Switch
              label="Add to the Income Statement's unexpected items"
              description={
                linked
                  ? 'Changes here carry over. Turn it off to remove it there.'
                  : v.date
                    ? `Goes into ${monthLabel(v.date.slice(0, 7))} under Miscellaneous.${recent ? '' : ' Off to begin with for older records, so finished months stay as they are.'}`
                    : undefined
              }
              checked={addToStatement}
              onChange={(e) => setOnStatement(e.currentTarget.checked)}
            />
            {match && (
              <Alert variant="light" color="yellow" icon={<IconInfoCircle size={18} />} mt="sm">
                The Income Statement already has &quot;{match.description}&quot; for {money(Number(v.amount))} on {dateLabel(match.date)}.
                {addToStatement ? ' If that’s this payment, adding it would count it twice.' : ' It won’t be added again.'}
              </Alert>
            )}
          </div>
        )}
        {!isMileage && (
          <div>
            <Text size="sm" fw={500} mb={6}>
              Receipts and service records
            </Text>
            {[
              ...attached.map((a) => ({
                key: `a${a.id}`,
                name: a.name,
                remove: () =>
                  confirmDelete(`"${a.name}"`, () => removeFile.mutate(a.id, { onSuccess: () => setRemoved((r) => [...r, a.id]) })),
              })),
              ...files.map((f, i) => ({ key: `f${i}`, name: f.name, remove: () => setFiles(files.filter((x) => x !== f)) })),
            ].map((f) => (
              <Group key={f.key} gap="xs" wrap="nowrap" mb={4}>
                <Text size="sm" truncate>
                  {f.name}
                </Text>
                <ActionIcon variant="subtle" color="gray" onClick={f.remove} aria-label={`Remove ${f.name}`}>
                  <IconX size={16} />
                </ActionIcon>
              </Group>
            ))}
            <FilePicker onPick={(picked) => setFiles((current) => [...current, ...picked])} />
            <Text size="xs" c="dimmed" mt={6}>
              Photos or PDFs, up to 20 MB each.
            </Text>
          </div>
        )}
        <Textarea label="Notes" description="Never on the PDF" autosize minRows={2} maxRows={6} {...form.getInputProps('notes')} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            {entry ? 'Save' : 'Add record'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function SaleForm({ vehicle, onDone }: { vehicle: Vehicle; onDone: () => void }) {
  const form = useForm({
    initialValues: {
      sold_date: (vehicle.sold_date ?? dayjs().format('YYYY-MM-DD')) as string | null,
      sold_price: vehicle.sold_price ?? ('' as number | ''),
      sold_mileage: vehicle.sold_mileage ?? ('' as number | ''),
    },
    validate: { sold_date: (v) => (v ? null : 'Required') },
  });
  const save = useAppMutation(
    (v: typeof form.values) =>
      api.updateVehicle(vehicle.id, {
        ...vehicleInput(vehicle),
        sold_date: v.sold_date,
        sold_price: v.sold_price === '' ? null : v.sold_price,
        sold_mileage: v.sold_mileage === '' ? null : v.sold_mileage,
      }),
    'Sale saved',
  );
  return (
    <form onSubmit={form.onSubmit((v) => save.mutate(v, { onSuccess: onDone }))}>
      <Stack>
        <Text size="sm" c="dimmed">
          It leaves the sidebar and keeps its whole history under Sold on the Vehicles page. The sale isn&apos;t added to your
          Income Statement.
        </Text>
        <DateInput label="Sale date" valueFormat="MMM D, YYYY" maxDate={dayjs().format('YYYY-MM-DD')} {...form.getInputProps('sold_date')} />
        <Group grow align="flex-start">
          <NumberInput label="Sale price" prefix="$" decimalScale={2} thousandSeparator="," min={0} data-autofocus {...form.getInputProps('sold_price')} />
          <NumberInput label="Mileage at sale" thousandSeparator="," min={0} allowDecimal={false} {...form.getInputProps('sold_mileage')} />
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            {vehicle.sold_date ? 'Save' : 'Mark as sold'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}

function ExportForm({ vehicle, entries, onDone }: { vehicle: Vehicle; entries: VehicleEntry[]; onDone: () => void }) {
  const services = entries.filter((e) => e.kind === 'service');
  const files = services.reduce((n, e) => n + e.attachments.length, 0);
  const [costs, setCosts] = useState(true);
  const [receipts, setReceipts] = useState(files > 0);
  const download = useAppMutation(() => api.downloadServiceHistory(vehicle.id, { costs, receipts }));
  return (
    <Stack>
      <Text size="sm">
        A PDF to give a buyer: the vehicle, its mileage, and {services.length === 1 ? 'its 1 service record' : `all ${services.length} service records`}.
        Your notes, other expenses and what you paid for it are never in it.
      </Text>
      <Switch label="Show what each service cost" checked={costs} onChange={(e) => setCosts(e.currentTarget.checked)} />
      <Switch
        label="Sale packet: add the receipts"
        description={
          files === 0
            ? 'No service record has a photo or PDF yet.'
            : `${files} photo${files === 1 ? '' : 's'} or PDF${files === 1 ? '' : 's'} at the end, as they are. They can show your name, address, phone number and prices, even with costs turned off above.`
        }
        disabled={files === 0}
        checked={receipts}
        onChange={(e) => setReceipts(e.currentTarget.checked)}
      />
      <Group justify="flex-end">
        <Button variant="default" onClick={onDone}>
          Cancel
        </Button>
        <Button
          leftSection={<IconFileTypePdf size={16} />}
          loading={download.isPending}
          onClick={() => download.mutate(undefined, { onSuccess: onDone })}
        >
          Download PDF
        </Button>
      </Group>
    </Stack>
  );
}
