CREATE TABLE delivery_request_imports (
    id UUID PRIMARY KEY,
    actor_id BIGINT NOT NULL REFERENCES app_users(id),
    filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 150),
    file_sha256 CHAR(64) NOT NULL,
    config_signature CHAR(64) NOT NULL,
    preview_rows JSONB NOT NULL CHECK (jsonb_typeof(preview_rows)='array' AND jsonb_array_length(preview_rows) BETWEEN 1 AND 200),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    expires_at TIMESTAMPTZ NOT NULL,
    confirmed_at TIMESTAMPTZ,
    receipt JSONB,
    CHECK (expires_at>created_at),
    CHECK ((confirmed_at IS NULL AND receipt IS NULL) OR (confirmed_at IS NOT NULL AND jsonb_typeof(receipt)='array'))
);
CREATE INDEX request_imports_owner ON delivery_request_imports(actor_id,created_at DESC);

CREATE TABLE delivery_request_import_rows (
    batch_id UUID NOT NULL REFERENCES delivery_request_imports(id),
    actor_id BIGINT NOT NULL REFERENCES app_users(id),
    import_reference TEXT NOT NULL CHECK (length(btrim(import_reference)) BETWEEN 1 AND 100),
    reference_key TEXT GENERATED ALWAYS AS (lower(btrim(import_reference))) STORED,
    source_row INTEGER NOT NULL CHECK (source_row BETWEEN 2 AND 201),
    request_id BIGINT NOT NULL UNIQUE REFERENCES delivery_requests(id),
    PRIMARY KEY (batch_id,source_row),
    UNIQUE (actor_id,reference_key)
);
