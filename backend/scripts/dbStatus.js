import pool from '../src/config/db.js';
try {
  console.log((await pool.query("SELECT current_database() AS db,current_user AS username,has_database_privilege(current_user,current_database(),'CREATE') AS can_create_schema")).rows);
  console.log((await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name")).rows);
} finally { await pool.end(); }
