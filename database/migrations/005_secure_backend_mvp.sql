-- Additive MVP changes. Do not modify already-applied migrations 001-004.
ALTER TABLE app_users ADD COLUMN is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE approval_workflow_steps ADD COLUMN retired BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE api_access_tokens (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES app_users(id),
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- No invented production rates: submission fails closed until configured.
CREATE TABLE delivery_pricing (
    delivery_type VARCHAR(20) PRIMARY KEY CHECK (delivery_type IN ('NORMAL','PROJECT')),
    base_cost_rm NUMERIC(12,2) NOT NULL CHECK (base_cost_rm >= 0),
    per_kg_rm NUMERIC(12,2) NOT NULL CHECK (per_kg_rm >= 0),
    updated_by BIGINT NOT NULL REFERENCES app_users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE delivery_requests ADD COLUMN pricing_snapshot JSONB;
ALTER TABLE delivery_requests ADD COLUMN policy_snapshot JSONB;
ALTER TABLE delivery_schedules ADD COLUMN scheduled_by BIGINT REFERENCES app_users(id);

CREATE TABLE configuration_audit_records (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id BIGINT NOT NULL REFERENCES app_users(id),
    entity_type VARCHAR(30) NOT NULL,
    entity_id TEXT NOT NULL,
    before_value JSONB,
    after_value JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX approval_one_decision_per_snapshot_step
    ON delivery_approval_records(approval_instance_step_id)
    WHERE approval_instance_step_id IS NOT NULL;
CREATE UNIQUE INDEX one_active_schedule_per_request
    ON delivery_schedules(delivery_request_id) WHERE status <> 'CANCELLED';
CREATE INDEX schedule_vehicle_window ON delivery_schedules(vehicle_id, scheduled_start, scheduled_end);
CREATE INDEX schedule_driver_window ON delivery_schedules(driver_id, scheduled_start, scheduled_end);
