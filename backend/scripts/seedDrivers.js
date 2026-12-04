import pool from '../src/config/db.js';

// The three drivers from the client's spreadsheet.
// Emails are the ones Glocomp supplied; the driver app uses them to sign in.
const DRIVERS = [
  {full_name: 'Mohd Suhaidi Bin Ramali',                preferred_name: 'Suhaidi', email: 'suhaidi@glocomp.net',  country: '+60', number: '129694344'},
  {full_name: 'Che Wan Amran Bin Che Wan Abdul Latif',  preferred_name: 'Che Wan', email: 'amran@glocomp.net',    country: '+60', number: '132139742'},
  {full_name: 'Md Lymee Rasol',                          preferred_name: 'Lymee',   email: 'mdlymee@glocomp.net',  country: '+60', number: '122487154'},
];

for (const d of DRIVERS) {
  const { rows } = await pool.query(
    `INSERT INTO app_users(full_name, email, role, preferred_name, is_active)
     VALUES ($1,$2,'DRIVER',$3,TRUE)
     ON CONFLICT (email) DO UPDATE
       SET full_name=EXCLUDED.full_name, preferred_name=EXCLUDED.preferred_name, is_active=TRUE
     RETURNING id`,
    [d.full_name, d.email, d.preferred_name]);
  const id = rows[0].id;

  await pool.query(
    `INSERT INTO driver_contacts(driver_id, phone_country_code, phone_number, updated_by)
     VALUES ($1,$2,$3,$1)
     ON CONFLICT (driver_id) DO UPDATE
       SET phone_country_code=EXCLUDED.phone_country_code, phone_number=EXCLUDED.phone_number`,
    [id, d.country, d.number]);

  const { rows: check } = await pool.query(
    'SELECT driver_id, phone_e164 FROM driver_contacts WHERE driver_id=$1', [id]);
  console.log(`${d.preferred_name}  id=${id}  ${check[0]?.phone_e164 ?? 'NO PHONE'}`);
}

await pool.end();
