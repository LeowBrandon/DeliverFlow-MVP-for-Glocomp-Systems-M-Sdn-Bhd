// 012 makes driver_contacts authoritative. The fallback supports checkouts that
// have only applied 008; after 012, never read or write the historical archive.
// Do not cache this choice: migrations can run while the API process is alive.
export async function driverContactStore(db) {
  const canonical = (await db.query(`SELECT 1 FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='driver_contacts' AND column_name='phone_e164'`)).rowCount > 0;
  return canonical
    ? {table: 'driver_contacts', driver: 'driver_id', phone: 'phone_e164'}
    : {table: 'driver_contact_details', driver: 'driver_user_id', phone: 'phone_number'};
}

export async function readDriverPhone(db, driverId) {
  const store = await driverContactStore(db);
  return (await db.query(`SELECT ${store.phone} AS phone_number FROM ${store.table} WHERE ${store.driver}=$1`, [driverId])).rows[0]?.phone_number ?? null;
}

export async function saveDriverPhone(db, driverId, phone, actorId) {
  const store = await driverContactStore(db);
  // Identifiers come only from the two fixed descriptors above, never a client.
  await db.query(`INSERT INTO ${store.table}(${store.driver},${store.phone},updated_by) VALUES($1,$2,$3)
    ON CONFLICT(${store.driver}) DO UPDATE SET ${store.phone}=EXCLUDED.${store.phone},updated_by=EXCLUDED.updated_by,updated_at=NOW()`, [driverId, phone, actorId]);
}
