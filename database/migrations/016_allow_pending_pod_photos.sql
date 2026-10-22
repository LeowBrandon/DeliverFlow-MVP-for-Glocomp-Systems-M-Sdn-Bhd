-- DeliverFlow POD media
-- Migration 016
-- Media is uploaded during a driver session and only bound to the submission
-- when the attempt closes. The column must therefore accept NULL until then.

ALTER TABLE pod_photos ALTER COLUMN pod_submission_id DROP NOT NULL;
