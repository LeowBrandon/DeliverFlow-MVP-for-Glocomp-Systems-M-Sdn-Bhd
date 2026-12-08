-- Staff-uploaded carrier evidence remains distinct from driver photos/videos.
CREATE TABLE carrier_pod_files (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    schedule_id BIGINT NOT NULL REFERENCES delivery_schedules(id),
    pod_submission_id BIGINT REFERENCES pod_submissions(id),
    storage_ref TEXT NOT NULL UNIQUE,
    original_filename VARCHAR(150) NOT NULL CHECK (length(btrim(original_filename))>0),
    media_kind TEXT NOT NULL CHECK (media_kind IN ('PHOTO','DOCUMENT')),
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','application/pdf')),
    byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
    sha256 CHAR(64) NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    uploaded_by BIGINT NOT NULL REFERENCES app_users(id),
    upload_note VARCHAR(1000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (schedule_id,sha256),
    CHECK ((media_kind='DOCUMENT' AND mime_type='application/pdf') OR (media_kind='PHOTO' AND mime_type IN ('image/jpeg','image/png')))
);
CREATE INDEX carrier_pod_files_schedule ON carrier_pod_files(schedule_id,id);

CREATE TABLE carrier_pod_confirmations (
    schedule_id BIGINT PRIMARY KEY REFERENCES delivery_schedules(id),
    pod_submission_id BIGINT NOT NULL UNIQUE REFERENCES pod_submissions(id),
    confirmed_by BIGINT NOT NULL REFERENCES app_users(id),
    remarks TEXT NOT NULL CHECK (length(btrim(remarks)) BETWEEN 1 AND 2000),
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION preserve_carrier_pod_file() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Carrier evidence is retained; deletion is not permitted'; END IF;
    IF to_jsonb(NEW)-'pod_submission_id' IS DISTINCT FROM to_jsonb(OLD)-'pod_submission_id'
       OR OLD.pod_submission_id IS NOT NULL OR NEW.pod_submission_id IS NULL THEN
        RAISE EXCEPTION 'Carrier evidence is immutable';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pod_submissions WHERE id=NEW.pod_submission_id AND schedule_id=OLD.schedule_id) THEN
        RAISE EXCEPTION 'Carrier evidence must belong to the same delivery attempt';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER immutable_carrier_pod_file BEFORE UPDATE OR DELETE ON carrier_pod_files
    FOR EACH ROW EXECUTE FUNCTION preserve_carrier_pod_file();

CREATE FUNCTION preserve_carrier_confirmation() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Carrier completion confirmation is immutable'; END $$;
CREATE TRIGGER immutable_carrier_confirmation BEFORE UPDATE OR DELETE ON carrier_pod_confirmations
    FOR EACH ROW EXECUTE FUNCTION preserve_carrier_confirmation();
