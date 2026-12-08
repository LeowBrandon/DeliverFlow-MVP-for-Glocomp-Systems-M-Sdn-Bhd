
-- DeliverFlow Migration 003
-- Additional Delivery Request Fields

ALTER TABLE delivery_requests

ADD COLUMN IF NOT EXISTS estimated_cost_rm
NUMERIC(12,2)
CHECK (estimated_cost_rm >= 0),

ADD COLUMN IF NOT EXISTS shipment_size
VARCHAR(20)
CHECK (shipment_size IN ('SMALL', 'MEDIUM', 'LARGE')),

ADD COLUMN IF NOT EXISTS shipment_weight_kg
NUMERIC(10,2)
CHECK (shipment_weight_kg > 0),

ADD COLUMN IF NOT EXISTS priority
VARCHAR(20) NOT NULL DEFAULT 'NORMAL'
CHECK (priority IN ('LOW', 'NORMAL', 'HIGH')),

ADD COLUMN IF NOT EXISTS urgency
VARCHAR(20) NOT NULL DEFAULT 'NORMAL'
CHECK (urgency IN ('NORMAL', 'URGENT')),

ADD COLUMN IF NOT EXISTS delivery_zone
VARCHAR(100),

ADD COLUMN IF NOT EXISTS requested_vehicle_type
VARCHAR(50),

ADD COLUMN IF NOT EXISTS customer_contact_name
VARCHAR(150),

ADD COLUMN IF NOT EXISTS customer_contact_phone
VARCHAR(30);
