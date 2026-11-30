ALTER TABLE request_status_notifications
    DROP CONSTRAINT request_status_notifications_event_type_check,
    ADD CONSTRAINT request_status_notifications_event_type_check
        CHECK(event_type IN ('REQUEST_APPROVED','REQUEST_REJECTED','COST_APPROVED','COST_REJECTED','DELIVERY_FAILED','DELIVERY_OVERDUE'));
CREATE INDEX request_status_notification_event ON request_status_notifications(event_key);
CREATE INDEX schedules_open_end ON delivery_schedules(scheduled_end,id)
    WHERE status IN ('PLANNED','IN_PROGRESS');
