
-- DeliverFlow Demo Approval Rules
-- For local development and testing only

INSERT INTO approval_workflows
(name, description, conditions, priority, is_active)
VALUES
(
    'Demo Project Delivery',
    'Project delivery requires two approval levels',
    '{"delivery_type": "PROJECT"}',
    10,
    TRUE
),
(
    'Demo Normal High Cost',
    'Normal delivery costing RM500 or above',
    '{"delivery_type": "NORMAL", "cost_gte": 500}',
    20,
    TRUE
),
(
    'Demo Normal Low Cost',
    'Normal delivery costing below RM500',
    '{"delivery_type": "NORMAL", "cost_lt": 500}',
    30,
    TRUE
)
ON CONFLICT (name) DO UPDATE SET
    description = EXCLUDED.description,
    conditions = EXCLUDED.conditions,
    priority = EXCLUDED.priority,
    is_active = EXCLUDED.is_active,
    updated_at = NOW();

-- Approval Steps

INSERT INTO approval_workflow_steps
(workflow_id, step_order, approver_role, is_required)
SELECT
    w.id,
    s.step_order,
    s.approver_role,
    TRUE
FROM (
    VALUES
    ('Demo Project Delivery', 1, 'LOGISTICS'),
    ('Demo Project Delivery', 2, 'MANAGEMENT'),
    ('Demo Normal High Cost', 1, 'LOGISTICS'),
    ('Demo Normal High Cost', 2, 'MANAGEMENT'),
    ('Demo Normal Low Cost', 1, 'LOGISTICS')
) AS s(workflow_name, step_order, approver_role)
JOIN approval_workflows w
    ON w.name = s.workflow_name
ON CONFLICT (workflow_id, step_order, approver_role)
DO NOTHING;
