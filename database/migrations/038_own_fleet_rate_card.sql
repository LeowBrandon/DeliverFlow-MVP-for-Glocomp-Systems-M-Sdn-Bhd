CREATE TABLE own_fleet_rate_cards (
    id INTEGER PRIMARY KEY CHECK (id=1),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
    card JSONB NOT NULL CHECK (jsonb_typeof(card)='object'),
    updated_by BIGINT REFERENCES app_users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO own_fleet_rate_cards(id,card) VALUES (1,'{
  "origin":"Subang",
  "currency":"MYR",
  "effective_from":"2026-11-04",
  "is_active":true,
  "additional_address_rm":"100.00",
  "attendant_rm":"100.00",
  "sst_percent":"6.00",
  "source":"Local Transporter Rate (3).xlsx",
  "destinations":[
    {"name":"Klang Valley","regions":["Selangor","Kuala Lumpur","Putrajaya","Cyberjaya"],"rates":{"1":"350.00","3":"550.00","7.5":"850.00"}},
    {"name":"Pahang","regions":["Pahang"],"rates":{"1":"1450.00","3":"1850.00","7.5":"2100.00"}},
    {"name":"Penang","regions":["Penang"],"rates":{"1":"1450.00","3":"1750.00","7.5":"2100.00"}},
    {"name":"Johor","regions":["Johor"],"rates":{"1":"1450.00","3":"1750.00","7.5":"2100.00"}},
    {"name":"Perak","regions":["Perak"],"rates":{"1":"910.00","3":"1200.00","7.5":"1550.00"}},
    {"name":"Negeri Sembilan","regions":["Negeri Sembilan"],"rates":{"1":"800.00","3":"1000.00","7.5":"1450.00"}},
    {"name":"Melaka","regions":["Melaka"],"rates":{"1":"910.00","3":"1100.00","7.5":"1550.00"}},
    {"name":"Kelantan","regions":["Kelantan"],"rates":{"1":"1550.00","3":"2100.00","7.5":"2600.00"}},
    {"name":"Kedah","regions":["Kedah"],"rates":{"1":"1450.00","3":"1750.00","7.5":"2100.00"}},
    {"name":"Perlis","regions":["Perlis"],"rates":{"1":"1550.00","3":"2100.00","7.5":"2600.00"}},
    {"name":"Terengganu","regions":["Terengganu"],"rates":{"1":"1550.00","3":"2100.00","7.5":"2600.00"}}
  ]
}');
