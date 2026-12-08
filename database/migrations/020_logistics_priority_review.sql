-- Preserve historic decisions and values. New/corrected requests require review.
ALTER TABLE delivery_requests ADD COLUMN priority_review_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE delivery_requests ALTER COLUMN priority_review_required SET DEFAULT TRUE;
ALTER TABLE delivery_requests ADD COLUMN priority_reviewed_by BIGINT REFERENCES app_users(id);
ALTER TABLE delivery_requests ADD COLUMN priority_reviewed_at TIMESTAMPTZ;
