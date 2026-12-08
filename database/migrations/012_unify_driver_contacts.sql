-- 006 and 008 are already applied in different developers' databases. Preserve both.
-- driver_contacts becomes the authoritative store; 008 is retained as a read-only archive.
ALTER TABLE driver_contacts ADD COLUMN phone_e164 VARCHAR(16)
    CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE driver_contacts ALTER COLUMN phone_country_code DROP NOT NULL;
ALTER TABLE driver_contacts ALTER COLUMN phone_number DROP NOT NULL;
UPDATE driver_contacts SET phone_e164=phone_country_code || phone_number;

DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM driver_contacts c JOIN driver_contact_details d ON d.driver_user_id=c.driver_id
        WHERE c.phone_e164 IS DISTINCT FROM d.phone_number
    ) THEN
        RAISE EXCEPTION 'Conflicting driver phone numbers in 006/008: review and reconcile before retrying 012';
    END IF;
END $$;

INSERT INTO driver_contacts(driver_id,phone_e164,updated_by,updated_at)
    SELECT driver_user_id,phone_number,updated_by,updated_at FROM driver_contact_details
    ON CONFLICT(driver_id) DO NOTHING;
ALTER TABLE driver_contacts ALTER COLUMN phone_e164 SET NOT NULL;

-- Accept either legacy country-code + local-number writes or new full-number writes.
-- Never leave the two representations disagreeing after an update.
CREATE FUNCTION normalize_driver_contact_phone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.phone_e164 IS NULL THEN
            NEW.phone_e164 := NEW.phone_country_code || NEW.phone_number;
        ELSIF NEW.phone_country_code IS NOT NULL OR NEW.phone_number IS NOT NULL THEN
            IF NEW.phone_e164 IS DISTINCT FROM (NEW.phone_country_code || NEW.phone_number) THEN
                RAISE EXCEPTION 'Conflicting phone representations';
            END IF;
        END IF;
    ELSIF NEW.phone_e164 IS DISTINCT FROM OLD.phone_e164 THEN
        IF NEW.phone_e164 IS DISTINCT FROM (NEW.phone_country_code || NEW.phone_number) THEN
            NEW.phone_country_code := NULL;
            NEW.phone_number := NULL;
        END IF;
    ELSIF NEW.phone_country_code IS DISTINCT FROM OLD.phone_country_code OR NEW.phone_number IS DISTINCT FROM OLD.phone_number THEN
        NEW.phone_e164 := NEW.phone_country_code || NEW.phone_number;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER normalize_driver_contact_phone BEFORE INSERT OR UPDATE ON driver_contacts
    FOR EACH ROW EXECUTE FUNCTION normalize_driver_contact_phone();

CREATE FUNCTION preserve_driver_contact_archive() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'driver_contact_details is a historical archive; write to driver_contacts';
END $$;
CREATE TRIGGER preserve_driver_contact_archive BEFORE INSERT OR UPDATE OR DELETE ON driver_contact_details
    FOR EACH ROW EXECUTE FUNCTION preserve_driver_contact_archive();
