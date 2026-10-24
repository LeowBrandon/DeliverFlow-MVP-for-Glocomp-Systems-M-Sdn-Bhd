-- Immutable requester-facing amendment snapshots; no external messaging.
CREATE TABLE request_amendment_notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipient_id BIGINT NOT NULL REFERENCES app_users(id),
    delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
    actor_id BIGINT NOT NULL REFERENCES app_users(id),
    actor_name VARCHAR(150) NOT NULL,
    actor_role VARCHAR(30) NOT NULL,
    amendment_type VARCHAR(30) NOT NULL CHECK (amendment_type IN ('REQUEST','PACKAGING','PRIORITY')),
    reason TEXT NOT NULL,
    order_snapshot JSONB NOT NULL CHECK (jsonb_typeof(order_snapshot)='object'),
    changes JSONB NOT NULL CHECK (jsonb_typeof(changes)='array' AND jsonb_array_length(changes)>0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX amendment_notification_recipient ON request_amendment_notifications(recipient_id,id DESC);
CREATE FUNCTION preserve_request_amendment_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Request amendment notifications are immutable';
END;
$$;
CREATE TRIGGER immutable_request_amendment_notification BEFORE UPDATE OR DELETE ON request_amendment_notifications
    FOR EACH ROW EXECUTE FUNCTION preserve_request_amendment_notification();
