import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pool from '../src/config/db.js';
import { importBusinessResources } from '../src/services/businessImport.js';

try {
  if(process.argv.length!==4) throw new Error('Usage: node scripts/importBusinessResources.js <private-json-file> <management-email>');
  const actor=(await pool.query("SELECT id,role FROM app_users WHERE lower(email)=lower($1) AND is_active=TRUE",[process.argv[3]])).rows[0];
  if(!actor) throw new Error('Active Management/Admin account required');
  const report=await importBusinessResources(pool,actor,JSON.parse(await readFile(resolve(process.argv[2]),'utf8')));
  console.log(JSON.stringify(report,null,2));
} catch(error) {console.error('Import failed:',error.message);process.exitCode=1;}
finally {await pool.end();}
