ALTER TABLE ai_insight_runs ADD COLUMN model_revision VARCHAR(200);
ALTER TABLE ai_insight_runs ADD COLUMN evaluation_only BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE ai_insight_runs ADD COLUMN feedback_reason VARCHAR(40);
ALTER TABLE ai_insight_runs ADD COLUMN feedback_comment TEXT CHECK (length(feedback_comment)<=2000);
ALTER TABLE ai_insight_runs ADD COLUMN review_status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (review_status IN ('open','reviewed','resolved'));
ALTER TABLE ai_insight_runs ADD COLUMN review_note TEXT CHECK (length(review_note)<=2000);
ALTER TABLE ai_insight_runs ADD COLUMN reviewed_by BIGINT REFERENCES app_users(id);
ALTER TABLE ai_insight_runs ADD COLUMN reviewed_at TIMESTAMPTZ;
CREATE TABLE ai_feedback_events (
 id BIGSERIAL PRIMARY KEY,run_id UUID NOT NULL REFERENCES ai_insight_runs(id),actor_id BIGINT NOT NULL REFERENCES app_users(id),
 event_type VARCHAR(20) NOT NULL CHECK(event_type IN ('feedback','review')),details JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE scanned_documents (
 id UUID PRIMARY KEY,uploaded_by BIGINT NOT NULL REFERENCES app_users(id),file_name VARCHAR(180) NOT NULL,
 mime_type VARCHAR(30) NOT NULL,sha256 CHAR(64) NOT NULL,document_type VARCHAR(2) NOT NULL CHECK(document_type IN ('DO','SO','PO')),
 status VARCHAR(20) NOT NULL CHECK(status IN ('processing','extracted','failed','reviewed')),
 extraction JSONB,error_message VARCHAR(300),reviewed_fields JSONB,selected_model VARCHAR(40),
 reviewed_by BIGINT REFERENCES app_users(id),reviewed_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 CHECK((status='reviewed')=(reviewed_fields IS NOT NULL))
);
CREATE INDEX scanned_documents_owner_created ON scanned_documents(uploaded_by,created_at DESC);
CREATE TABLE scanned_document_reviews (
 id BIGSERIAL PRIMARY KEY,document_id UUID NOT NULL REFERENCES scanned_documents(id),actor_id BIGINT NOT NULL REFERENCES app_users(id),
 fields JSONB NOT NULL,selected_model VARCHAR(40) NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
