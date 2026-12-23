"""dividends: per-ticker dividends, what each position earned, and the reinvest setting

Revision ID: 2b7d5f9c3e61
Revises: 6c2e9a4f7d13
Create Date: 2026-12-23 12:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from app import rls

revision: str = '2b7d5f9c3e61'
down_revision: Union[str, None] = '6c2e9a4f7d13'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Existing households start counting dividends from the day this runs.
    op.add_column('households', sa.Column('dividends_since', sa.Date(), server_default=sa.text('CURRENT_DATE'), nullable=False))
    op.add_column('holdings', sa.Column('reinvest_dividends', sa.Boolean(), server_default='false', nullable=False))
    op.create_table(
        'dividends',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('ticker', sa.String(length=20), nullable=False),
        sa.Column('ex_date', sa.Date(), nullable=False),
        sa.Column('amount', sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column('pay_date', sa.Date(), nullable=True),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('ticker', 'ex_date'),
    )
    op.create_index('ix_dividends_ticker', 'dividends', ['ticker'])
    op.create_table(
        'dividend_payments',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('household_id', sa.Integer(), nullable=False),
        sa.Column('ticker', sa.String(length=20), nullable=False),
        sa.Column('asset_type', sa.Enum('stock', 'etf', 'crypto', 'cash', name='assettype', native_enum=False, length=20), nullable=False),
        sa.Column('account_id', sa.Integer(), nullable=True),
        sa.Column('ex_date', sa.Date(), nullable=False),
        sa.Column('pay_date', sa.Date(), nullable=False),
        sa.Column('pay_date_estimated', sa.Boolean(), nullable=False),
        sa.Column('shares', sa.Numeric(precision=24, scale=8), nullable=False),
        sa.Column('per_share', sa.Numeric(precision=20, scale=6), nullable=False),
        sa.Column('amount', sa.Numeric(precision=14, scale=2), nullable=False),
        sa.Column('status', sa.Enum('pending', 'paid', 'removed', name='dividendstatus', native_enum=False, length=20), nullable=False),
        sa.Column('is_edited', sa.Boolean(), nullable=False),
        sa.Column('reinvested_shares', sa.Numeric(precision=24, scale=8), nullable=True),
        sa.Column('reinvest_price', sa.Numeric(precision=20, scale=6), nullable=True),
        sa.ForeignKeyConstraint(['account_id'], ['accounts.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['household_id'], ['households.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_dividend_payments_household_id', 'dividend_payments', ['household_id'])
    for statement in rls.household_policies('dividend_payments'):
        op.execute(statement)


def downgrade() -> None:
    for statement in rls.drop_policies('dividend_payments'):
        op.execute(statement)
    op.drop_index('ix_dividend_payments_household_id', 'dividend_payments')
    op.drop_table('dividend_payments')
    op.drop_index('ix_dividends_ticker', 'dividends')
    op.drop_table('dividends')
    op.drop_column('holdings', 'reinvest_dividends')
    op.drop_column('households', 'dividends_since')
