
-- DeliverFlow Core Database Schema
-- Migration 001

-- 1. Application Users
CREATE TABLE IF NOT EXISTS app_users (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    role VARCHAR(30) NOT NULL CHECK (
        role IN (
            'SALES',
            'PROCUREMENT',
            'PRODUCT',
            'LOGISTICS',
            'MANAGEMENT',
            'ADMIN',
            'DRIVER'
        )
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Vehicles
CREATE TABLE IF NOT EXISTS vehicles (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    plate_number VARCHAR(30) NOT NULL UNIQUE,
    vehicle_type VARCHAR(50) NOT NULL,
    max_load_kg NUMERIC(10,2) CHECK (max_load_kg > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- 3. Delivery Requests
CREATE TABLE IF NOT EXISTS delivery_requests (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    requested_by BIGINT NOT NULL
        REFERENCES app_users(id),

    customer_name VARCHAR(200) NOT NULL,
    delivery_address TEXT NOT NULL,

    delivery_type VARCHAR(20) NOT NULL CHECK (
        delivery_type IN ('NORMAL', 'PROJECT')
    ),

    requested_date DATE NOT NULL,

    preferred_run VARCHAR(20) CHECK (
        preferred_run IN ('MORNING', 'AFTERNOON')
    ),

    requirements TEXT,

    status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
        CHECK (status IN (
            'DRAFT',
            'PENDING',
            'APPROVED',
            'REJECTED',
            'CANCELLED'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT normal_run_required CHECK (
        delivery_type <> 'NORMAL'
        OR preferred_run IS NOT NULL
    )
);

-- 4. Delivery Schedules
CREATE TABLE IF NOT EXISTS delivery_schedules (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    delivery_request_id BIGINT NOT NULL
        REFERENCES delivery_requests(id),

    vehicle_id BIGINT REFERENCES vehicles(id),

    driver_id BIGINT REFERENCES app_users(id),

    scheduled_start TIMESTAMPTZ NOT NULL,
    scheduled_end TIMESTAMPTZ NOT NULL,

    status VARCHAR(20) NOT NULL DEFAULT 'PLANNED'
        CHECK (status IN (
            'PLANNED',
            'IN_PROGRESS',
            'COMPLETED',
            'CANCELLED'
        )),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT valid_schedule_time CHECK (
        scheduled_end > scheduled_start
    )
);

-- Basic indexes for frequently used queries
CREATE INDEX IF NOT EXISTS idx_requests_user
    ON delivery_requests(requested_by);

CREATE INDEX IF NOT EXISTS idx_requests_date
    ON delivery_requests(requested_date);

CREATE INDEX IF NOT EXISTS idx_schedules_start
    ON delivery_schedules(scheduled_start);
