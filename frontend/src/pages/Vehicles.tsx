import { Box, Button, Group, Modal, NumberInput, Paper, Select, SimpleGrid, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useForm } from '@mantine/form';
import { IconPlus } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { api } from '../api';
import { Editable, EmptyState, Figure, PageHeader, useAppMutation } from '../components/common';
import { RenewalBadge, renewalStatus, RENEWAL_LABELS } from '../components/VehicleRenewals';
import { dateLabel, miles, money, thisYear } from '../format';
import type { Vehicle, VehicleInput } from '../types';

/** "2019 Honda Civic", or nothing when none of it is filled in. */
export const vehicleModel = (v: Vehicle) => [v.year, v.make, v.model].filter(Boolean).join(' ');

/** A vehicle's own fields, for saving it with some of them changed. */
export function vehicleInput(v: Vehicle): VehicleInput {
  return {
    name: v.name,
    year: v.year,
    make: v.make,
    model: v.model,
    vin: v.vin,
    purchase_date: v.purchase_date,
    purchase_price: v.purchase_price,
    purchase_mileage: v.purchase_mileage,
    sold_date: v.sold_date,
    sold_price: v.sold_price,
    sold_mileage: v.sold_mileage,
    account_id: v.account_id,
    notes: v.notes,
  };
}

export default function VehiclesPage() {
  const [adding, setAdding] = useState(false);
  const { data: vehicles = [], isLoading } = useQuery({ queryKey: ['vehicles'], queryFn: () => api.vehicles() });
  const sold = vehicles.filter((v) => v.sold_date);
  const grid = (list: Vehicle[]) => (
    <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="lg">
      {list.map((v) => (
        <VehicleTile key={v.id} vehicle={v} />
      ))}
    </SimpleGrid>
  );

  return (
    <>
      <PageHeader
        title="Vehicles"
        description="Service records, expenses, mileage and renewal dates for each car."
        actions={
          <Editable>
            <Button leftSection={<IconPlus size={16} />} onClick={() => setAdding(true)}>
              Add vehicle
            </Button>
          </Editable>
        }
      />
      {isLoading ? null : vehicles.length === 0 ? (
        <Paper p="1.1rem">
          <EmptyState
            message="Add a vehicle to keep its service history, receipts, expenses and mileage in one place."
            action={
              <Button size="xs" variant="light" leftSection={<IconPlus size={14} />} onClick={() => setAdding(true)}>
                Add vehicle
              </Button>
            }
          />
        </Paper>
      ) : (
        grid(vehicles.filter((v) => !v.sold_date))
      )}
      {sold.length > 0 && (
        <Box mt="xl">
          <Text className="headline" fw={700} size="lg" mb="md">
            Sold
          </Text>
          {grid(sold)}
        </Box>
      )}

      <Modal opened={adding} onClose={() => setAdding(false)} title="Add vehicle" size="lg">
        {adding && <VehicleForm vehicle={null} onDone={() => setAdding(false)} />}
      </Modal>
    </>
  );
}

function VehicleTile({ vehicle: v }: { vehicle: Vehicle }) {
  const due = v.sold_date
    ? []
    : v.renewals.map((r) => ({ r, ...renewalStatus(r, v.mileage) })).filter((r) => r.state);
  return (
    <Paper component={Link} to={`/vehicles/${v.id}`} p={{ base: '0.85rem', sm: '1.1rem' }} h="100%" className="tile-link">
      <Stack gap="md">
        <div>
          <Text className="headline" fw={700} size="lg" lh={1.25}>
            {v.name}
          </Text>
          <Text size="sm" c="dimmed" lineClamp={1}>
            {vehicleModel(v) || '\u00a0'}
          </Text>
        </div>
        <SimpleGrid cols={3} spacing="sm">
          <Figure label="Mileage">{miles(v.mileage)}</Figure>
          {v.sold_date ? (
            <>
              <Figure label="Sold">{dateLabel(v.sold_date)}</Figure>
              <Figure label="Sale price">{money(v.sold_price)}</Figure>
            </>
          ) : (
            <>
              <Figure label={`Spent ${thisYear()}`}>{money(v.spent_this_year)}</Figure>
              <Figure label="All time">{money(v.spent_total)}</Figure>
            </>
          )}
        </SimpleGrid>
        <div>
          <Text className="label-sm">Last service</Text>
          <Text size="sm" mt={4}>
            {v.last_service_date ? `${v.last_service} · ${dateLabel(v.last_service_date)}` : 'None yet'}
          </Text>
        </div>
        {due.map(({ r, text, state }) => (
          <Group key={r.id} gap={8}>
            <RenewalBadge state={state} />
            <Text size="sm">
              {RENEWAL_LABELS[r.kind]}: {text.charAt(0).toLowerCase() + text.slice(1)}
            </Text>
          </Group>
        ))}
      </Stack>
    </Paper>
  );
}

