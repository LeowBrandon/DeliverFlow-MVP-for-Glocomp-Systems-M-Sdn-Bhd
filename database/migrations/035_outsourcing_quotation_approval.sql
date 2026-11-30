CREATE TABLE outsourcing_quotations (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 allocation_id BIGINT NOT NULL REFERENCES logistics_allocations(id),
 delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
 batch_id BIGINT REFERENCES delivery_batches(id),
 approval_instance_id BIGINT NOT NULL REFERENCES delivery_approval_instances(id),
 previous_quote_id BIGINT REFERENCES outsourcing_quotations(id),
 provider_code VARCHAR(60) NOT NULL REFERENCES transport_services(code),
 amount_rm NUMERIC(12,2) NOT NULL CHECK(amount_rm>=0),
 quotation_reference VARCHAR(150),
 valid_until DATE NOT NULL,
 notes VARCHAR(1000),
 scope_snapshot JSONB NOT NULL CHECK(jsonb_typeof(scope_snapshot)='object'),
 scope_fingerprint CHAR(64) NOT NULL CHECK(scope_fingerprint ~ '^[a-f0-9]{64}$'),
 status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','SUPERSEDED','USED')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 created_by BIGINT NOT NULL REFERENCES app_users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 decided_by BIGINT REFERENCES app_users(id),
 decided_at TIMESTAMPTZ,
 decision_remarks VARCHAR(1000),
 used_schedule_id BIGINT UNIQUE REFERENCES delivery_schedules(id),
 used_at TIMESTAMPTZ,
 CHECK((decided_by IS NULL)=(decided_at IS NULL)),
 CHECK(decided_by IS NULL OR decided_by<>created_by),
 CHECK(status NOT IN ('APPROVED','REJECTED','USED') OR decided_by IS NOT NULL),
 CHECK(status<>'REJECTED' OR (decision_remarks IS NOT NULL AND length(btrim(decision_remarks))>0)),
 CHECK((status='USED' AND used_schedule_id IS NOT NULL AND used_at IS NOT NULL) OR (status<>'USED' AND used_schedule_id IS NULL AND used_at IS NULL))
);
CREATE UNIQUE INDEX outsourcing_one_current_quote ON outsourcing_quotations(allocation_id) WHERE status IN ('PENDING','APPROVED');
CREATE INDEX outsourcing_quote_request ON outsourcing_quotations(delivery_request_id,id DESC);
CREATE INDEX outsourcing_quote_queue ON outsourcing_quotations(status,id DESC);
ALTER TABLE delivery_schedules ADD COLUMN outsourcing_quote_id BIGINT UNIQUE REFERENCES outsourcing_quotations(id);

CREATE TABLE outsourcing_quotation_files (
 id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 quotation_id BIGINT NOT NULL REFERENCES outsourcing_quotations(id),
 storage_ref TEXT NOT NULL UNIQUE,
 original_filename VARCHAR(150) NOT NULL CHECK(length(btrim(original_filename))>0),
 mime_type VARCHAR(80) NOT NULL CHECK(mime_type IN ('application/pdf','image/jpeg','image/png')),
 byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 10485760),
 sha256 CHAR(64) NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 uploaded_by BIGINT NOT NULL REFERENCES app_users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(quotation_id,sha256)
);

CREATE FUNCTION preserve_outsourcing_quote() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE mutable TEXT[]:=ARRAY['status','revision','decided_by','decided_at','decision_remarks','used_schedule_id','used_at'];
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Quotation history cannot be deleted'; END IF;
 IF to_jsonb(NEW)-mutable IS DISTINCT FROM to_jsonb(OLD)-mutable OR NEW.revision<>OLD.revision+1 THEN
  RAISE EXCEPTION 'Quotation content is immutable; submit a new quotation';
 END IF;
 IF NOT ((OLD.status='PENDING' AND NEW.status IN ('PENDING','APPROVED','REJECTED','SUPERSEDED')) OR (OLD.status='APPROVED' AND NEW.status IN ('SUPERSEDED','USED'))) THEN
  RAISE EXCEPTION 'Quotation decision cannot be rewritten';
 END IF;
 IF OLD.decided_by IS NOT NULL AND (NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.decision_remarks IS DISTINCT FROM OLD.decision_remarks) THEN
  RAISE EXCEPTION 'Quotation approval history is immutable';
 END IF;
 IF OLD.status='PENDING' AND NEW.status IN ('PENDING','SUPERSEDED') AND (NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_remarks IS NOT NULL) THEN
  RAISE EXCEPTION 'Only a decision can record an approver';
 END IF;
 IF NEW.status='USED' AND NOT EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.id=NEW.used_schedule_id AND s.outsourcing_quote_id=NEW.id AND s.delivery_request_id=NEW.delivery_request_id AND s.batch_id IS NOT DISTINCT FROM NEW.batch_id AND s.transport_mode='OUTSOURCED') THEN
  RAISE EXCEPTION 'Quotation must be linked to its own delivery attempt';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_outsourcing_quote BEFORE UPDATE OR DELETE ON outsourcing_quotations FOR EACH ROW EXECUTE FUNCTION preserve_outsourcing_quote();
CREATE FUNCTION protect_quotation_file() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE state TEXT;
BEGIN
 IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'Quotation files cannot be overwritten'; END IF;
 SELECT status INTO state FROM outsourcing_quotations WHERE id=COALESCE(NEW.quotation_id,OLD.quotation_id);
 IF state<>'PENDING' THEN RAISE EXCEPTION 'Files on decided quotations are immutable'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER immutable_quotation_file BEFORE INSERT OR UPDATE OR DELETE ON outsourcing_quotation_files FOR EACH ROW EXECUTE FUNCTION protect_quotation_file();
