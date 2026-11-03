import test from 'node:test'
import assert from 'node:assert/strict'
import {createApi} from '../src/api.js'
import {reportPreset, reportValue} from '../src/managementReportModel.js'
import {amendmentValue} from '../src/requestUpdates.js'

test('report downloads authenticate, validate file types and reject stale snapshots',async()=>{
  const body={from:'2035-02-01',to:'2035-02-02',snapshot_id:'a'.repeat(64)}
  const api=createApi('report-token',()=>{},async(url,options)=>{
    assert.equal(url,'/api/reports/management/export/pdf');assert.equal(options.method,'POST');assert.equal(options.headers.Authorization,'Bearer report-token');assert.deepEqual(JSON.parse(options.body),body)
    return new Response('%PDF-test',{headers:{'Content-Type':'application/pdf'}})
  })
  assert.equal((await api.download('/reports/management/export/pdf',body)).type,'application/pdf')
  const stale=createApi('token',()=>{},async()=>new Response(JSON.stringify({error:'Report data changed'}),{status:409}))
  await assert.rejects(stale.download('/reports/management/export/pdf',body),/Report data changed/)
  const wrong=createApi('token',()=>{},async()=>new Response('<html>',{headers:{'Content-Type':'text/html'}}))
  await assert.rejects(wrong.download('/reports/management/export/pdf',body),/Unexpected report file type/)
  let expired=false
  const denied=createApi('token',()=>{expired=true},async()=>new Response('{}',{status:401}))
  await assert.rejects(denied.download('/reports/management/export/pdf',body));assert.equal(expired,true)
})

test('area suggestions match only the selected state and never infer an unassigned mapping',async()=>{
  const {localitySuggestions}=await import('../src/model.js')
  const rows=[{id:1,name:'Skudai',destination_region:'Johor'},{id:2,name:'Skudai',destination_region:'Pahang'},{id:3,name:'Workbook area',destination_region:null}]
  assert.deepEqual(localitySuggestions(rows,'Johor'),[rows[0]])
  assert.deepEqual(localitySuggestions(rows,'Pahang'),[rows[1]])
  assert.deepEqual(localitySuggestions(rows,''),[])
  assert.deepEqual(localitySuggestions(undefined,'Johor'),[])
})

test('amendment values show meaningful package details and empty values',()=>{
  assert.equal(amendmentValue(null,'po_number'),'Not provided')
  assert.equal(amendmentValue([],'packages'),'No packaging recorded')
  const result=amendmentValue([{unit:'BX',quantity:2,gross_weight_kg:5,length_cm:10,width_cm:20,height_cm:30}],'packages')
  assert.match(result,/Box × 2/);assert.match(result,/10 × 20 × 30 cm/);assert.match(result,/Gross: 5 kg \/ package/)
  assert.equal(amendmentValue('AFTERNOON','preferred_run'),'3:00 PM')
  const batches=amendmentValue([{batch_number:1,do_number:'DO-6BOX',weight_kg:6,packages:[{quantity:6,unit:'BX'}]}],'delivery_batches')
  assert.match(batches,/DO-6BOX/);assert.match(batches,/6 × BX/)
})

test('DO and location search preserve ownership filtering results and intersect existing filters',async()=>{
  const {filterRequests}=await import('../src/model.js')
  const row={id:'7',customer_name:'Example customer',delivery_address:'Jalan Example',delivery_zone:'KV',status:'APPROVED',delivery_type:'NORMAL',requested_date:'2026-11-22',batches:[{do_number:'DO-6BOX'},{do_number:'DO-4BOX'}]}
  assert.deepEqual(filterRequests([row],{search:'do-4box'}),[row])
  assert.deepEqual(filterRequests([row],{search:'jalan example'}),[row])
  assert.equal(filterRequests([row],{search:'DO-4BOX',status:'PENDING'}).length,0)
})

test('priority review is available to Logistics and Management only',async()=>{
  const {canReviewPriority}=await import('../src/model.js')
  for(const role of ['LOGISTICS','MANAGEMENT'])assert.equal(canReviewPriority(role),true)
  for(const role of ['SALES','PROCUREMENT','PRODUCT','ADMIN','DRIVER'])assert.equal(canReviewPriority(role),false)
})

test('requester payload never includes Logistics priority, urgency or review authority',async()=>{
  const {deliveryPayload}=await import('../src/model.js')
  const form=new FormData();form.set('shipment_weight_kg','10')
  for(const field of ['priority','urgency','priority_review_required','priority_reviewed_by'])form.set(field,'FORGED')
  const payload=deliveryPayload(form,'PROJECT')
  for(const field of ['priority','urgency','priority_review_required','priority_reviewed_by'])assert.equal(Object.hasOwn(payload,field),false)
})

