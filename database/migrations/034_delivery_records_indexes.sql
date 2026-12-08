-- Read-only record search keeps historical attempts, including cancellations.
CREATE INDEX delivery_schedule_request_history ON delivery_schedules(delivery_request_id,id DESC);
CREATE INDEX delivery_schedule_batch_history ON delivery_schedules(batch_id,id DESC) WHERE batch_id IS NOT NULL;
CREATE INDEX delivery_pod_attempt_history ON pod_submissions(schedule_id,id DESC);
