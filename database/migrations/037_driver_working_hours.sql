ALTER TABLE app_users ADD COLUMN driver_working_hours JSONB
    CHECK (driver_working_hours IS NULL OR
           (jsonb_typeof(driver_working_hours) = 'array' AND jsonb_array_length(driver_working_hours) <= 7));
