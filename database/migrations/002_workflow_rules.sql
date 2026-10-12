
-- DeliverFlow Migration 002
-- Configurable Approval Workflows and Business Policies

-- 1. Approval Workflow Configuration
CREATE TABLE IF NOT EXISTS approval_workflows (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name VARCHAR(150) NOT NULL UNIQUE,
    description TEXT,

    -- Conditions used to select the workflow
    conditions JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(conditions) = 'object'),

    priority INTEGER NOT NULL DEFAULT 100
        CHECK (priority >= 0),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Approval Steps
CREATE TABLE IF NOT EXISTS approval_workflow_steps (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    workflow_id BIGINT NOT NULL
        REFERENCES approval_workflows(id),

    step_order INTEGER NOT NULL
        CHECK (step_order > 0),

    approver_role VARCHAR(30) NOT NULL
        CHECK (approver_role IN (
            'LOGISTICS',
            'MANAGEMENT',
            'ADMIN'
        )),

    is_required BOOLEAN NOT NULL DEFAULT TRUE,

    UNIQUE (workflow_id, step_order, approver_role)
);

-- 3. Configurable Business Policies
CREATE TABLE IF NOT EXISTS business_policy_rules (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    rule_name VARCHAR(150) NOT NULL UNIQUE,
    description TEXT,

    conditions JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK (jsonb_typeof(conditions) = 'object'),

    actions JSONB NOT NULL
        CHECK (jsonb_typeof(actions) = 'object'),

    priority INTEGER NOT NULL DEFAULT 100
        CHECK (priority >= 0),

    is_active BOOLEAN NOT NULL DEFAULT TRUE,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Approval Decision History
CREATE TABLE IF NOT EXISTS delivery_approval_records (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    delivery_request_id BIGINT NOT NULL
        REFERENCES delivery_requests(id),

    workflow_step_id BIGINT NOT NULL
        REFERENCES approval_workflow_steps(id),

    decided_by BIGINT NOT NULL
        REFERENCES app_users(id),

    decision VARCHAR(20) NOT NULL
        CHECK (decision IN (
            'APPROVED',
            'REJECTED'
        )),

    remarks TEXT,

    decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_workflow_active
    ON approval_workflows(is_active, priority);

CREATE INDEX IF NOT EXISTS idx_policy_active
    ON business_policy_rules(is_active, priority);

CREATE INDEX IF NOT EXISTS idx_approval_request
    ON delivery_approval_records(delivery_request_id);
