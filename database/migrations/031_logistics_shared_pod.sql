-- Logistics reuses the existing driver media and submission records.
-- Keep migration 030 intact; its separate PDF evidence API is superseded.
ALTER TABLE pod_photos ADD COLUMN uploaded_by BIGINT REFERENCES app_users(id);
ALTER TABLE carrier_pod_confirmations ALTER COLUMN remarks DROP NOT NULL;
ALTER TABLE carrier_pod_confirmations DROP CONSTRAINT carrier_pod_confirmations_remarks_check;
ALTER TABLE carrier_pod_confirmations ADD CONSTRAINT carrier_pod_confirmation_note
 CHECK (remarks IS NULL OR length(btrim(remarks)) BETWEEN 1 AND 2000);
COMMENT ON TABLE carrier_pod_confirmations IS 'Immutable Logistics attribution for a shared POD submission, including a failed attempt; outcome is recorded in pod_submissions.';
