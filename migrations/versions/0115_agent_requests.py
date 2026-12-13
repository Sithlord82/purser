"""Agent requests, their thread entries and claim windows (#1270)."""

from alembic import op

revision = "0115"
down_revision = "0112"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE agent_requests (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            mode TEXT NOT NULL CHECK (mode IN ('question', 'change')),
            status TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'claimed', 'answered', 'expired', 'cleared')),
            created_by UUID NOT NULL REFERENCES users(id),
            created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            anchors JSONB NOT NULL,
            view JSONB,
            anchor_context_enc BYTEA NOT NULL,
            prompt_enc BYTEA NOT NULL,
            prompt_version TEXT NOT NULL,
            claimed_by UUID REFERENCES api_tokens(id),
            claimed_at TIMESTAMPTZ,
            lease_until TIMESTAMPTZ,
            answered_at TIMESTAMPTZ,
            outcome TEXT CHECK (outcome IN ('answered', 'could_not')),
            seen_at TIMESTAMPTZ,
            seen_by UUID REFERENCES users(id),
            CHECK ((status = 'claimed') = (claimed_by IS NOT NULL AND lease_until IS NOT NULL))
        )
        """)
    op.execute("""
        CREATE INDEX agent_requests_queued ON agent_requests (queued_at) WHERE status = 'queued'
        """)
    op.execute("""
        CREATE INDEX agent_requests_unseen ON agent_requests (answered_at)
        WHERE status = 'answered' AND seen_at IS NULL
        """)
    op.execute("""
        CREATE TABLE agent_request_claims (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            request_id UUID NOT NULL REFERENCES agent_requests(id) ON DELETE CASCADE,
            token_id UUID NOT NULL REFERENCES api_tokens(id),
            claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
            ended_at TIMESTAMPTZ,
            ended_by TEXT CHECK (ended_by IN ('answer', 'release', 'lapse')),
            CHECK ((ended_at IS NULL) = (ended_by IS NULL))
        )
        """)
    op.execute("""
        CREATE UNIQUE INDEX agent_request_claims_open ON agent_request_claims (request_id)
        WHERE ended_at IS NULL
        """)
    op.execute("""
        CREATE INDEX agent_request_claims_token ON agent_request_claims (token_id, claimed_at)
        """)
    op.execute("""
        CREATE INDEX agent_request_claims_request
        ON agent_request_claims (request_id, claimed_at)
        """)
    op.execute("""
        CREATE TABLE agent_request_entries (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            request_id UUID NOT NULL REFERENCES agent_requests(id) ON DELETE CASCADE,
            seq INT NOT NULL,
            at TIMESTAMPTZ NOT NULL DEFAULT now(),
            kind TEXT NOT NULL
                CHECK (kind IN ('question', 'reply', 'activity', 'answer', 'system')),
            author_user UUID REFERENCES users(id),
            author_token UUID REFERENCES api_tokens(id),
            body_enc BYTEA NOT NULL,
            refs JSONB,
            changes_enc BYTEA,
            suggested_change_enc BYTEA,
            mode TEXT CHECK (mode IN ('question', 'change')),
            outcome TEXT CHECK (outcome IN ('answered', 'could_not')),
            UNIQUE (request_id, seq)
        )
        """)


def downgrade() -> None:
    op.drop_table("agent_request_entries")
    op.drop_table("agent_request_claims")
    op.drop_table("agent_requests")
