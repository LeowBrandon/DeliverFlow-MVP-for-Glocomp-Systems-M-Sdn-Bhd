-- Staff contact only. Drivers continue using the canonical driver contact store.
-- Role changes copy the current contact to the destination store in one transaction.
ALTER TABLE app_users ADD COLUMN staff_phone_e164 VARCHAR(16)
    CHECK (staff_phone_e164 ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE app_users ADD CONSTRAINT driver_uses_driver_contact_store
    CHECK (role <> 'DRIVER' OR staff_phone_e164 IS NULL);
