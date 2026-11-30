-- DeliverFlow Driver POD Schema
-- Migration 006

-- 1. Driver Contact Details
-- One row per driver. app_users already holds identity and role.
CREATE TABLE IF NOT EXISTS driver_contacts (
    driver_id BIGINT PRIMARY KEY
        REFERENCES app_users(id),

    phone_country_code VARCHAR(5) NOT NULL,
    phone_number VARCHAR(20) NOT NULL,

    updated_by BIGINT REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT valid_phone_country_code CHECK (
        phone_country_code ~ '^\+[0-9]{1,4}$'
    ),
    CONSTRAINT valid_phone_number CHECK (
        phone_number ~ '^[0-9]{6,20}$'
    )
);

-- 2. Proof of Delivery Links
-- Single use and scoped to one schedule. Only the hash of the secret is
-- stored; the raw value exists in the message sent to the driver.
CREATE TABLE IF NOT EXISTS pod_links (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    schedule_id BIGINT NOT NULL
        REFERENCES delivery_schedules(id),

    token_hash VARCHAR(64) NOT NULL UNIQUE,

    expires_at TIMESTAMPTZ NOT NULL,

    -- Set when the driver submits, whether the attempt succeeded or failed.
    used_at TIMESTAMPTZ,
    -- Set by staff when the attempt is closed or the schedule reassigned.
    revoked_at TIMESTAMPTZ,

    created_by BIGINT REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT link_used_or_revoked CHECK (
        used_at IS NULL OR revoked_at IS NULL
    )
);

-- 3. POD Submissions
-- One row per closed attempt. A failed attempt is preserved here rather
-- than deleting or overwriting the schedule row.
CREATE TABLE IF NOT EXISTS pod_submissions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    schedule_id BIGINT NOT NULL
        REFERENCES delivery_schedules(id),

    pod_link_id BIGINT REFERENCES pod_links(id),

    driver_id BIGINT REFERENCES app_users(id),

    outcome VARCHAR(20) NOT NULL CHECK (
        outcome IN ('COMPLETED', 'CANCELLED')
    ),

    -- Supporting evidence, captured only when the driver grants permission.
    latitude NUMERIC(9,6) CHECK (latitude BETWEEN -90 AND 90),
    longitude NUMERIC(9,6) CHECK (longitude BETWEEN -180 AND 180),
    gps_accuracy_m NUMERIC(8,2) CHECK (gps_accuracy_m >= 0),
    gps_captured_at TIMESTAMPTZ,

    recipient_name VARCHAR(150),
    notes TEXT,

    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()

);

-- 4. POD Media References
-- Storage locations only. Bytes are held by the approved private storage
-- service, which is still to be confirmed.
CREATE TABLE IF NOT EXISTS pod_photos (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    pod_submission_id BIGINT NOT NULL
        REFERENCES pod_submissions(id),

    storage_ref TEXT NOT NULL,
    mime_type VARCHAR(100) NOT NULL,
    byte_size BIGINT CHECK (byte_size >= 0),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Failed Delivery Reasons
-- Staff-editable lookup so the driver page offers consistent choices.
CREATE TABLE IF NOT EXISTS delivery_failure_reasons (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    code VARCHAR(40) NOT NULL UNIQUE,
    label VARCHAR(150) NOT NULL,
    requires_remarks BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INT NOT NULL DEFAULT 0
);

-- 6. Failed Attempt Detail
-- A failed submission must carry a reason from the lookup above.
CREATE TABLE IF NOT EXISTS pod_failure_records (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    pod_submission_id BIGINT NOT NULL UNIQUE
        REFERENCES pod_submissions(id),

    failure_reason_id BIGINT NOT NULL
        REFERENCES delivery_failure_reasons(id),

    remarks TEXT
);

-- Indexes for the queries the driver and staff screens use
CREATE INDEX IF NOT EXISTS idx_pod_links_schedule
    ON pod_links(schedule_id);

CREATE INDEX IF NOT EXISTS idx_pod_submissions_schedule
    ON pod_submissions(schedule_id);

CREATE INDEX IF NOT EXISTS idx_pod_submissions_driver
    ON pod_submissions(driver_id);

CREATE INDEX IF NOT EXISTS idx_pod_photos_submission
    ON pod_photos(pod_submission_id);

-- Only one live link per schedule: at most one row that is unused, unrevoked.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pod_links_live_per_schedule
    ON pod_links(schedule_id)
    WHERE used_at IS NULL AND revoked_at IS NULL;

-- Default reasons for the driver page
INSERT INTO delivery_failure_reasons (code, label, requires_remarks, sort_order) VALUES
    ('CUSTOMER_UNAVAILABLE', 'Customer not available at the address', FALSE, 1),
    ('WRONG_ADDRESS', 'Address is incorrect or cannot be found', TRUE, 2),
    ('CUSTOMER_REFUSED', 'Customer refused the delivery', TRUE, 3),
    ('ACCESS_DENIED', 'Site access denied or premises closed', FALSE, 4),
    ('VEHICLE_BREAKDOWN', 'Vehicle breakdown or accident', TRUE, 5),
    ('WEATHER', 'Weather or road conditions prevented delivery', FALSE, 6),
    ('OTHER', 'Other reason', TRUE, 7)
ON CONFLICT (code) DO NOTHING;
