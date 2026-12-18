"""price_quotes.previous_close: the close a day's change is measured from when a dividend went ex that day

Revision ID: 6c2e9a4f7d13
Revises: 9d3f7b2e5a18
Create Date: 2026-12-18 12:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = '6c2e9a4f7d13'
down_revision: Union[str, None] = '9d3f7b2e5a18'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('price_quotes', sa.Column('previous_close', sa.Numeric(20, 6), nullable=True))


def downgrade() -> None:
    op.drop_column('price_quotes', 'previous_close')
