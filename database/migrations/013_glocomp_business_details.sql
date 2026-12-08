-- 010 is reserved for POD; 012 belongs to the separate driver-integration branch.
-- Non-personal reference data from Delivery flow _Driver detail, Zoning.xlsx.
CREATE TABLE delivery_regions (
    name VARCHAR(100) PRIMARY KEY,
    delivery_zone VARCHAR(100) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO delivery_regions(name,delivery_zone) VALUES
('Johor','South'),('Kedah','North'),('Kelantan','East Coast'),('Melaka','South'),
('Negeri Sembilan','South'),('Pahang','East Coast'),('Penang','North'),('Perak','North'),
('Perlis','North'),('Sabah','East M''sia'),('Sarawak','East M''sia'),('Selangor','Local'),
('Terengganu','East Coast'),('Kuala Lumpur','Local'),('Putrajaya','Local'),('Labuan','East M''sia'),
('Cyberjaya','Local'),('International','International');

-- The workbook lists these localities without an explicit zone mapping.
CREATE TABLE delivery_localities (name VARCHAR(100) PRIMARY KEY);
INSERT INTO delivery_localities(name) VALUES
('Klang Valley'),('Subang Jaya'),('Rawang'),('Banting'),('Nilai'),('Kajang'),('Klang'),
('Petaling Jaya'),('Putrajaya'),('Cyberjaya'),('Sepang'),('Hulu Langat'),('Gombak'),('Shah Alam');

CREATE TABLE transport_services (
    code VARCHAR(60) PRIMARY KEY,
    category VARCHAR(100) NOT NULL,
    provider_name VARCHAR(150) NOT NULL,
    company_name VARCHAR(200),
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO transport_services(code,category,provider_name,company_name) VALUES
('LOCAL_LINECLEAR','Local transportation','LineClear',NULL),
('OWN','Local transportation','Own','Glocomp own transport'),
('COURIER_LINECLEAR','Local courier','LineClear',NULL),
('COURIER_NINJAVAN','Local courier','NinjaVan',NULL),
('INTL_FEDEX','International courier','FedEX','Federal Express Services (M) Sdn Bhd'),
('INTL_SF','International courier','SF Express','SF Global Express (M) Sdn Bhd'),
('INTL_UPS','International courier','UPS','United Parcel Services (M) Sdn Bhd'),
('AIR_WAL','Air freight forwarder','WAL Logistics','World Asia Logistics (M) Sdn Bhd'),
('AIR_EXPEDITORS','Air freight forwarder','Expeditors','Expeditors (M) Sdn Bhd'),
('AIR_LOGWIN','Air freight forwarder','Logwin','Logwin Logistics'),
('AIR_PROSPERITY','Air freight forwarder','Prosperity Reach','Prosperity Reach Supply Chain Management Sdn Bhd'),
('SEA_WAFN','Sea freight forwarder','WAFN','WORLD ASIA FREIGHT NETWORK SDN BHD');

ALTER TABLE app_users ADD COLUMN preferred_name VARCHAR(100);
ALTER TABLE vehicles ADD COLUMN capacity_confirmed BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE vehicles ADD COLUMN source_vehicle_description VARCHAR(100);
ALTER TABLE delivery_requests ADD COLUMN destination_region VARCHAR(100);
ALTER TABLE delivery_requests ADD COLUMN destination_country VARCHAR(100);
ALTER TABLE delivery_requests ADD COLUMN delivery_locality VARCHAR(100);
ALTER TABLE delivery_requests ADD COLUMN transport_service_code VARCHAR(60);
ALTER TABLE delivery_requests ADD COLUMN transport_service_snapshot JSONB;
ALTER TABLE delivery_requests ADD COLUMN packages JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(packages)='array');
