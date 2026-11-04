CREATE TABLE request_status_notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipient_id BIGINT NOT NULL REFERENCES app_users(id),
    delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
    event_key TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK(event_type IN ('REQUEST_APPROVED','REQUEST_REJECTED','COST_APPROVED','COST_REJECTED','DELIVERY_FAILED')),
    order_snapshot JSONB NOT NULL CHECK(jsonb_typeof(order_snapshot)='object'),
    details JSONB NOT NULL CHECK(jsonb_typeof(details)='object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(recipient_id,event_key)
);
CREATE INDEX request_status_notification_recipient ON request_status_notifications(recipient_id,id DESC);
CREATE FUNCTION preserve_request_status_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Request status notifications are immutable';
END;
$$;
CREATE TRIGGER immutable_request_status_notification BEFORE UPDATE OR DELETE ON request_status_notifications
    FOR EACH ROW EXECUTE FUNCTION preserve_request_status_notification();
