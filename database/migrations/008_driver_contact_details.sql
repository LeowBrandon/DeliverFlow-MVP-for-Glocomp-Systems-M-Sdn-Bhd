-- Separate contact storage preserves app_users and the reserved driver/POD migration 006.
CREATE TABLE driver_contact_details (
    driver_user_id BIGINT PRIMARY KEY REFERENCES app_users(id),
    phone_number VARCHAR(16) NOT NULL CHECK (phone_number ~ '^\+[1-9][0-9]{7,14}$'),
    updated_by BIGINT NOT NULL REFERENCES app_users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
