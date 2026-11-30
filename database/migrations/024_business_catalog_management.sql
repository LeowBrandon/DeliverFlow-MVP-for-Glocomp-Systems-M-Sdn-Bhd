-- A renamed region moves its suggestion mappings only, never request history.
ALTER TABLE delivery_localities DROP CONSTRAINT delivery_localities_destination_region_fkey;
ALTER TABLE delivery_localities ADD CONSTRAINT delivery_localities_destination_region_fkey
  FOREIGN KEY(destination_region) REFERENCES delivery_regions(name) ON UPDATE CASCADE;
CREATE UNIQUE INDEX delivery_regions_normalized_name ON delivery_regions(lower(btrim(name)));
CREATE UNIQUE INDEX transport_services_normalized_provider ON transport_services
  (lower(btrim(category)),lower(btrim(provider_name)));

-- Keep the country requirement when the International display name is edited.
ALTER TABLE delivery_regions ADD COLUMN requires_country BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE delivery_regions SET requires_country=TRUE WHERE name='International';
