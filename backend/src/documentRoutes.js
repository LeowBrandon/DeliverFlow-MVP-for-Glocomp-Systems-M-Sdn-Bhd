import express,{Router} from 'express';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {check} from './errors.js';
import {bodyObject,date} from './validation.js';
import {transaction} from './services/deliveries.js';

const execute=promisify(execFile),worker=fileURLToPath(new URL('../../ocr/worker.py',import.meta.url));
const FIELDS=['reference_number','so_number','po_number','customer_name','delivery_address','document_date','amount_rm'];
const privileged=actor=>['MANAGEMENT','ADMIN'].includes(actor.role);
export function reviewedFields(body){
 bodyObject(body,FIELDS);const out={};
 for(const field of FIELDS){check(typeof body[field]==='string'&&body[field].length<=500,400,'All review fields must be text, at most 500 characters');out[field]=body[field].trim();}
 check(out.reference_number.length>0&&out.customer_name.length>0,400,'Confirm the reference and customer name');
 if(out.document_date)date(out.document_date);
 check(!out.amount_rm||/^\d{1,10}(?:\.\d{1,2})?$/.test(out.amount_rm),400,'Enter an amount with at most two decimal places');return out;
}
export function documentRouter(db,{env=process.env,runWorker}={}){
 const router=Router(),root=resolve(env.DOCUMENT_STORAGE_ROOT??'uploads/scanned-documents');let active=false;
 const run=runWorker??(async(input,output)=>{
  check(env.OCR_MODEL_ROOT,503,'OCR models are not installed. Follow the Linux/Colab OCR setup.');
  await execute(env.OCR_PYTHON??'python3',['-I',worker,'--input',input,'--models',env.OCR_MODEL_ROOT,'--output',output],{timeout:180000,maxBuffer:65536});
  return JSON.parse(await readFile(output,'utf8'));
 });
 async function owned(id,actor){
  check(/^[a-f0-9-]{36}$/.test(id),400,'Invalid document ID');
  const doc=(await db.query('SELECT * FROM scanned_documents WHERE id=$1',[id])).rows[0];
  check(doc&&(privileged(actor)||String(doc.uploaded_by)===String(actor.id)),404,'Document not found');return doc;
 }
 router.get('/',async(req,res)=>res.json({documents:(await db.query(`SELECT id,file_name,document_type,status,error_message,reviewed_at,created_at FROM scanned_documents WHERE ($1::boolean OR uploaded_by=$2) ORDER BY created_at DESC LIMIT 100`,[privileged(req.user),req.user.id])).rows}));
 router.get('/:id',async(req,res)=>{const d=await owned(req.params.id,req.user);res.json(d)});
 router.get('/:id/file',async(req,res)=>{const d=await owned(req.params.id,req.user);res.set({'Cache-Control':'no-store','Content-Disposition':'inline','X-Content-Type-Options':'nosniff'}).type(d.mime_type).send(await readFile(join(root,d.id+'.source')))});
 router.post('/',express.raw({type:['image/png','image/jpeg','application/pdf'],limit:'10mb'}),async(req,res)=>{
  bodyObject(req.query,['name','type','origin']);check(['DO','SO','PO'].includes(req.query.type),400,'Choose DO, SO or PO');
  const origin=req.query.origin??'unknown';check(['unknown','synthetic','client_sample'].includes(origin),400,'Invalid sample origin');
  check(typeof req.query.name==='string'&&req.query.name.length>0&&req.query.name.length<=180&&!/[\x00-\x1f/\\]/.test(req.query.name),400,'Invalid file name');
  check(Buffer.isBuffer(req.body)&&req.body.length>0,400,'Upload a PNG, JPEG or PDF file');
  const bytes=req.body,mime=bytes.subarray(0,5).toString()==='%PDF-'?'application/pdf':bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'image/png':bytes[0]===255&&bytes[1]===216&&bytes[2]===255?'image/jpeg':null;
  check(mime&&mime===req.headers['content-type']?.split(';')[0],400,'File content does not match PNG, JPEG or PDF');
  check(!active,409,'Another form is being read. Wait for it to finish.');
  const count=(await db.query("SELECT count(*)::int AS n FROM scanned_documents WHERE uploaded_by=$1 AND created_at>NOW()-INTERVAL '1 day'",[req.user.id])).rows[0];
  check(count.n<100,429,'Daily form upload limit reached');
  active=true;const id=randomUUID();
  try{
   await mkdir(root,{recursive:true,mode:0o700});await writeFile(join(root,id+'.source'),bytes,{mode:0o600});
   await db.query("INSERT INTO scanned_documents(id,uploaded_by,file_name,mime_type,sha256,document_type,status,sample_origin) VALUES($1,$2,$3,$4,$5,$6,'processing',$7)",[id,req.user.id,req.query.name,mime,createHash('sha256').update(bytes).digest('hex'),req.query.type,origin]);
  }catch(error){active=false;throw error;}
  res.status(202).json({id,status:'processing'});
  void(async()=>{try{
   const extraction=await run(join(root,id+'.source'),join(root,id+'.extraction.json'));
   check(extraction?.schema_version==='forms-ocr-v1'&&extraction.page_count>=1&&extraction.page_count<=5&&Array.isArray(extraction.results)&&extraction.results.length===2,500,'Invalid OCR result');
   check(JSON.stringify(extraction).length<1024*1024,500,'OCR result too large');
   await db.query("UPDATE scanned_documents SET extraction=$1::jsonb,status='extracted' WHERE id=$2",[JSON.stringify(extraction),id]);
  }catch{
   await db.query("UPDATE scanned_documents SET status='failed',error_message='Form reading could not finish. Check the file and OCR setup; no extracted values were accepted.' WHERE id=$1",[id]);
  }finally{active=false;}})();
 });
 router.post('/:id/review',async(req,res)=>{
  bodyObject(req.body,['model_id','fields','confirmed']);check(req.body.confirmed===true,400,'Confirm you checked the extracted fields against the source');
  const fields=reviewedFields(req.body.fields);
  const saved=await transaction(db,async tx=>{
   const d=(await tx.query('SELECT * FROM scanned_documents WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
   check(d&&(privileged(req.user)||String(d.uploaded_by)===String(req.user.id)),404,'Document not found');
   check(['extracted','reviewed'].includes(d.status)&&d.extraction?.results?.some(r=>r.model_id===req.body.model_id),400,'Choose an extracted reading before review');
   const reading=d.extraction.results.find(r=>r.model_id===req.body.model_id);
   check(!reading.detected_document_type||reading.detected_document_type===d.document_type,400,'The detected form type differs from the selected type. Re-upload with the correct DO, SO or PO type before confirming.');
   await tx.query("UPDATE scanned_documents SET status='reviewed',reviewed_fields=$1::jsonb,selected_model=$2,reviewed_by=$3,reviewed_at=NOW() WHERE id=$4",[JSON.stringify(fields),req.body.model_id,req.user.id,d.id]);
   await tx.query('INSERT INTO scanned_document_reviews(document_id,actor_id,fields,selected_model) VALUES($1,$2,$3::jsonb,$4)',[d.id,req.user.id,JSON.stringify(fields),req.body.model_id]);
   return {saved:true,id:d.id};
  });res.json(saved);
 });return router;
}