test('SO/PO payload and search support split deliveries while intersecting other filters',async()=>{
  const {deliveryPayload,filterRequests}=await import('../src/model.js')
  const f=new FormData();f.set('so_number',' SO-SPLIT-001 ');f.set('po_number',' PO-CLIENT-001 ');f.set('shipment_weight_kg','10')
  const payload=deliveryPayload(f,'PROJECT');assert.equal(payload.so_number,'SO-SPLIT-001');assert.equal(payload.po_number,'PO-CLIENT-001')
  const rows=[{id:1,so_number:'SO-SPLIT-001',po_number:'PO-CLIENT-001',status:'APPROVED'},{id:2,so_number:'SO-SPLIT-001',status:'PENDING'}]
  assert.equal(filterRequests(rows,{search:'so-split-001'}).length,2)
  assert.deepEqual(filterRequests(rows,{search:'po-client',status:'APPROVED'}).map(r=>r.id),[1])
  assert.equal(filterRequests(rows,{search:'DF-0002'})[0].id,2)
})

test('POD previews use bearer authorization, reject unexpected media and expire revoked access',async()=>{
  let expired=false
  const api=createApi('private-test-token',()=>{expired=true},async(url,options)=>{
    assert.equal(url,'/api/pod-media/1');assert.equal(options.headers.Authorization,'Bearer private-test-token')
    return new Response(new Uint8Array([137,80,78,71]),{headers:{'Content-Type':'image/png'}})
  })
  assert.equal((await api.media('/pod-media/1')).type,'image/png')
  const denied=createApi('x',()=>{expired=true},async()=>new Response(JSON.stringify({error:'Revoked'}),{status:401,headers:{'Content-Type':'application/json'}}))
  await assert.rejects(denied.media('/pod-media/1'),/Revoked/);assert.equal(expired,true)
  const html=createApi('x',()=>{},async()=>new Response('<html>unexpected</html>',{headers:{'Content-Type':'text/html'}}))
  await assert.rejects(html.media('/pod-media/1'),/Unsupported/)
})

test('management reports use inclusive Malaysia presets and preserve exact monetary totals', () => {
  assert.deepEqual(reportPreset('week', '2026-01-03'), {from:'2025-12-28', to:'2026-01-03'})
  assert.deepEqual(reportPreset('month', '2028-02-29'), {from:'2028-02-01', to:'2028-02-29'})
  assert.equal(reportValue({value:'9007199254740993.25', unit:'RM'}), 'RM 9,007,199,254,740,993.25')
  assert.equal(reportValue({value:null, unit:'%'}), 'Not available')
  assert.equal(reportValue({value:37.5, unit:'%'}), '37.5%')
})
import {buildConditions, conditionDraft, deliveryPayload, packagingPayload, filterRequests, filterUsers, userAccessSnapshot, isManager, isOperational, isRequester, canManageResources, malaysiaDate, timestamp, shiftDate, weekStart, availabilityStatus, availabilityLabel, availabilityReason, availabilityBookingCount} from '../src/model.js'

test('Admin directory search, role and status filters intersect and retain inactive history',()=>{
  const users=[{id:'1',full_name:'Alice',email:'alice@example.test',role:'SALES',is_active:true,phone_number:'+60123456789'},
    {id:'2',full_name:'Alice Driver',email:'driver@example.test',role:'DRIVER',is_active:false,phone_number:null},
    {id:'3',full_name:'Bob',email:'bob@example.test',role:'SALES',is_active:false,phone_number:'+6581234567'}];
  assert.deepEqual(filterUsers(users,{search:' ALICE ',role:'DRIVER',status:'INACTIVE'}).map(u=>u.id),['2']);
  assert.deepEqual(filterUsers(users,{search:'8123',role:'SALES',status:'INACTIVE'}).map(u=>u.id),['3']);
  assert.deepEqual(filterUsers(users,{search:'alice',role:'DRIVER',status:'ACTIVE'}),[]);
  assert.equal(filterUsers(users,{}).length,3);
  const snapshot=userAccessSnapshot({...users[0],token:'must not send',created_at:'2026-01-01'});
  assert.equal(snapshot.phone_number,users[0].phone_number);
  assert.equal(Object.hasOwn(snapshot,'token'),false);assert.equal(Object.hasOwn(snapshot,'created_at'),false);
});

