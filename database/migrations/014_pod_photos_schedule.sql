-- DeliverFlow POD Media
-- Migration 014
-- Media uploaded during a driver session is attached to its schedule first,
-- then bound to the submission when the attempt closes.

ALTER TABLE pod_photos ADD COLUMN IF NOT EXISTS schedule_id BIGINT REFERENCES delivery_schedules(id);

ALTER TABLE pod_photos ADD COLUMN IF NOT EXISTS media_kind VARCHAR(10) NOT NULL DEFAULT 'PHOTO'
    CHECK (media_kind IN ('PHOTO', 'VIDEO'));

ALTER TABLE pod_photos ADD COLUMN IF NOT EXISTS duration_seconds NUMERIC(8,2)
    CHECK (duration_seconds IS NULL OR duration_seconds > 0);

CREATE INDEX IF NOT EXISTS idx_pod_photos_schedule ON pod_photos(schedule_id);
