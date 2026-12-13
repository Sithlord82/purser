"""Loan terms and dated rates (#1289, decision 290)."""

from alembic import op

revision = "0117"
down_revision = "0114"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE loan_terms (
            account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN (
                'mortgage', 'heloc', 'home_equity', 'auto', 'student', 'personal', 'other'
            )),
            original_amount NUMERIC(20,4) NOT NULL CHECK (original_amount > 0),
            started_on DATE NOT NULL,
            first_payment_on DATE NOT NULL CHECK (first_payment_on >= started_on),
            term_months INTEGER NOT NULL CHECK (term_months > 0),
            payment_frequency TEXT NOT NULL CHECK (payment_frequency IN (
                'monthly', 'semimonthly', 'biweekly', 'weekly'
            )),
            interest_method TEXT NOT NULL CHECK (interest_method IN (
                'monthly', 'daily_simple', 'semiannual_compound'
            )),
            required_payment NUMERIC(20,4),
            interest_only_until DATE,
            balloon_on DATE,
            interest_category_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
            adjustable JSONB
        )
    """)
    op.execute("""
        CREATE TABLE loan_rates (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            account_id UUID NOT NULL REFERENCES loan_terms(account_id) ON DELETE CASCADE,
            effective_on DATE NOT NULL,
            annual_rate NUMERIC(7,4) NOT NULL CHECK (annual_rate >= 0),
            payment NUMERIC(20,4),
            note_enc BYTEA,
            UNIQUE (account_id, effective_on)
        )
    """)


def downgrade() -> None:
    op.drop_table("loan_rates")
    op.drop_table("loan_terms")
