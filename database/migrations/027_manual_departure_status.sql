-- Human-published Sales guidance. This never reserves or bypasses resources.
CREATE TABLE departure_status_publications (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    departure_date DATE NOT NULL,
    departure_run TEXT NOT NULL CHECK (departure_run IN ('MORNING','AFTERNOON')),
    delivery_zone TEXT NOT NULL CHECK (delivery_zone=btrim(delivery_zone) AND length(delivery_zone) BETWEEN 1 AND 100),
    zone_key TEXT GENERATED ALWAYS AS (lower(btrim(delivery_zone))) STORED,
    status TEXT NOT NULL CHECK (status IN ('AVAILABLE','LIMITED','FULL','UNAVAILABLE','NOT_PLANNED')),
    note TEXT NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
    plan_signature CHAR(64) NOT NULL CHECK (plan_signature ~ '^[a-f0-9]{64}$'),
    published_by BIGINT NOT NULL REFERENCES app_users(id),
    published_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (departure_date,departure_run,zone_key)
);