const orNull = (v: number | '') => (v === '' ? null : v);

/** Add or edit a vehicle's details. A new one opens its page once saved. */
export function VehicleForm({ vehicle, onDone }: { vehicle: Vehicle | null; onDone: () => void }) {
  const navigate = useNavigate();
  const { data: accounts = [] } = useQuery({ queryKey: ['accounts', true], queryFn: () => api.accounts(true) });
  const form = useForm({
    initialValues: {
      name: vehicle?.name ?? '',
      year: vehicle?.year ?? ('' as number | ''),
      make: vehicle?.make ?? '',
      model: vehicle?.model ?? '',
      vin: vehicle?.vin ?? '',
      purchase_date: vehicle?.purchase_date ?? (null as string | null),
      purchase_price: vehicle?.purchase_price ?? ('' as number | ''),
      purchase_mileage: vehicle?.purchase_mileage ?? ('' as number | ''),
      account_id: vehicle?.account_id != null ? String(vehicle.account_id) : (null as string | null),
      notes: vehicle?.notes ?? '',
    },
    validate: { name: (v) => (v.trim() ? null : 'Required') },
  });
  const save = useAppMutation(
    (body: VehicleInput) => (vehicle ? api.updateVehicle(vehicle.id, body) : api.createVehicle(body)),
    vehicle ? 'Vehicle updated' : 'Vehicle added',
  );
  // Accounts of the Vehicle type first; any other asset entered by hand can hold the value too.
  const choices = accounts
    .filter((a) => a.id === vehicle?.account_id || (a.kind === 'asset' && !a.is_archived && !a.sync_from_holdings))
    .sort((a, b) => Number(b.subtype === 'vehicle') - Number(a.subtype === 'vehicle') || a.name.localeCompare(b.name));

  return (
    <form
      onSubmit={form.onSubmit((v) =>
        save.mutate(
          {
            name: v.name.trim(),
            year: orNull(v.year),
            make: v.make.trim() || null,
            model: v.model.trim() || null,
            vin: v.vin.trim() || null,
            purchase_date: v.purchase_date,
            purchase_price: orNull(v.purchase_price),
            purchase_mileage: orNull(v.purchase_mileage),
            sold_date: vehicle?.sold_date ?? null,
            sold_price: vehicle?.sold_price ?? null,
            sold_mileage: vehicle?.sold_mileage ?? null,
            account_id: v.account_id ? Number(v.account_id) : null,
            notes: v.notes.trim() || null,
          },
          {
            onSuccess: (saved) => {
              onDone();
              if (!vehicle) navigate(`/vehicles/${saved.id}`);
            },
          },
        ),
      )}
    >
      <Stack>
        <TextInput label="Name" placeholder="Family car" maxLength={100} data-autofocus {...form.getInputProps('name')} />
        <Group grow align="flex-start">
          <NumberInput label="Year" placeholder="2019" min={1885} max={dayjs().year() + 2} allowDecimal={false} hideControls {...form.getInputProps('year')} />
          <TextInput label="Make" placeholder="Honda" maxLength={60} {...form.getInputProps('make')} />
          <TextInput label="Model" placeholder="Civic EX" maxLength={100} {...form.getInputProps('model')} />
        </Group>
        <TextInput label="VIN" description="Shown on the service history PDF, since buyers look it up" maxLength={17} {...form.getInputProps('vin')} />
        <Group grow align="flex-start">
          <DateInput label="Purchase date" valueFormat="MMM D, YYYY" maxDate={dayjs().format('YYYY-MM-DD')} clearable {...form.getInputProps('purchase_date')} />
          <NumberInput label="Purchase price" prefix="$" decimalScale={2} thousandSeparator="," min={0} {...form.getInputProps('purchase_price')} />
          <NumberInput label="Mileage then" thousandSeparator="," min={0} allowDecimal={false} {...form.getInputProps('purchase_mileage')} />
        </Group>
        {choices.length > 0 && (
          <Select
            label="Value from the Balance Sheet"
            description="Shows that account's latest balance here. You keep entering it on the Balance Sheet, and it's only counted there."
            placeholder="Not linked"
            data={choices.map((a) => ({ value: String(a.id), label: a.name }))}
            clearable
            {...form.getInputProps('account_id')}
          />
        )}
        <Textarea label="Notes" description="Never on the PDF" autosize minRows={2} maxRows={6} {...form.getInputProps('notes')} />
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            {vehicle ? 'Save' : 'Add vehicle'}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
