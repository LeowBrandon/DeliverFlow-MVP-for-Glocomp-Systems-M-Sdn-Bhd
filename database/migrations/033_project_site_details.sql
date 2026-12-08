-- Existing Project records remain readable; required fields apply to new intake/corrections.
ALTER TABLE delivery_requests ADD COLUMN project_details JSONB;
ALTER TABLE delivery_requests ADD CONSTRAINT project_details_object
 CHECK (project_details IS NULL OR (delivery_type='PROJECT' AND jsonb_typeof(project_details)='object'));