test('Sales status summary distinguishes unknown capacity from Full and counts bookings rather than empty trips',()=>{
  assert.equal(availabilityStatus('RESERVED'),'UNAVAILABLE')
  assert.equal(availabilityStatus('NO_FIT'),'UNAVAILABLE')
  assert.equal(availabilityStatus('NOT_PLANNED'),'NOT_PLANNED')
  assert.equal(availabilityStatus('LIMITED'),'LIMITED')
  assert.equal(availabilityStatus('FULL'),'FULL')
  assert.equal(availabilityStatus('DEPARTED'),'UNAVAILABLE')
  assert.equal(availabilityLabel('AVAILABLE'),'Available')
  assert.match(availabilityReason('AVAILABLE'),/published it as open/)
  assert.match(availabilityReason('AVAILABLE'),/approval and allocation/)
  assert.equal(availabilityLabel('RESERVED'),'Vehicle fully reserved')
  assert.equal(availabilityLabel('DEPARTED'),'Departure closed')
  assert.equal(availabilityLabel('NOT_PLANNED'),'Not planned yet')
  assert.equal(availabilityLabel('unknown'),'Unavailable')
  assert.equal(availabilityLabel('NEEDS_REVIEW'),'Needs review')
  assert.match(availabilityReason('NEEDS_REVIEW'),/changed after publication/)
  assert.equal(availabilityBookingCount({trips:[{max_stops:4,remaining_stops:4}],reservations:[]}),0)
  assert.equal(availabilityBookingCount({trips:[{max_stops:4,remaining_stops:3}],reservations:[{id:'1'}]}),2)
})

test('only Logistics and Management can publish departure labels; Not planned is never promised capacity',async()=>{
  const {canPublishDepartureStatus}=await import('../src/model.js')
  for(const role of ['LOGISTICS','MANAGEMENT'])assert.equal(canPublishDepartureStatus(role),true)
  for(const role of ['SALES','PROCUREMENT','PRODUCT','ADMIN','DRIVER'])assert.equal(canPublishDepartureStatus(role),false)
  assert.match(availabilityReason('NOT_PLANNED'),/does not mean capacity is available/)
})

test('Logistics packaging payload stays separate from requester estimated weight',()=>{
  const form=new FormData();form.set('shipment_weight_kg','1');form.set('destination_region','Selangor');form.set('transport_service_code','OWN');
  form.set('packages_json',JSON.stringify([{unit:'BX',quantity:'3',gross_weight_kg:'10',net_weight_kg:'8',length_cm:'50',width_cm:'40',height_cm:'30'},{unit:'CTN',quantity:'2',gross_weight_kg:'0.1',net_weight_kg:''}]));
  const result=deliveryPayload(form,'NORMAL');
  assert.equal(result.shipment_weight_kg,1);assert.equal(Object.hasOwn(result,'packages'),false);
  const packages=packagingPayload(JSON.parse(form.get('packages_json')));
  assert.equal(packages[0].quantity,3);
  assert.equal(packages[0].unit,'BX');assert.equal(Object.hasOwn(packages[1],'net_weight_kg'),false);
  assert.equal(result.destination_region,'Selangor');assert.equal(result.transport_service_code,'OWN');
});

test('Logistics can manage resources without Management configuration permissions',()=>{
  for(const role of ['LOGISTICS','MANAGEMENT','ADMIN']) assert.equal(canManageResources(role),true)
  for(const role of ['SALES','PROCUREMENT','PRODUCT','DRIVER']) assert.equal(canManageResources(role),false)
  assert.equal(isManager('LOGISTICS'),false)
})

test('weekly schedule uses Monday to Sunday across month and year boundaries', () => {
  assert.equal(weekStart('2026-10-18'), '2026-10-12')
  assert.equal(weekStart('2026-10-19'), '2026-10-19')
  assert.equal(weekStart('2027-01-01'), '2026-12-28')
  assert.equal(shiftDate('2026-12-28',6), '2027-01-03')
  assert.equal(shiftDate('2028-02-28',1), '2028-02-29')
})

