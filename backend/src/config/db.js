
import 'dotenv/config';
import pg from 'pg';
import { readFileSync } from 'node:fs';

const { Pool } = pg;

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true' ? {
    rejectUnauthorized: true,
    ...(process.env.DB_SSL_CA_FILE ? {ca: readFileSync(process.env.DB_SSL_CA_FILE, 'utf8')} : {})
  } : false,
  max: 10,
  statement_timeout: 15000,
  lock_timeout: 5000,
  idle_in_transaction_session_timeout: 30000,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000
});

pool.on('error', error => {
  console.error('Idle database connection failed:', error.code ?? error.name);
});

export default pool;
