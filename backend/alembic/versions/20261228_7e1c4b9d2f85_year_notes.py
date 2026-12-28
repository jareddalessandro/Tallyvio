"""year notes: free-form notes per year, for the Year in Review

Revision ID: 7e1c4b9d2f85
Revises: 2b7d5f9c3e61
Create Date: 2026-12-28 12:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from app import rls

revision: str = '7e1c4b9d2f85'
down_revision: Union[str, None] = '2b7d5f9c3e61'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'year_notes',
        sa.Column('household_id', sa.Integer(), nullable=False),
        sa.Column('year', sa.Integer(), autoincrement=False, nullable=False),
        sa.Column('notes', sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(['household_id'], ['households.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('household_id', 'year'),
    )
    for statement in rls.household_policies('year_notes'):
        op.execute(statement)


def downgrade() -> None:
    for statement in rls.drop_policies('year_notes'):
        op.execute(statement)
    op.drop_table('year_notes')
