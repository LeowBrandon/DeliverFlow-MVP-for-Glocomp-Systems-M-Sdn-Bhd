-- Legacy requests remain NULL; never invent order numbers for existing records.
ALTER TABLE delivery_requests ADD COLUMN so_number VARCHAR(100)
    CHECK (so_number IS NULL OR (so_number=btrim(so_number) AND length(so_number)>0));
ALTER TABLE delivery_requests ADD COLUMN po_number VARCHAR(100)
    CHECK (po_number IS NULL OR (po_number=btrim(po_number) AND length(po_number)>0));
CREATE INDEX requests_so_number_search ON delivery_requests(lower(so_number));
CREATE INDEX requests_po_number_search ON delivery_requests(lower(po_number));

ALTER TABLE pod_submissions ADD COLUMN order_snapshot JSONB
    CHECK (order_snapshot IS NULL OR jsonb_typeof(order_snapshot)='object');
CREATE FUNCTION preserve_pod_order_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.order_snapshot IS DISTINCT FROM OLD.order_snapshot THEN
        RAISE EXCEPTION 'POD order snapshot is immutable';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER immutable_pod_order_snapshot BEFORE UPDATE ON pod_submissions
    FOR EACH ROW EXECUTE FUNCTION preserve_pod_order_snapshot();

-- In-app notifications only. No external email / WhatsApp delivery is implied.
CREATE TABLE completion_notifications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    recipient_id BIGINT NOT NULL REFERENCES app_users(id),
    delivery_request_id BIGINT NOT NULL REFERENCES delivery_requests(id),
    pod_submission_id BIGINT NOT NULL UNIQUE REFERENCES pod_submissions(id),
    order_snapshot JSONB NOT NULL CHECK (jsonb_typeof(order_snapshot)='object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX completion_notification_recipient ON completion_notifications(recipient_id,id);
CREATE TRIGGER immutable_notification_order_snapshot BEFORE UPDATE ON completion_notifications
    FOR EACH ROW EXECUTE FUNCTION preserve_pod_order_snapshot();
