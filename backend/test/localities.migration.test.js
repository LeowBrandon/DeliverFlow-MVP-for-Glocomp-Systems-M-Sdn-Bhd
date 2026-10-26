import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pool from '../src/config/db.js';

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
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();await pool.end();}
});
