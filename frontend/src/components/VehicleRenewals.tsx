import { Badge, Button, Group, NumberInput, Select, Stack, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { IconPencil, IconPlus, IconReceipt, IconTrash } from '@tabler/icons-react';
import dayjs from 'dayjs';

import { api } from '../api';
import { dateLabel, miles, money } from '../format';
import type { Vehicle, VehicleRenewal, VehicleRenewalInput, VehicleRenewalKind } from '../types';
import { confirmDelete, Editable, EmptyState, RowActions, SectionCard, useAppMutation } from './common';

export const RENEWAL_LABELS: Record<VehicleRenewalKind, string> = {
  registration: 'Registration',
  insurance: 'Insurance',
  warranty: 'Warranty',
};

const SOON_DAYS = 30;
const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export const renewalTitle = (r: VehicleRenewal) => [RENEWAL_LABELS[r.kind], r.name].filter(Boolean).join(' · ');

/** When it ends, in words, and whether that needs attention. */
export function renewalStatus(r: VehicleRenewal, mileage: number | null): { text: string; state: 'expired' | 'soon' | null } {
  const left = r.expires_on ? dayjs(r.expires_on).diff(dayjs().startOf('day'), 'day') : null;
  const pastDate = left !== null && left < 0;
  const pastMiles = r.expires_mileage !== null && mileage !== null && mileage >= r.expires_mileage;
  const at = r.expires_mileage !== null && miles(r.expires_mileage);
  if (pastDate) return { text: `Expired ${dateLabel(r.expires_on!)}`, state: 'expired' };
  if (pastMiles) return { text: `Expired at ${at}`, state: 'expired' };
  const limits = [r.expires_on && dateLabel(r.expires_on), at && `at ${at}`].filter(Boolean).join(' or ');
  const soon = left !== null && left >= 0 && left <= SOON_DAYS;
  return {
    text: (limits ? `Expires ${limits}` : 'No expiration date') + (soon ? ` (${left === 0 ? 'today' : `in ${days(left)}`})` : ''),
    state: soon ? 'soon' : null,
  };
}

function costText(r: VehicleRenewal) {
  if (r.cost == null) return null;
  if (r.cost_months == null) return money(r.cost);
  const every = r.cost_months === 1 ? 'a month' : r.cost_months === 12 ? 'a year' : `every ${r.cost_months} months`;
  return `${money(r.cost)} ${every}`;
}

export function RenewalBadge({ state }: { state: 'expired' | 'soon' | null }) {
  if (!state) return null;
  return (
    <Badge size="sm" variant="light" color={state === 'expired' ? 'red' : 'yellow'}>
      {state === 'expired' ? 'Expired' : 'Expires soon'}
    </Badge>
  );
}

export function Renewals({
  vehicle,
  onAdd,
  onEdit,
  onPay,
}: {
  vehicle: Vehicle;
  onAdd: () => void;
  onEdit: (renewal: VehicleRenewal) => void;
  onPay: (renewal: VehicleRenewal) => void;
}) {
  const remove = useAppMutation((id: number) => api.deleteVehicleRenewal(vehicle.id, id), 'Deleted');
  // Soonest first, then the ones without a date.
  const rows = [...vehicle.renewals].sort((a, b) => (a.expires_on ?? '9999').localeCompare(b.expires_on ?? '9999'));
  const yearly = rows.reduce((s, r) => s + (r.cost != null && r.cost_months ? (r.cost * 12) / r.cost_months : 0), 0);
  return (
    <SectionCard
      title="Registration, insurance and warranties"
      fill
      actions={
        <Editable>
          <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={onAdd}>
            Add
          </Button>
        </Editable>
      }
    >
      {rows.length === 0 ? (
        <EmptyState message="Keep track of when each one expires and what it costs." />
      ) : (
        <Stack gap="md">
          {rows.map((r) => {
            const status = renewalStatus(r, vehicle.mileage);
            return (
              <Group key={r.id} justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
                <div style={{ minWidth: 0 }}>
                  <Group gap={8}>
                    <Text size="sm" fw={600}>
                      {renewalTitle(r)}
                    </Text>
                    {/* Once it's sold, nothing here needs renewing. */}
                    {!vehicle.sold_date && <RenewalBadge state={status.state} />}
                  </Group>
                  <Text size="sm" c="dimmed" className="num">
                    {[status.text, costText(r)].filter(Boolean).join(' · ')}
                  </Text>
                </div>
                <RowActions
                  label={`Actions for ${renewalTitle(r)}`}
                  actions={[
                    { label: 'Record payment', icon: <IconReceipt size={16} />, onClick: () => onPay(r), tooltip: 'Record payment' },
                    { label: 'Edit', icon: <IconPencil size={16} />, onClick: () => onEdit(r) },
                    {
                      label: 'Delete',
                      icon: <IconTrash size={16} />,
                      color: 'red',
                      onClick: () => confirmDelete(`"${renewalTitle(r)}"`, () => remove.mutate(r.id), 'Payments already recorded stay.'),
                    },
                  ]}
                />
              </Group>
            );
          })}
          {yearly > 0 && (
            <Text size="xs" c="dimmed" className="num">
              {money(Math.round(yearly * 100) / 100)} a year in all. These are prices for reference: only payments you record count as spending.
            </Text>
          )}
        </Stack>
      )}
    </SectionCard>
  );
}

const COST_PERIODS = [
  { value: '1', label: 'Every month' },
  { value: '3', label: 'Every 3 months' },
  { value: '6', label: 'Every 6 months' },
  { value: '12', label: 'Every year' },
  { value: '24', label: 'Every 2 years' },
  { value: 'once', label: 'Once' },
];

const NAME_FIELD: Record<VehicleRenewalKind, [string, string]> = {
  registration: ['Name (optional)', 'State registration'],
  insurance: ['Insurer', 'Geico'],
  warranty: ['What it covers', 'Powertrain'],
};

export function RenewalForm({ vehicleId, renewal, onDone }: { vehicleId: number; renewal: VehicleRenewal | null; onDone: () => void }) {
  const form = useForm({
    initialValues: {
      kind: renewal?.kind ?? ('registration' as VehicleRenewalKind),
      name: renewal?.name ?? '',
      expires_on: renewal?.expires_on ?? (null as string | null),
      expires_mileage: renewal?.expires_mileage ?? ('' as number | ''),
      cost: renewal?.cost ?? ('' as number | ''),
      period: renewal && renewal.cost != null ? String(renewal.cost_months ?? 'once') : '12',
    },
    validate: {
      expires_on: (v, all) =>
        v || all.cost !== '' || (all.kind === 'warranty' && all.expires_mileage !== '') ? null : 'Enter a date or a cost',
    },
  });
  const save = useAppMutation(
    (body: VehicleRenewalInput) =>
      renewal ? api.updateVehicleRenewal(vehicleId, renewal.id, body) : api.createVehicleRenewal(vehicleId, body),
    'Saved',
  );
  const v = form.values;
  const [nameLabel, namePlaceholder] = NAME_FIELD[v.kind];
  // A period saved some other way (an import) still shows.
  const periods = COST_PERIODS.some((p) => p.value === v.period)
    ? COST_PERIODS
    : [...COST_PERIODS, { value: v.period, label: `Every ${v.period} months` }];
  return (
    <form
      onSubmit={form.onSubmit(() =>
        save.mutate(
          {
            kind: v.kind,
            name: v.name.trim() || null,
            expires_on: v.expires_on,
            expires_mileage: v.kind === 'warranty' && v.expires_mileage !== '' ? v.expires_mileage : null,
            cost: v.cost === '' ? null : v.cost,
            cost_months: v.cost === '' || v.period === 'once' ? null : Number(v.period),
            notes: renewal?.notes ?? null,
          },
          { onSuccess: onDone },
        ),
      )}
    >
      <Stack>
        <Group grow align="flex-start">
          <Select
            label="Type"
            data={Object.entries(RENEWAL_LABELS).map(([value, label]) => ({ value, label }))}
            allowDeselect={false}
            {...form.getInputProps('kind')}
            onChange={(kind) => {
              if (!kind) return;
              form.setFieldValue('kind', kind as VehicleRenewalKind);
              // A warranty is usually paid for once.
              if (!renewal && v.cost === '') form.setFieldValue('period', kind === 'warranty' ? 'once' : '12');
            }}
          />
          <TextInput label={nameLabel} placeholder={namePlaceholder} maxLength={100} {...form.getInputProps('name')} />
        </Group>
        <Group grow align="flex-start">
          <DateInput label="Expires on" valueFormat="MMM D, YYYY" clearable {...form.getInputProps('expires_on')} />
          {v.kind === 'warranty' && (
            <NumberInput
              label="Or at mileage"
              thousandSeparator=","
              min={0}
              allowDecimal={false}
              {...form.getInputProps('expires_mileage')}
            />
          )}
        </Group>
        <Group grow align="flex-start">
          <NumberInput label="Cost" prefix="$" decimalScale={2} thousandSeparator="," min={0} {...form.getInputProps('cost')} />
          <Select label="Paid" data={periods} allowDeselect={false} {...form.getInputProps('period')} />
        </Group>
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            Save
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
