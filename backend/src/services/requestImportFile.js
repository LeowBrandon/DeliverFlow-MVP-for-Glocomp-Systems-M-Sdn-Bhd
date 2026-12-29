import ExcelJS from 'exceljs';
import {inflateRawSync} from 'node:zlib';
import {check,HttpError} from '../errors.js';

export const IMPORT_LIMIT=200,IMPORT_BYTES=2*1024*1024;
export const importColumns=[
  ['import_reference','Import reference'],['so_number','SO Number'],['glocomp_purchase_orders','Glocomp Purchase Orders'],
  ['customer_name','Customer name'],['delivery_address','Delivery address'],['contact_name','Contact name'],['contact_phone','Contact phone'],
  ['delivery_type','Delivery type'],['requested_delivery_date','Requested delivery date'],['departure','Departure'],
  ['destination_region','Destination state / region'],['delivery_locality','Delivery area / locality'],['destination_country','Destination country'],
  ['estimated_weight_kg','Estimated weight (kg)'],['requirements','Requirements'],
  ['project_site_name','Project event / site name'],['project_access_start','Project access start (MYT or ISO timezone)'],['project_access_end','Project access end (MYT or ISO timezone)'],['requested_manpower','Requested manpower'],['requested_equipment','Requested equipment'],
];
const aliases=new Map(importColumns.flatMap(([key,label])=>[[key,key],[label.toLowerCase(),key]]));

