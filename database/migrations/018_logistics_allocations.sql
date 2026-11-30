-- Additive allocation handoff. Applied migrations 001-017 remain unchanged.
ALTER TABLE delivery_schedules ADD COLUMN transport_mode VARCHAR(20) NOT NULL DEFAULT 'INTERNAL'
    CHECK (transport_mode IN ('INTERNAL','OUTSOURCED'));
ALTER TABLE delivery_schedules ADD COLUMN external_driver_name VARCHAR(150);
ALTER TABLE delivery_schedules ADD COLUMN external_driver_phone VARCHAR(20);
ALTER TABLE delivery_schedules ADD COLUMN provider_name VARCHAR(150);
ALTER TABLE delivery_schedules ADD COLUMN tracking_number VARCHAR(200);
ALTER TABLE delivery_schedules ADD CONSTRAINT external_schedule_resources CHECK (
    transport_mode <> 'OUTSOURCED' OR
    (vehicle_id IS NULL AND driver_id IS NULL AND trip_id IS NULL AND provider_name IS NOT NULL)
);

CREATE TABLE logistics_allocations (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
    approval_instance_id BIGINT NOT NULL REFERENCES delivery_approval_instances(id),
    status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED')),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    details JSONB NOT NULL CHECK (jsonb_typeof(details)='object'),
    schedule_id BIGINT UNIQUE REFERENCES delivery_schedules(id),
    updated_by BIGINT NOT NULL REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((status='CONFIRMED') = (schedule_id IS NOT NULL))
);
CREATE UNIQUE INDEX one_allocation_draft_per_request ON logistics_allocations(delivery_request_id) WHERE status='DRAFT';
CREATE INDEX allocation_request_history ON logistics_allocations(delivery_request_id,id);

-- No raw POD secret or message URL is stored here. A generated URL is returned once.
-- This is a UAT simulation receipt, never a claim of an actual WhatsApp delivery.
CREATE TABLE driver_notification_previews (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    schedule_id BIGINT NOT NULL REFERENCES delivery_schedules(id),
    pod_link_id BIGINT NOT NULL REFERENCES pod_links(id),
    recipient_phone VARCHAR(20) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'UAT_SIMULATED' CHECK (status='UAT_SIMULATED'),
    created_by BIGINT NOT NULL REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
