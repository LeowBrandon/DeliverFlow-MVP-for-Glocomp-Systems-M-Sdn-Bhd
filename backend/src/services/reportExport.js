import {purchaseOrderText} from './purchaseOrders.js';
import ExcelJS from 'exceljs';
import {PDFDocument} from 'pdfkit';
import {fileURLToPath} from 'node:url';

const teal='007C93';
const na=v=>v===null||v===undefined?'Not available':v;
export const exportMime={pdf:'application/pdf',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'};
const time=value=>new Date(value).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur',hour12:false});
const requestMetrics=report=>report.metrics.filter(m=>!['outsourced_arrangements','outsourcing_rate'].includes(m.id));
const performanceSummary=p=>[
 ['Past scheduled end — completion pending confirmation',p.overdue.length],['Awaiting scheduling',p.unscheduled.length],
 ['Completed deliveries',p.pod.completed],['With successful POD',p.pod.with_pod],
 ['POD coverage',p.pod.rate===null?'Not available':`${p.pod.rate}%`],
 ['Outsourced due to vehicle shortage',p.vehicle_shortages],['Outsourced due to driver shortage',p.driver_shortages],
];
const resourceHeaders=['Resource','Scheduled trips','Completed trips'];
const resourceRows=rows=>rows.map(r=>[r.name,r.scheduled,r.completed]);
const reportScope=period=>`${period.from} to ${period.to} | ${period.region??'All regions'}`;

const costSummary=c=>[
 ['Known actual cost (eligible requests)',na(c.known_actual_cost_rm)],['Attempts with recorded cost',c.recorded_attempts],['Attempts with unknown cost',c.missing_attempt_costs],
 ['Eligible requests not scheduled',c.unscheduled_requests],['Comparable completed requests',c.comparable_requests],['Comparable estimated cost (RM)',na(c.comparable_estimated_cost_rm)],
 ['Comparable actual cost (RM)',na(c.comparable_actual_cost_rm)],['Actual minus estimate (RM)',c.variance_rm??'Not comparable yet'],['Recorded charges on excluded parents (RM)',na(c.excluded_actual_cost_rm)],
];

function tables(report) {
 const o=report.outsourcing;
 return [
  ['Reasons',['Reason','Arrangements','Share of outsourced (%)'],o.reasons.map(r=>[r.name,r.count,na(r.share)])],
  ['Weekly trend',['Week starting Monday','Valid arrangements','Outsourced','Outsourcing rate (%)'],o.weekly.map(r=>[r.period,r.total,r.outsourced,na(r.rate)])],
  ['Monthly trend',['Month','Valid arrangements','Outsourced','Outsourcing rate (%)'],o.monthly.map(r=>[r.period,r.total,r.outsourced,na(r.rate)])],
  ['Providers',['Provider','Outsourced arrangements','Share of outsourced (%)'],o.providers.map(r=>[r.name,r.count,na(r.share)])],
  ['Regions',['State / region','Outsourced arrangements','Share of outsourced (%)'],o.regions.map(r=>[r.name,r.count,na(r.share)])],
 ];
}

export async function excelReport(report) {
 const book=new ExcelJS.Workbook();book.creator='Glocomp Systems - DeliverFlow';book.created=new Date(report.generated_at);
 const add=(name,headers,rows,widths=[])=>{
  const sheet=book.addWorksheet(name,{views:[{state:'frozen',ySplit:5}]});
  sheet.addRow(['DeliverFlow | Glocomp Systems']);sheet.addRow([`${reportScope(report.period)} | Asia/Kuala_Lumpur`]);
  sheet.addRow(['Generated (MYT)',time(report.generated_at)]);sheet.addRow(['Report reference',report.snapshot_id]);
  const head=sheet.addRow(headers);head.font={bold:true,color:{argb:'FFFFFFFF'}};head.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF'+teal}};
  for(const row of rows)sheet.addRow(row.map(v=>v??''));
  sheet.columns.forEach((col,i)=>{col.width=widths[i]??(i===0?42:26);});
  sheet.eachRow((row,i)=>{row.alignment={vertical:'top',wrapText:true};if(i>5&&i%2===0)row.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF2F7F8'}};});
  sheet.getRow(1).font={bold:true,size:16,color:{argb:'FF'+teal}};
  sheet.autoFilter={from:{row:5,column:1},to:{row:Math.max(5,sheet.rowCount),column:headers.length}};
  sheet.pageSetup={orientation:'landscape',paperSize:9,fitToPage:true,fitToWidth:1,fitToHeight:0};
  sheet.headerFooter.oddFooter='&LDeliverFlow - confidential management report&RPage &P of &N';
  return sheet;
 };
 const o=report.outsourcing;
 const summary=add('Summary',['Metric','Value','Basis'],[
  ['Valid delivery arrangements',o.total,'Scheduled start date; APPROVED requests; non-cancelled schedules'],
  ['Internal arrangements',o.internal,'Own fleet'],['Outsourced arrangements',o.outsourced,'External drivers + courier / freight + unclassified legacy type'],
  ['Outsourcing rate',o.rate===null?'Not available':o.rate/100,o.definition],
  ['External driver arrangements',o.external_drivers,'Outsourced only'],['Courier / freight arrangements',o.couriers,'Outsourced only'],
  ['Unclassified outsourced type',o.unclassified_type,'Legacy data; not guessed'],['Cancelled attempts (excluded)',o.cancelled,'Includes failed / undone schedules'],['All excluded arrangements',o.excluded,'Cancelled schedules or parent requests not APPROVED'],
  ...requestMetrics(report).map(m=>[m.label,na(m.value),`${m.unit} | ${m.definition}`]),
 ],[42,25,95]);
 // Live ratio with a cached result matching the server's one-decimal percentage.
 summary.getCell('B9').value=o.total?{formula:'ROUND(B8/B6*100,1)/100',result:o.rate/100}:'Not available';summary.getCell('B9').numFmt='0.0%';
 for(const [name,headers,rows] of tables(report))add(name,headers,rows);
 add('Delivery details',['Schedule ID','Request','Batch','Scheduled (MYT)','Customer','Destination','State / region','Zone','SO','Glocomp Purchase Order No.','DO','Transport','Arrangement type','Provider','Reason category','Reason / remarks','Schedule status','Request status','Included in rate'],o.details.map(r=>[
  r.schedule_id,`DF-${r.request_id.padStart(4,'0')}`,r.batch_number??'Legacy',r.scheduled_myt,r.customer_name,r.delivery_address,r.destination_region,r.delivery_zone,r.so_number,purchaseOrderText(r),r.do_number,
  r.transport_mode,r.external_kind,r.provider_name,r.reason_label,r.outsourcing_reason,r.status,r.request_status,r.included?'Yes':'No',
 ]),[18,18,12,24,35,60,24,22,25,25,25,18,18,30,30,70,20,20,22]);
 if(report.performance){
  const p=report.performance;
  const deliveryRow=r=>[`DF-${r.request_id.padStart(4,'0')}`,r.do_number,r.batch_number,r.customer_name,r.destination_region];
  const deliveryHeaders=['Request','DO','Batch','Customer','State / region'];
  add('Delivery performance',['Metric','Value'],performanceSummary(p));
  add('Past scheduled end',[...deliveryHeaders,'Scheduled end (MYT)'],p.overdue.map(r=>[...deliveryRow(r),r.scheduled_end_myt]));
  add('Awaiting scheduling',[...deliveryHeaders,'Requested date'],p.unscheduled.map(r=>[...deliveryRow(r),r.requested_date]));
  add('Missing POD',deliveryHeaders,p.pod.missing.map(deliveryRow));
  add('Vehicle usage',resourceHeaders,resourceRows(p.vehicles));
  add('Driver usage',resourceHeaders,resourceRows(p.drivers));
 }
 if(report.costs){const c=report.costs;
  add('Cost summary',['Metric','Value'],costSummary(c),[55,40]);
  add('Costs by request',['Request','Customer','SO','Glocomp POs','Requested date','Request status','Included','Estimated (RM)','Known actual (RM)','Recorded attempts','All attempts','Comparable','Actual minus estimate (RM)'],c.requests.map(r=>[
   'DF-'+r.request_id.padStart(4,'0'),r.customer_name,r.so_number,purchaseOrderText(r),r.requested_date,r.status,r.eligible?'Yes':'No',na(r.estimated_cost_rm),na(r.known_actual_cost_rm),r.recorded_attempts,r.attempt_count,r.comparable?'Yes':'No',r.variance_rm??'Not comparable yet',
  ]));
  add('Costs by delivery',['Schedule','Request','DO','Batch','Scheduled (MYT)','Status','Transport','Provider','Actual cost (RM)','Invoice reference','Notes','Recorded by','Updated','Version'],c.attempts.map(r=>[
   r.schedule_id,'DF-'+r.request_id.padStart(4,'0'),r.do_number,r.batch_number,r.scheduled_myt,r.status,r.transport_mode,r.provider_name,na(r.actual_cost_rm),r.invoice_reference,r.notes,r.recorder_name,r.updated_at?time(r.updated_at):null,r.version,
  ]));
 }
 add('Definitions',['Item','Definition'],[['Request metric dates','Requested delivery dates, inclusive'],['Outsourcing dates',o.basis],['Outsourcing rate',o.definition],['Reasons','Recorded categories only. Missing historical categories remain Unclassified / legacy.'],['Privacy','No driver phone, POD secret, private file path or login credentials are exported.'],...report.limitations.map(l=>['Limitation',l])],[30,125]);
 return Buffer.from(await book.xlsx.writeBuffer());
}

export function pdfReport(report) {
 return new Promise((resolve,reject)=>{
  const doc=new PDFDocument({size:'A4',margins:{top:48,bottom:48,left:44,right:44},bufferPages:true,info:{Title:'DeliverFlow Management Report',Author:'Glocomp Systems'}});
  const chunks=[];doc.on('data',c=>chunks.push(c));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);
  try {
   doc.font(fileURLToPath(new URL('../../assets/fonts/NotoSansCJKsc-Regular.otf',import.meta.url)));
   const width=doc.page.width-88;
   const room=h=>{if(doc.y+h>doc.page.height-54)doc.addPage();};
   const heading=text=>{room(70);doc.moveDown(0.6);doc.fillColor('#'+teal).fontSize(14).text(text,44,doc.y,{width});doc.moveDown(0.4);};
   const paragraph=text=>{doc.fillColor('#444444').fontSize(9).text(text,44,doc.y,{width});doc.moveDown(0.5);};
   const table=(headers,rows,ratios)=>{
    const widths=ratios.map(n=>n*width);
    const draw=(cells,header=false)=>{
     doc.fontSize(header?9:8.5);
     const height=Math.max(25,...cells.map((cell,i)=>doc.heightOfString(String(cell??''),{width:widths[i]-12})+12));
     let x=44;const y=doc.y;
     if(header)doc.rect(44,y,width,height).fill('#'+teal);
     else doc.rect(44,y,width,height).fill('#F3F7F8');
     cells.forEach((cell,i)=>{doc.fillColor(header?'white':'#222222').text(String(cell??''),x+6,y+6,{width:widths[i]-12});x+=widths[i];});
     doc.y=y+height+2;doc.x=44;
    };
    room(80);draw(headers,true);
    for(const row of rows){doc.fontSize(8.5);const h=Math.max(25,...row.map((v,i)=>doc.heightOfString(String(v??''),{width:widths[i]-12})+12));if(doc.y+h>doc.page.height-54){doc.addPage();draw(headers,true);}draw(row);}
    if(!rows.length)paragraph('No matching records.');
   };
   doc.fillColor('#'+teal).fontSize(23).text('DeliverFlow');doc.fillColor('#222222').fontSize(17).text('Delivery report');
   paragraph(`Glocomp Systems | ${reportScope(report.period)}`);paragraph(`Generated: ${time(report.generated_at)} MYT | Time zone: Asia/Kuala_Lumpur`);
   const o=report.outsourcing;
   heading('Outsourcing overview');
   table(['Metric','Value'],[['Valid delivery arrangements',o.total],['Internal / own fleet',o.internal],['Outsourced arrangements',o.outsourced],['Outsourcing rate',o.rate===null?'Not available':`${o.rate}%`],['External driver / Courier / Unclassified',`${o.external_drivers} / ${o.couriers} / ${o.unclassified_type}`],['Cancelled attempts / all excluded',`${o.cancelled} / ${o.excluded}`]],[0.74,0.26]);
   paragraph(o.basis);paragraph(o.definition);
   for(const [name,headers,all] of tables(report)){
    const rows=['Providers','Regions'].includes(name)?all.slice(0,20):all;
    heading(name+(['Providers','Regions'].includes(name)?' (top 20 by count)':''));
    table(headers,rows,headers.length===4?[0.31,0.23,0.23,0.23]:[0.52,0.24,0.24]);
    if(all.length>20 && ['Providers','Regions'].includes(name))paragraph(`${all.length-20} further groups are available in the complete Excel export.`);
   }
   heading('Request-date evidence');paragraph('These request metrics use requested delivery dates, not the scheduled-start denominator above.');
   table(['Metric','Value'],requestMetrics(report).map(m=>[m.label,m.value===null?'Not available':`${m.unit==='RM'?'RM ':''}${m.value}${m.unit==='%'?'%':''}`]),[0.74,0.26]);
   if(report.performance){
    const p=report.performance;
    heading('Delivery performance');table(['Metric','Value'],performanceSummary(p),[0.74,0.26]);paragraph(p.basis);
    heading('Resource usage');paragraph(p.resource_basis);
    for(const [label,rows] of [['Vehicles',p.vehicles],['Drivers',p.drivers]]){
     heading(label+' (top 20 by scheduled trips)');table(resourceHeaders,resourceRows(rows.slice(0,20)),[0.52,0.24,0.24]);
    }
    paragraph('Past scheduled end means completion is pending confirmation, not proof of late delivery. Excel contains all resource rows and the delivery lists for past scheduled end, awaiting scheduling and missing POD.');
   }
   if(report.costs){heading('Estimated and actual costs');paragraph(report.costs.basis);table(['Metric','Value'],costSummary(report.costs),[0.72,0.28]);paragraph(report.costs.comparison_basis);paragraph('Missing cost is unknown, not zero. Complete request and DO-level cost details, invoice references and attribution are included in the Excel export.');}
   room(260);heading('Definitions and limitations');for(const line of report.limitations)paragraph(line);
   paragraph('Reasons use recorded categories. Historical missing categories are Unclassified / legacy. Actual costs are staff-recorded billed amounts, not verified payments. A variance is not a savings measure. The Excel export includes complete delivery and cost details.');
   paragraph('Report reference: '+report.snapshot_id);
   const range=doc.bufferedPageRange();
   for(let i=range.start;i<range.start+range.count;i++){doc.switchToPage(i);const bottom=doc.page.margins.bottom;doc.page.margins.bottom=0;doc.fontSize(8).fillColor('#666666').text(`Glocomp Systems | DeliverFlow | ${i+1} / ${range.count}`,44,doc.page.height-35,{width,align:'right',lineBreak:false});doc.page.margins.bottom=bottom;}
   doc.end();
  }catch(e){doc.destroy(e);reject(e);}
 });
}