// No formulas are evaluated and nothing is extracted to disk. Check actual
// decompressed sizes before passing an untrusted XLSX to ExcelJS.
function inspectZip(bytes) {
  let end=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(bytes.readUInt32LE(i)===0x06054b50&&i+22+bytes.readUInt16LE(i+20)===bytes.length){end=i;break;}
  check(end>=0,422,'Invalid XLSX archive');
  const entries=bytes.readUInt16LE(end+10),offset=bytes.readUInt32LE(end+16),size=bytes.readUInt32LE(end+12);
  check(bytes.readUInt32LE(end+4)===0&&entries===bytes.readUInt16LE(end+8)&&entries>0&&entries<=200&&offset+size===end,422,'Unsupported or oversized XLSX archive');
  let cursor=offset,total=0;const names=new Set();
  for(let i=0;i<entries;i++) {
    check(cursor+46<=end&&bytes.readUInt32LE(cursor)===0x02014b50,422,'Invalid XLSX directory');
    const flags=bytes.readUInt16LE(cursor+8),method=bytes.readUInt16LE(cursor+10),packed=bytes.readUInt32LE(cursor+20),unpacked=bytes.readUInt32LE(cursor+24),nameLength=bytes.readUInt16LE(cursor+28),extra=bytes.readUInt16LE(cursor+30),comment=bytes.readUInt16LE(cursor+32),local=bytes.readUInt32LE(cursor+42);
    check(cursor+46+nameLength+extra+comment<=end&&!(flags&1)&&[0,8].includes(method)&&unpacked<=8*1024*1024&&local+30<=offset,422,'Encrypted, unsupported or oversized XLSX file');
    const name=bytes.subarray(cursor+46,cursor+46+nameLength).toString('utf8');
    check(name&&!names.has(name)&&!name.startsWith('/')&&!name.includes('..')&&!name.includes('\\')&&!/[\x00-\x1f]/.test(name)&&!/vbaProject|externalLinks/i.test(name),422,'Unsupported XLSX entry');names.add(name);
    check(bytes.readUInt32LE(local)===0x04034b50,422,'Invalid XLSX entry');
    check(bytes.readUInt16LE(local+6)===flags&&bytes.readUInt16LE(local+8)===method,422,'Conflicting XLSX entry headers');
    check(bytes.subarray(local+30,local+30+bytes.readUInt16LE(local+26)).toString('utf8')===name,422,'Conflicting XLSX entry names');
    const from=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
    check(from+packed<=offset,422,'Invalid XLSX entry length');
    let data;
    try {data=method===0?bytes.subarray(from,from+packed):inflateRawSync(bytes.subarray(from,from+packed),{maxOutputLength:8*1024*1024});}
    catch {throw new HttpError(422,'Invalid or oversized compressed XLSX entry');}
    total+=data.length;check(data.length===unpacked&&total<=8*1024*1024,422,'XLSX expanded data exceeds 8 MB');
    if(/\.(?:xml|rels)$/i.test(name)) {
      check(!data.includes(0)&&!(data.length>=2&&((data[0]===0xff&&data[1]===0xfe)||(data[0]===0xfe&&data[1]===0xff))),422,'Unsupported XML encoding');
      const xml=data.toString('utf8');check(!/<!DOCTYPE|<!ENTITY/i.test(xml),422,'Unsupported XML declarations');
      if(/\.rels$/i.test(name))check(!/\bTargetMode\s*=\s*["']External["']/i.test(xml),422,'Unsupported external XLSX relationship');
      if(/^xl\/worksheets\/[^/]+\.xml$/i.test(name)) {
        let rowTags=0;
        for(const _ of xml.matchAll(/<row\b/gi))check(++rowTags<=IMPORT_LIMIT+1,422,'Use at most 200 data rows without trailing formatted rows');
        for(const match of xml.matchAll(/<row\b[^>]*\br=["'](\d+)["']/gi))check(Number(match[1])>=1&&Number(match[1])<=IMPORT_LIMIT+1,422,'Use at most 200 data rows without trailing formatted rows');
        for(const match of xml.matchAll(/<c\b[^>]*\br=["']([A-Za-z]+)(\d+)["']/gi)){
          const col=match[1].toUpperCase(),rowNum=Number(match[2]);
          check(col.length===1&&col<='T',422,'Use only the 20 supported template columns');
          check(rowNum>=1&&rowNum<=IMPORT_LIMIT+1,422,'Use at most 200 data rows without trailing formatted rows');
        }
      }
    }
    cursor+=46+nameLength+extra+comment;
  }
  check(cursor===end&&names.has('xl/workbook.xml'),422,'Invalid XLSX workbook');
}

export function parseImportCsv(value) {
  const rows=[];let row=[],field='',quoted=false,closed=false;
  const pushField=()=>{row.push(field);field='';closed=false;check(row.length<=importColumns.length,422,'CSV has extra columns');};
  const pushRow=()=>{pushField();rows.push(row);row=[];check(rows.length<=IMPORT_LIMIT+1,422,'Import at most 200 data rows');};
  for(let i=0;i<value.length;i++) {
    const c=value[i];
    if(quoted){if(c==='"'){if(value[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}else field+=c;continue;}
    if(c===','){pushField();continue;}
    if(c==='\r'||c==='\n'){if(c==='\r'&&value[i+1]==='\n')i++;pushRow();continue;}
    check(!closed,422,'Invalid CSV quoting');
    if(c==='"'){check(field==='',422,'Invalid CSV quoting');quoted=true;}else field+=c;
  }
  check(!quoted,422,'Unclosed CSV quote');
  if(field!==''||row.length||closed)pushRow();
  return rows;
}

export async function readImportFile(bytes,filename) {
  check(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=IMPORT_BYTES,413,'Upload a non-empty file up to 2 MB');
  const extension=filename.toLowerCase().split('.').at(-1);check(['csv','xlsx'].includes(extension),400,'Use the XLSX or UTF-8 CSV template');
  let matrix;
  if(extension==='csv') {
    let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,'');}catch{throw new HttpError(422,'Save CSV using UTF-8 encoding');}
    matrix=parseImportCsv(text);
  } else {
    inspectZip(bytes);
    const book=new ExcelJS.Workbook();try{await book.xlsx.load(bytes);}catch{throw new HttpError(422,'Cannot read XLSX. Use a plain, unencrypted template');}
    check(book.worksheets.length===1,422,'Upload one worksheet using the template');
    const sheet=book.worksheets[0];check(sheet.rowCount<=IMPORT_LIMIT+1&&sheet.columnCount<=importColumns.length,422,'Use at most 200 data rows and the supported template columns');
    matrix=[];
    for(let row=1;row<=sheet.rowCount;row++)matrix.push(Array.from({length:sheet.columnCount},(_,col)=>sheet.getCell(row,col+1).value??''));
  }
  check(matrix?.length>1,422,'Include a header and at least one delivery request');
  const headers=matrix[0].map(value=>typeof value==='string'?aliases.get(value.trim().toLowerCase()):null);
  check(headers.length>=15&&headers.length<=importColumns.length&&headers.every(Boolean)&&new Set(headers).size===headers.length&&importColumns.slice(0,15).every(([key])=>headers.includes(key)),422,'Include the 15 base headers once; optional Project columns must use the template names. Do not add role, price or status columns');
  const rows=matrix.slice(1).flatMap((cells,index)=>{
    if(cells.every(value=>value==null||typeof value==='string'&&!value.trim()))return [];
    check(cells.length<=headers.length,422,'Data row has more columns than its headers');
    const values={};let error=null;
    headers.forEach((key,col)=>{
      const value=cells[col]??'';
      if(value instanceof Date&&key==='requested_delivery_date'&&Number.isFinite(+value))values[key]=value.toISOString().slice(0,10);
      else if(typeof value==='string')values[key]=value.trim();
      else if(typeof value==='number'&&Number.isFinite(value)&&key!=='contact_phone')values[key]=String(value);
      else {values[key]='';error=key==='contact_phone'?'Contact phone must be text; preserve its leading zero or country code':'Use plain text/numbers, not formulas, hyperlinks or rich cells';}
    });
    return [{row:index+2,values,error}];
  });
  check(rows.length>0&&rows.length<=IMPORT_LIMIT,422,'Include 1–200 delivery requests');
  return rows;
}

export async function importTemplate(format) {
  check(['csv','xlsx'].includes(format),400,'Choose csv or xlsx');
  if(format==='csv')return Buffer.from('\uFEFF'+importColumns.map(([key])=>key).join(',')+'\r\n');
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Requests');
  sheet.columns=importColumns.map(([key,label])=>({key,header:key,width:['delivery_address','requirements','glocomp_purchase_orders'].includes(key)?42:26,style:{numFmt:'@'}}));
  sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF007C93'}};
  sheet.views=[{state:'frozen',ySplit:1}];
  for(let i=0;i<importColumns.length;i++)sheet.getCell(1,i+1).note=importColumns[i][1]+(importColumns[i][0]==='contact_name'?' — Required site PIC for PROJECT':importColumns[i][0].startsWith('project_')?' — Required for PROJECT; leave blank for NORMAL':'');
  return Buffer.from(await book.xlsx.writeBuffer());
}
