import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {migrationChecksums} from '../src/services/migrationChecksum.js';
import pool from '../src/config/db.js';

after(()=>pool.end());

test('023/024 preserve history, backfill explicit state pairs and move only suggestion mappings on rename',async()=>{
  const schema=`df_test_areas_${Date.now()}_${randomBytes(4).toString('hex')}`;
  const db=await pool.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}`);
    await db.query('BEGIN');await db.query(`SET LOCAL search_path=${schema}`);
    await db.query(`CREATE TABLE delivery_regions(name VARCHAR(100) PRIMARY KEY);
      INSERT INTO delivery_regions VALUES('Johor'),('Pahang'),('International');
      CREATE TABLE delivery_localities(name VARCHAR(100) PRIMARY KEY);
      INSERT INTO delivery_localities VALUES('Unassigned workbook area'),('Skudai');
      CREATE TABLE delivery_requests(id BIGINT PRIMARY KEY,destination_region VARCHAR(100),delivery_locality VARCHAR(100));
      INSERT INTO delivery_requests VALUES(1,'Johor',' Skudai '),(2,'Johor','skudai'),(3,'Pahang','Skudai'),(4,NULL,'Unknown state'),(5,'Unknown','No mapping')`);
    const before=(await db.query('SELECT * FROM delivery_requests ORDER BY id')).rows;
    await db.query(await readFile(new URL('../../database/migrations/023_region_locality_suggestions.sql',import.meta.url),'utf8'));
    assert.deepEqual((await db.query('SELECT * FROM delivery_requests ORDER BY id')).rows,before);
    assert.equal((await db.query('SELECT count(*) FROM delivery_localities WHERE destination_region IS NULL')).rows[0].count,'2');
    assert.equal((await db.query('SELECT count(*) FROM delivery_localities WHERE destination_region IS NOT NULL')).rows[0].count,'2');
    assert.equal((await db.query("SELECT name FROM delivery_localities WHERE destination_region='Johor'")).rows[0].name,'Skudai');
    await db.query("INSERT INTO delivery_localities(name,destination_region) VALUES(' SKUDAI ','Johor') ON CONFLICT DO NOTHING");
    assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE destination_region='Johor'")).rows[0].count,'1');
    await db.query('CREATE TABLE transport_services(code VARCHAR(60) PRIMARY KEY,category VARCHAR(100) NOT NULL,provider_name VARCHAR(150) NOT NULL)');
    await db.query(await readFile(new URL('../../database/migrations/024_business_catalog_management.sql',import.meta.url),'utf8'));
    assert.equal((await db.query("SELECT requires_country FROM delivery_regions WHERE name='International'")).rows[0].requires_country,true);
    await db.query("UPDATE delivery_regions SET name='Johor renamed' WHERE name='Johor'");
    assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE destination_region='Johor renamed'")).rows[0].count,'1');
    assert.deepEqual((await db.query('SELECT * FROM delivery_requests ORDER BY id')).rows,before);
    await db.query('COMMIT');console.log('Locality migration test schema retained:',schema);
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
});

test('023 upgrade through the real runner rolls back on legacy duplicates, retries safely and skips applied files',{timeout:60000},async()=>{
  const schema=`df_test_areas_upgrade_${Date.now()}_${randomBytes(4).toString('hex')}`;
  const db=await pool.connect();
  const directory=new URL('../../database/migrations/',import.meta.url);
  const files=(await readdir(directory)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort();
  const run=()=>execFileSync(process.execPath,['scripts/migrate.js'],{env:{...process.env,PGOPTIONS:`-c search_path=${schema}`},stdio:'pipe',timeout:30000});
  try {
    await db.query(`CREATE SCHEMA ${schema}`);await db.query(`SET search_path=${schema}`);
    await db.query('CREATE TABLE schema_migrations(filename TEXT PRIMARY KEY,checksum CHAR(64) NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
    for(const file of files.filter(f=>Number(f.slice(0,3))<=22)) {
      const sql=await readFile(new URL(file,directory),'utf8');await db.query(sql);
      await db.query('INSERT INTO schema_migrations(filename,checksum) VALUES($1,$2)',[file,migrationChecksums(sql).canonical]);
    }
    // The legacy global primary key allowed case / outer-space variants.
    // The upgrade must stop atomically rather than silently discard a name.
    await db.query("INSERT INTO delivery_localities(name) VALUES('Legacy duplicate'),(' legacy DUPLICATE ')");
    const before=(await db.query('SELECT name FROM delivery_localities ORDER BY name')).rows;
    let failure;try{run();}catch(e){failure=e;}
    assert.ok(failure,'Expected the unsafe duplicate data to block migration');
    assert.match(failure.stderr.toString(),/unique index|duplicate/i);
    assert.deepEqual((await db.query('SELECT name FROM delivery_localities ORDER BY name')).rows,before);
    assert.equal((await db.query("SELECT count(*) FROM information_schema.columns WHERE table_schema=$1 AND table_name='delivery_localities' AND column_name='id'",[schema])).rows[0].count,'0');
    assert.equal((await db.query("SELECT count(*) FROM schema_migrations WHERE filename LIKE '023_%' OR filename LIKE '024_%'")).rows[0].count,'0');
    const primary=()=>db.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='delivery_localities'::regclass AND contype='p'");
    assert.equal((await primary()).rows[0].definition,'PRIMARY KEY (name)');
    // Fix only the synthetic fixture, then retry the exact unchanged migration.
    await db.query("UPDATE delivery_localities SET name='Legacy distinct area' WHERE name=' legacy DUPLICATE '");
    const corrected=(await db.query('SELECT name FROM delivery_localities ORDER BY name')).rows;
    const applied=run().toString();assert.match(applied,/Applied 023_/);assert.match(applied,/Applied 024_/);
    assert.deepEqual((await db.query('SELECT name FROM delivery_localities ORDER BY name')).rows,corrected);
    assert.equal((await primary()).rows[0].definition,'PRIMARY KEY (id)');
    const rows=(await db.query('SELECT * FROM delivery_localities ORDER BY id')).rows;
    const ledger=(await db.query('SELECT * FROM schema_migrations ORDER BY filename')).rows;
    assert.equal(ledger.length,files.length);
    assert.equal(run().toString().trim(),'');
    assert.deepEqual((await db.query('SELECT * FROM delivery_localities ORDER BY id')).rows,rows);
    assert.deepEqual((await db.query('SELECT * FROM schema_migrations ORDER BY filename')).rows,ledger);
    console.log('Migration runner upgrade test schema retained:',schema);
  }finally{await db.query('RESET search_path');db.release();}
});
