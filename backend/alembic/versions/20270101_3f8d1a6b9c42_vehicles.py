"""vehicles: service records, expenses, mileage, renewals, and photos or PDFs of records

Revision ID: 3f8d1a6b9c42
Revises: 7e1c4b9d2f85
Create Date: 2027-01-01 13:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from app import rls

revision: str = '3f8d1a6b9c42'
down_revision: Union[str, None] = '7e1c4b9d2f85'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ['vehicles', 'vehicle_renewals', 'vehicle_entries', 'vehicle_attachments']


def upgrade() -> None:
    op.create_table(
        'vehicles',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('household_id', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=100), nullable=False),
        sa.Column('year', sa.Integer(), nullable=True),
        sa.Column('make', sa.String(length=60), nullable=True),
        sa.Column('model', sa.String(length=100), nullable=True),
        sa.Column('vin', sa.String(length=17), nullable=True),
        sa.Column('purchase_date', sa.Date(), nullable=True),
        sa.Column('purchase_price', sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column('purchase_mileage', sa.Integer(), nullable=True),
        sa.Column('sold_date', sa.Date(), nullable=True),
        sa.Column('sold_price', sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column('sold_mileage', sa.Integer(), nullable=True),
        sa.Column('account_id', sa.Integer(), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['household_id'], ['households.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['account_id'], ['accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('household_id', 'name'),
    )
    op.create_index(op.f('ix_vehicles_household_id'), 'vehicles', ['household_id'])
    op.create_table(
        'vehicle_renewals',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('household_id', sa.Integer(), nullable=False),
        sa.Column('vehicle_id', sa.Integer(), nullable=False),
        sa.Column('kind', sa.Enum('registration', 'insurance', 'warranty', name='vehiclerenewalkind', native_enum=False, length=20), nullable=False),
        sa.Column('name', sa.String(length=100), nullable=True),
        sa.Column('expires_on', sa.Date(), nullable=True),
        sa.Column('expires_mileage', sa.Integer(), nullable=True),
        sa.Column('cost', sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column('cost_months', sa.Integer(), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['household_id'], ['households.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['vehicle_id'], ['vehicles.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_vehicle_renewals_household_id'), 'vehicle_renewals', ['household_id'])
    op.create_index(op.f('ix_vehicle_renewals_vehicle_id'), 'vehicle_renewals', ['vehicle_id'])
    op.create_table(
        'vehicle_entries',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('household_id', sa.Integer(), nullable=False),
        sa.Column('vehicle_id', sa.Integer(), nullable=False),
        sa.Column('kind', sa.Enum('service', 'expense', 'mileage', name='vehicleentrykind', native_enum=False, length=20), nullable=False),
        sa.Column('date', sa.Date(), nullable=False),
        sa.Column('description', sa.String(length=200), nullable=True),
        sa.Column('vendor', sa.String(length=100), nullable=True),
        sa.Column('mileage', sa.Integer(), nullable=True),
        sa.Column('amount', sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('transaction_id', sa.Integer(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['household_id'], ['households.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['vehicle_id'], ['vehicles.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['transaction_id'], ['transactions.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('transaction_id'),
    )
    op.create_index(op.f('ix_vehicle_entries_household_id'), 'vehicle_entries', ['household_id'])
    op.create_index(op.f('ix_vehicle_entries_vehicle_id'), 'vehicle_entries', ['vehicle_id'])
    op.create_table(
        'vehicle_attachments',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('household_id', sa.Integer(), nullable=False),
        sa.Column('entry_id', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=200), nullable=False),
        sa.Column('content_type', sa.String(length=40), nullable=False),
        sa.Column('size', sa.Integer(), nullable=False),
        sa.Column('data', sa.LargeBinary(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['household_id'], ['households.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['entry_id'], ['vehicle_entries.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_vehicle_attachments_household_id'), 'vehicle_attachments', ['household_id'])
    op.create_index(op.f('ix_vehicle_attachments_entry_id'), 'vehicle_attachments', ['entry_id'])
    for table in TABLES:
        for statement in rls.household_policies(table):
            op.execute(statement)


def downgrade() -> None:
    for table in reversed(TABLES):
        for statement in rls.drop_policies(table):
            op.execute(statement)
        op.drop_table(table)
