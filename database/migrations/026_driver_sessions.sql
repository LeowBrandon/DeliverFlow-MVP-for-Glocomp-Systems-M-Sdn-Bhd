-- Driver account login (UAT).
-- A login link is single-use and expires after 15 minutes. Opening it starts a 12-hour session.
-- Only hashes are stored, the same way as api_access_tokens and pod_links.

CREATE TABLE IF NOT EXISTS driver_login_links (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id),
    token_hash CHAR(64) NOT NULL UNIQUE,
    created_by BIGINT NOT NULL REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS driver_login_links_driver_idx ON driver_login_links(driver_id);

CREATE TABLE IF NOT EXISTS driver_sessions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    driver_id BIGINT NOT NULL REFERENCES app_users(id),
    token_hash CHAR(64) NOT NULL UNIQUE,
    login_link_id BIGINT REFERENCES driver_login_links(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    revoked_by BIGINT REFERENCES app_users(id),
    CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS driver_sessions_live_idx ON driver_sessions(driver_id) WHERE revoked_at IS NULL;
