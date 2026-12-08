-- 006 is reserved for the driver/POD teammate. Existing schedules remain valid.
CREATE TABLE delivery_trips (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    vehicle_id BIGINT NOT NULL REFERENCES vehicles(id),
    driver_id BIGINT NOT NULL REFERENCES app_users(id),
    delivery_zone VARCHAR(100) NOT NULL CHECK (length(trim(delivery_zone)) > 0),
    scheduled_start TIMESTAMPTZ NOT NULL,
    scheduled_end TIMESTAMPTZ NOT NULL CHECK (scheduled_end > scheduled_start),
    max_stops INTEGER NOT NULL CHECK (max_stops BETWEEN 1 AND 1000),
    status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CANCELLED')),
    created_by BIGINT NOT NULL REFERENCES app_users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE delivery_schedules ADD COLUMN trip_id BIGINT REFERENCES delivery_trips(id);
CREATE INDEX schedule_trip ON delivery_schedules(trip_id);
CREATE INDEX trip_window ON delivery_trips(scheduled_start, scheduled_end) WHERE status='OPEN';
