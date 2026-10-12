
-- DeliverFlow Migration 004
-- Approval Workflow Instances and Snapshots

-- 1. Approval instance for each delivery request
CREATE TABLE delivery_approval_instances (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    delivery_request_id BIGINT NOT NULL UNIQUE
        REFERENCES delivery_requests(id),

    source_workflow_id BIGINT NOT NULL
        REFERENCES approval_workflows(id),

    workflow_name_snapshot VARCHAR(150) NOT NULL,

    conditions_snapshot JSONB NOT NULL
        CHECK (jsonb_typeof(conditions_snapshot) = 'object'),

    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN (
            'PENDING',
            'APPROVED',
            'REJECTED',
            'CANCELLED'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

-- 2. Snapshot of the required approval steps
CREATE TABLE delivery_approval_instance_steps (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    approval_instance_id BIGINT NOT NULL
        REFERENCES delivery_approval_instances(id),

    step_order INTEGER NOT NULL
        CHECK (step_order > 0),

    approver_role VARCHAR(30) NOT NULL
        CHECK (approver_role IN (
            'LOGISTICS',
            'MANAGEMENT',
            'ADMIN'
        )),

    is_required BOOLEAN NOT NULL DEFAULT TRUE,

    status VARCHAR(20) NOT NULL DEFAULT 'WAITING'
        CHECK (status IN (
            'WAITING',
            'READY',
            'APPROVED',
            'REJECTED',
            'SKIPPED'
        )),

    UNIQUE (
        approval_instance_id,
        step_order,
        approver_role
    )
);

-- 3. Link approval decisions to snapshot steps
ALTER TABLE delivery_approval_records
ADD COLUMN approval_instance_step_id BIGINT
    REFERENCES delivery_approval_instance_steps(id);

-- Keep older decision records compatible
ALTER TABLE delivery_approval_records
ALTER COLUMN workflow_step_id DROP NOT NULL;

-- Each decision must reference exactly one step source
ALTER TABLE delivery_approval_records
ADD CONSTRAINT approval_record_step_source_check
CHECK (
    (approval_instance_step_id IS NULL)
    <> (workflow_step_id IS NULL)
);

-- 4. Indexes
CREATE INDEX idx_approval_instance_status
ON delivery_approval_instances(status);

CREATE INDEX idx_instance_steps_status
ON delivery_approval_instance_steps(
    approval_instance_id,
    status
);
