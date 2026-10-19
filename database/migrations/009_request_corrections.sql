-- Preserve approval requirements/decisions for every submitted version.
ALTER TABLE delivery_approval_instances ADD COLUMN superseded_at TIMESTAMPTZ;
ALTER TABLE delivery_approval_instances ADD COLUMN request_snapshot JSONB;
UPDATE delivery_approval_instances a SET request_snapshot =
  (to_jsonb(r) - 'pricing_snapshot' - 'policy_snapshot') || jsonb_build_object('requester_role',u.role)
  FROM delivery_requests r JOIN app_users u ON u.id=r.requested_by WHERE r.id=a.delivery_request_id;
ALTER TABLE delivery_approval_instances DROP CONSTRAINT delivery_approval_instances_delivery_request_id_key;
CREATE UNIQUE INDEX one_current_approval_instance ON delivery_approval_instances(delivery_request_id)
  WHERE superseded_at IS NULL;
