-- Earlier requests retain their original approval requirements.
ALTER TABLE delivery_requests ADD COLUMN requires_project_cost_approval BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT TRUE;

CREATE TABLE project_fleet_cost_approvals (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    allocation_id BIGINT NOT NULL REFERENCES logistics_allocations(id),
    delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
    batch_id BIGINT REFERENCES delivery_batches(id),
    scope_snapshot JSONB NOT NULL,
    scope_fingerprint TEXT NOT NULL,
    amount_rm NUMERIC(12,2) NOT NULL CHECK(amount_rm>=0),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','APPROVED','REJECTED','SUPERSEDED','USED')),
    created_by BIGINT NOT NULL REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_by BIGINT REFERENCES app_users(id),
    decided_at TIMESTAMPTZ,
    decision_remarks TEXT,
    used_schedule_id BIGINT UNIQUE REFERENCES delivery_schedules(id),
    CHECK ((decided_by IS NULL)=(decided_at IS NULL)),
    CHECK (status NOT IN ('APPROVED','REJECTED','USED') OR decided_by IS NOT NULL),
    CHECK ((status='USED')=(used_schedule_id IS NOT NULL))
);
CREATE UNIQUE INDEX project_fleet_cost_active ON project_fleet_cost_approvals(allocation_id)
    WHERE status IN ('PENDING','APPROVED');
CREATE INDEX project_fleet_cost_request ON project_fleet_cost_approvals(delivery_request_id,id DESC);
ALTER TABLE delivery_schedules ADD COLUMN project_cost_approval_id BIGINT UNIQUE REFERENCES project_fleet_cost_approvals(id);

CREATE FUNCTION preserve_project_fleet_cost() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Project cost approval history is immutable'; END IF;
    IF (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_remarks','used_schedule_id'])
       IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_remarks','used_schedule_id']) THEN
        RAISE EXCEPTION 'Project cost approval content is immutable';
    END IF;
    IF NOT (
        (OLD.status='PENDING' AND NEW.status IN ('APPROVED','REJECTED','SUPERSEDED')) OR
        (OLD.status='APPROVED' AND NEW.status IN ('USED','SUPERSEDED'))
    ) THEN RAISE EXCEPTION 'Invalid project cost approval transition'; END IF;
    IF OLD.status<>'PENDING' OR NEW.status='SUPERSEDED' THEN
        IF ROW(NEW.decided_by,NEW.decided_at,NEW.decision_remarks)
           IS DISTINCT FROM ROW(OLD.decided_by,OLD.decided_at,OLD.decision_remarks) THEN
            RAISE EXCEPTION 'Project cost approval decision is immutable';
        END IF;
    END IF;
    IF NEW.status='USED' AND NOT EXISTS (
        SELECT 1 FROM delivery_schedules s WHERE s.id=NEW.used_schedule_id
        AND s.project_cost_approval_id=NEW.id AND s.delivery_request_id=NEW.delivery_request_id
        AND s.batch_id IS NOT DISTINCT FROM NEW.batch_id AND s.transport_mode='INTERNAL'
    ) THEN RAISE EXCEPTION 'Project cost approval must match the booked delivery'; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER immutable_project_fleet_cost BEFORE UPDATE OR DELETE ON project_fleet_cost_approvals
    FOR EACH ROW EXECUTE FUNCTION preserve_project_fleet_cost();
