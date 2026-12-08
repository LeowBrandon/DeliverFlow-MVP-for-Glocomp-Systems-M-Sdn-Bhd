# Driver registration

Logistics, Management and Admin can open **Resources → Add a driver**, enter the driver's
full name, email and phone number, and save. The active driver list refreshes immediately and shows the phone.
The new driver is available in the trip-planning and scheduling driver selectors
when those screens are opened/refreshed.

Logistics/Management/Admin can also edit driver details and deactivate/reactivate accounts
from Resources. See `resource-management.md` for booking checks, audit and access
token behavior. Inactive drivers remain visible to Logistics/Management/Admin.

`POST /api/config/drivers` accepts only `full_name` (1–150 characters), `email`
(valid address, maximum 255 characters), and required `phone_number`. Email is trimmed and lowercased. Existing
addresses, including those belonging to other roles, cannot be reused. The
server fixes the role to DRIVER and the active flag to true. Sales, Procurement,
Product and Driver roles cannot use this endpoint. No token or password
is generated. Driver access is still issued separately through the operator CLI
or the upcoming driver/POD authentication flow.

Creation and the `driver` configuration audit entry are saved in one transaction.
The audit records the Management/Admin actor and saved contact number.
Additive migration `008_driver_contact_details.sql` stores phone numbers separately
from `app_users` in `driver_contact_details`, keyed by `driver_user_id`. Existing
accounts show Phone not provided when they have no contact row. New registrations
require a phone number. Malaysian local numbers such as `012-3456789` are saved
as `+60123456789`. International numbers need `+` and a country code; spaces,
hyphens and parentheses are removed. This validates format, not ownership or
WhatsApp registration. Phone uniqueness is not assumed.

Coordinate this table with the driver/POD teammate before merge: reuse this
contact record for phone lookup rather than adding another table in 006. No
driver/POD code was changed. Migration 008 was applied locally after backup.

Verification on 18 October 2026: frontend build/lint and 9 frontend tests passed;
17 backend unit tests and 22 isolated integration scenarios passed (23 results
including their parent suite). New coverage checks role restrictions, forced
driver role, malformed inputs, duplicate emails, concurrent duplicate creation,
audit actor, phone normalization, missing/invalid phone rejection, legacy accounts
without contact data, and absence of automatic access tokens. Browser verification created
a synthetic driver as Management and confirmed it appeared immediately in Active
drivers. No real driver was added during testing.