test('submission allowlist excludes client identity, cost and status', () => {
  const form = new FormData()
  for (const [key, value] of Object.entries({customer_name: ' Example ', requested_date: '2026-10-15', shipment_weight_kg: '10', preferred_run: 'AFTERNOON', requested_by: '99', role: 'ADMIN', estimated_cost_rm: '1', status: 'APPROVED'})) form.set(key, value)
  const body = deliveryPayload(form, 'NORMAL')
  assert.equal(body.customer_name, 'Example'); assert.equal(body.shipment_weight_kg, 10); assert.equal(body.preferred_run, 'AFTERNOON')
  for (const name of ['requested_by', 'role', 'estimated_cost_rm', 'status']) assert.equal(Object.hasOwn(body, name), false)
  assert.equal(Object.hasOwn(deliveryPayload(form, 'PROJECT'), 'preferred_run'), false)
})
test('Malaysia date and local schedule conversion preserve timezone across midnight', () => {
  assert.equal(malaysiaDate('2026-10-14T17:00:00Z'), '2026-10-15')
  assert.equal(timestamp('2026-10-15T10:00'), '2026-10-15T10:00:00+08:00')
  assert.throws(() => timestamp('2026-10-15T10:00Z'))
})
test('legacy workflow conditions survive visual-editor conversion', () => {
  assert.deepEqual(buildConditions(conditionDraft({delivery_type: 'NORMAL', cost_gte: 500})), {all: [{field: 'delivery_type', op: 'eq', value: 'NORMAL'}, {field: 'estimated_cost_rm', op: 'gte', value: 500}]})
  assert.deepEqual(buildConditions(conditionDraft({})), {})
  assert.throws(() => buildConditions({all: [{field: 'estimated_cost_rm', op: 'gte', value: ''}], any: []}), /value/)
  assert.deepEqual(buildConditions({all: [{field: 'shipment_weight_kg', op: 'in', value: '10\n20'}], any: [{field: 'customer_contact_phone', op: 'exists', value: 'false'}]}), {all: [{field: 'shipment_weight_kg', op: 'in', value: [10, 20]}], any: [{field: 'customer_contact_phone', op: 'exists', value: false}]})
  const membership = {all: [{field: 'delivery_zone', op: 'in', value: ['Kuala Lumpur, Selangor', 'Penang']}]}
  assert.deepEqual(buildConditions(conditionDraft(membership)), membership)
})
test('record filters intersect instead of broadening the result', () => {
  const rows = [{id: '1', customer_name: 'Example', status: 'APPROVED', delivery_type: 'PROJECT', requested_date: '2026-10-15'}, {id: '2', customer_name: 'Other', status: 'PENDING', delivery_type: 'NORMAL', requested_date: '2026-10-14'}]
  assert.deepEqual(filterRequests(rows, {search: 'EXAM', status: 'APPROVED', type: 'PROJECT', date: '2026-10-15'}), [rows[0]])
  assert.equal(filterRequests(rows, {status: 'PENDING', date: '2026-10-15'}).length, 0)
})
test('frontend permissions distinguish requester, operational and management users', () => {
  for (const role of ['SALES', 'PRODUCT', 'PROCUREMENT']) {assert.ok(isRequester(role)); assert.ok(!isManager(role)); assert.ok(!isOperational(role))}
  assert.ok(isOperational('LOGISTICS')); assert.ok(!isManager('LOGISTICS')); assert.ok(isManager('ADMIN')); assert.ok(!isOperational('DRIVER'))
})
test('API uses bearer headers and reports server validation messages', async () => {
  let sent
  const api = createApi('synthetic-token', () => {}, async (url, options) => {sent = {url, options}; return new Response(JSON.stringify({error: 'Overlapping schedule'}), {status: 409})})
  await assert.rejects(api.request('/requests/1/schedule', {method: 'POST', body: {vehicle_id: '1'}}), error => error.status === 409 && error.message === 'Overlapping schedule')
  assert.equal(sent.options.headers.Authorization, 'Bearer synthetic-token'); assert.equal(sent.url, '/api/requests/1/schedule')
})
test('API expires the session only on 401, not business-rule rejection', async () => {
  let expired = 0
  for (const status of [422, 401]) {
    const api = createApi('synthetic-token', () => expired++, async () => new Response(JSON.stringify({error: 'Blocked'}), {status}))
    await assert.rejects(api.request('/me'))
  }
  assert.equal(expired, 1)
})
test('API pagination includes later pages and rejects a repeated cursor', async () => {
  const responses = [{requests: [{id: '1'}], next_after: '1'}, {requests: [{id: '2'}], next_after: null}]
  const api = createApi('synthetic-token', () => {}, async () => new Response(JSON.stringify(responses.shift())))
  assert.deepEqual(await api.collection('/requests', 'requests'), [{id: '1'}, {id: '2'}])
  const stuck = createApi('synthetic-token', () => {}, async () => new Response(JSON.stringify({requests: [{id: '1'}], next_after: '1'})))
  await assert.rejects(stuck.collection('/requests', 'requests'), /advance/)
})
