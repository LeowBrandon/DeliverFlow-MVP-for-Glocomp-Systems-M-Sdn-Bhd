-- Metadata only. No customer payload, prompts, raw model text or credentials.
CREATE TABLE ai_insight_runs (
    id UUID PRIMARY KEY,
    actor_id BIGINT NOT NULL REFERENCES app_users(id),
    period_from DATE NOT NULL,
    period_to DATE NOT NULL CHECK (period_to >= period_from),
    snapshot_id CHAR(64) NOT NULL,
    prompt_version VARCHAR(80) NOT NULL,
    model VARCHAR(200),
    source VARCHAR(10) NOT NULL CHECK (source IN ('ai','rules')),
    fallback_reason VARCHAR(40),
    cached BOOLEAN NOT NULL DEFAULT FALSE,
    latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
    evidence_ids JSONB NOT NULL,
    feedback VARCHAR(20) CHECK (feedback IN ('useful','needs_work')),
    feedback_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX ai_runs_actor_created ON ai_insight_runs(actor_id, created_at DESC);
