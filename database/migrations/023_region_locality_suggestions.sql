-- Preserve the workbook's unassigned suggestions; do not invent state mappings.
-- Stable IDs allow the same locality name in different states and safe renaming.
ALTER TABLE delivery_localities ADD COLUMN id BIGINT GENERATED ALWAYS AS IDENTITY;
ALTER TABLE delivery_localities ADD COLUMN destination_region VARCHAR(100) REFERENCES delivery_regions(name);
ALTER TABLE delivery_localities DROP CONSTRAINT delivery_localities_pkey;
ALTER TABLE delivery_localities ADD PRIMARY KEY (id);
CREATE UNIQUE INDEX delivery_locality_region_name ON delivery_localities
  (coalesce(destination_region,''),lower(btrim(name)));

-- Only an explicitly recorded request supplies a known locality/state pair.
INSERT INTO delivery_localities(name,destination_region)
SELECT DISTINCT ON (r.destination_region,lower(btrim(r.delivery_locality)))
  btrim(r.delivery_locality),r.destination_region
FROM delivery_requests r JOIN delivery_regions g ON g.name=r.destination_region
WHERE r.delivery_locality IS NOT NULL AND length(btrim(r.delivery_locality))>0
ORDER BY r.destination_region,lower(btrim(r.delivery_locality)),r.id
ON CONFLICT DO NOTHING;
