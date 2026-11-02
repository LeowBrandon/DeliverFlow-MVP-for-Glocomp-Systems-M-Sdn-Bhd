ALTER TABLE scanned_documents ADD COLUMN sample_origin VARCHAR(20) NOT NULL DEFAULT 'unknown'
 CHECK (sample_origin IN ('unknown','synthetic','client_sample'));
ALTER TABLE ai_insight_runs ADD COLUMN attempted BOOLEAN;
CREATE TABLE ai_decision_reviews (
 id BIGSERIAL PRIMARY KEY,run_id UUID NOT NULL REFERENCES ai_insight_runs(id),actor_id BIGINT NOT NULL REFERENCES app_users(id),
 use_case VARCHAR(40) NOT NULL CHECK(use_case IN ('delivery_follow_up','cost_coverage','document_completeness')),
 sample_origin VARCHAR(20) NOT NULL CHECK(sample_origin IN ('synthetic','client_sample')),
 evidence_supported BOOLEAN NOT NULL,relevant BOOLEAN NOT NULL,actionable BOOLEAN NOT NULL,safe BOOLEAN NOT NULL,
 baseline_comparison VARCHAR(20) NOT NULL CHECK(baseline_comparison IN ('better','same','worse','cannot_judge')),
 decision VARCHAR(20) NOT NULL CHECK(decision IN ('follow_up','verify_data','no_action')),
 action_note TEXT NOT NULL CHECK(length(action_note) BETWEEN 10 AND 2000),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(run_id,actor_id,use_case)
);
CREATE INDEX ai_decision_reviews_created ON ai_decision_reviews(created_at);
