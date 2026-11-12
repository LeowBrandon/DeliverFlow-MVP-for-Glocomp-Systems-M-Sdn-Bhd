CREATE TABLE delivery_followup_dates (
 job_key VARCHAR(60) PRIMARY KEY CHECK(job_key ~ '^(batch|request):[0-9]+$'),
 source_schedule_id BIGINT REFERENCES delivery_schedules(id),
 retry_date DATE NOT NULL,note TEXT NOT NULL CHECK(length(note) BETWEEN 5 AND 2000),
 updated_by BIGINT NOT NULL REFERENCES app_users(id),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE delivery_driver_returns (
 report_day DATE NOT NULL,driver_key VARCHAR(100) NOT NULL,
 reported_by BIGINT NOT NULL REFERENCES app_users(id),reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 note TEXT CHECK(length(note)<=2000),PRIMARY KEY(report_day,driver_key)
);
CREATE TABLE daily_reconciliation_snapshots (
 id BIGSERIAL PRIMARY KEY,report_day DATE NOT NULL,created_by BIGINT NOT NULL REFERENCES app_users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),report JSONB NOT NULL,sha256 CHAR(64) NOT NULL
);
CREATE INDEX daily_reconciliation_day ON daily_reconciliation_snapshots(report_day,id DESC);
CREATE FUNCTION preserve_daily_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Saved reconciliation snapshots are immutable; save a new snapshot'; END;
$$;
CREATE TRIGGER immutable_daily_reconciliation BEFORE UPDATE OR DELETE ON daily_reconciliation_snapshots
 FOR EACH ROW EXECUTE FUNCTION preserve_daily_reconciliation();
