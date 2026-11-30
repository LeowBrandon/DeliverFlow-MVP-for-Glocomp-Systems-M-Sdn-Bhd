-- Actual billed amounts are separate from approval estimates and POD records.
CREATE TABLE delivery_actual_costs (
    schedule_id BIGINT PRIMARY KEY REFERENCES delivery_schedules(id),
    actual_cost_rm NUMERIC(12,2) NOT NULL CHECK (actual_cost_rm>=0),
    invoice_reference VARCHAR(150),
    notes VARCHAR(1000),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
    updated_by BIGINT NOT NULL REFERENCES app_users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE delivery_actual_cost_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    schedule_id BIGINT NOT NULL REFERENCES delivery_schedules(id),
    version INTEGER NOT NULL CHECK (version>0),
    actual_cost_rm NUMERIC(12,2) NOT NULL CHECK (actual_cost_rm>=0),
    invoice_reference VARCHAR(150),
    notes VARCHAR(1000),
    change_reason VARCHAR(1000),
    recorded_by BIGINT NOT NULL REFERENCES app_users(id),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(schedule_id,version),
    CHECK (version=1 OR (change_reason IS NOT NULL AND length(btrim(change_reason))>0))
);
CREATE FUNCTION preserve_actual_cost_history() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Actual cost history cannot be changed or deleted'; END $$;
CREATE TRIGGER immutable_actual_cost_history BEFORE UPDATE OR DELETE ON delivery_actual_cost_history
    FOR EACH ROW EXECUTE FUNCTION preserve_actual_cost_history();
