ALTER TABLE request_amendment_notifications
    DROP CONSTRAINT request_amendment_notifications_amendment_type_check,
    ADD CONSTRAINT request_amendment_notifications_amendment_type_check
        CHECK (amendment_type IN ('REQUEST','PACKAGING','PRIORITY','VEHICLE_BREAKDOWN'));
