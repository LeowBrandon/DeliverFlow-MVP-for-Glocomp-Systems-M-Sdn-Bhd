-- The person who actually received the delivery, and how to reach them.
-- Separate from delivery_requests.customer_contact_phone: this records who took
-- the parcel on the day, which is often not the pre-booked contact.

ALTER TABLE pod_submissions ADD COLUMN IF NOT EXISTS recipient_phone VARCHAR(16)
    CHECK (recipient_phone IS NULL OR recipient_phone ~ '^\+[1-9][0-9]{7,14}$');

-- A completed delivery must name who received it and give a reachable number.
-- A failed attempt has no recipient, so both stay null there.
ALTER TABLE pod_submissions ADD CONSTRAINT pod_submissions_recipient_on_complete
    CHECK (outcome <> 'COMPLETED' OR (recipient_name IS NOT NULL AND recipient_phone IS NOT NULL));
