-- Preserve existing bookings; approvals are additive and never rewrite history.
ALTER TABLE delivery_schedules ADD COLUMN resource_revision INTEGER NOT NULL DEFAULT 1 CHECK (resource_revision > 0);

CREATE TABLE schedule_change_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES delivery_schedules(id),
  requested_by BIGINT NOT NULL REFERENCES app_users(id),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 1000),
  proposed_plan TEXT NOT NULL CHECK (length(trim(proposed_plan)) BETWEEN 1 AND 1000),
  schedule_snapshot JSONB NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  decided_by BIGINT REFERENCES app_users(id),
  decision_remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  CHECK ((status='PENDING' AND decided_by IS NULL AND decided_at IS NULL) OR
         (status<>'PENDING' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by<>requested_by)
);
CREATE UNIQUE INDEX one_pending_schedule_change ON schedule_change_requests(schedule_id) WHERE status='PENDING';
CREATE INDEX schedule_change_queue ON schedule_change_requests(status,id);
