-- Existing schedules and their POD snapshots remain legacy records.
ALTER TABLE delivery_requests ADD COLUMN requires_batch_plan BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT TRUE;
CREATE TABLE delivery_batches (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
  batch_number INTEGER NOT NULL CHECK(batch_number>0),
  do_number VARCHAR(100) NOT NULL CHECK(do_number=btrim(do_number) AND length(do_number)>0),
  weight_kg NUMERIC(10,2) NOT NULL CHECK(weight_kg>0),
  packages JSONB NOT NULL CHECK(jsonb_typeof(packages)='array' AND jsonb_array_length(packages)>0),
  requested_date DATE NOT NULL,
  preferred_run VARCHAR(20) CHECK(preferred_run IN ('MORNING','AFTERNOON')),
  status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CANCELLED')),
  created_by BIGINT NOT NULL REFERENCES app_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(id,delivery_request_id)
);
CREATE UNIQUE INDEX open_batch_number ON delivery_batches(delivery_request_id,batch_number) WHERE status='OPEN';
CREATE UNIQUE INDEX open_do_number ON delivery_batches(lower(do_number)) WHERE status='OPEN';
ALTER TABLE delivery_schedules ADD COLUMN batch_id BIGINT;
ALTER TABLE delivery_schedules ADD CONSTRAINT schedule_batch_request_fk FOREIGN KEY(batch_id,delivery_request_id) REFERENCES delivery_batches(id,delivery_request_id);
DROP INDEX one_active_schedule_per_request;
CREATE UNIQUE INDEX one_legacy_schedule_per_request ON delivery_schedules(delivery_request_id) WHERE status<>'CANCELLED' AND batch_id IS NULL;
CREATE UNIQUE INDEX one_active_schedule_per_batch ON delivery_schedules(batch_id) WHERE status<>'CANCELLED';
CREATE INDEX schedule_batch_attempt_history ON delivery_schedules(batch_id,id DESC) WHERE batch_id IS NOT NULL;
CREATE INDEX schedule_request_attempt_history ON delivery_schedules(delivery_request_id,id DESC);
ALTER TABLE logistics_allocations ADD COLUMN batch_id BIGINT;
ALTER TABLE logistics_allocations DROP CONSTRAINT logistics_allocations_status_check;
ALTER TABLE logistics_allocations ADD CONSTRAINT logistics_allocations_status_check CHECK(status IN ('DRAFT','CONFIRMED','CANCELLED'));
ALTER TABLE logistics_allocations ADD CONSTRAINT allocation_batch_request_fk FOREIGN KEY(batch_id,delivery_request_id) REFERENCES delivery_batches(id,delivery_request_id);
DROP INDEX one_allocation_draft_per_request;
CREATE UNIQUE INDEX one_legacy_allocation_draft ON logistics_allocations(delivery_request_id) WHERE status='DRAFT' AND batch_id IS NULL;
CREATE UNIQUE INDEX one_batch_allocation_draft ON logistics_allocations(batch_id) WHERE status='DRAFT';
CREATE FUNCTION protect_delivery_batch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Delivery batches must be preserved'; END IF;
 IF EXISTS(SELECT 1 FROM delivery_schedules WHERE batch_id=OLD.id) THEN
   RAISE EXCEPTION 'A batch with delivery attempts is immutable';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER immutable_attempted_batch BEFORE UPDATE OR DELETE ON delivery_batches FOR EACH ROW EXECUTE FUNCTION protect_delivery_batch();
