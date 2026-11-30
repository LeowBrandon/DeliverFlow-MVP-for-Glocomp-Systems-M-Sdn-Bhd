-- Migration 010 is reserved for the driver's POD additions.
CREATE TABLE delivery_availability_settings (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    limited_load_percent INTEGER NOT NULL DEFAULT 20 CHECK (limited_load_percent BETWEEN 0 AND 100),
    limited_stops INTEGER NOT NULL DEFAULT 1 CHECK (limited_stops BETWEEN 0 AND 1000),
    updated_by BIGINT REFERENCES app_users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO delivery_availability_settings(id) VALUES (TRUE);
