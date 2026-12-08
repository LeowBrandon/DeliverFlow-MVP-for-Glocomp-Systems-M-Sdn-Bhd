import {requestFixture,projectFixture} from './helpers/projectFixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesConditions, enforcePolicies, validateConditions, validateActions } from '../src/services/rules.js';
import { requestInput, scheduleInput, packageInput, purchaseOrderInput } from '../src/validation.js';
import { configInput } from '../src/services/configuration.js';
import { migrationChecksums } from '../src/services/migrationChecksum.js';

test('migration integrity tolerates LF/CRLF checkout conversion but rejects SQL changes', () => {
  const lf = migrationChecksums('SELECT 1;\nSELECT 2;\n');
  const crlf = migrationChecksums('SELECT 1;\r\nSELECT 2;\r\n');
  assert.equal(lf.canonical, crlf.canonical);
  assert.ok(lf.compatible.has(crlf.canonical));
  assert.ok(!lf.compatible.has(migrationChecksums('SELECT 3;\nSELECT 2;\n').canonical));
});

const request = {so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_name: 'Demo', delivery_address: 'KL', delivery_type: 'NORMAL', requested_date: '2026-11-01', preferred_run: 'MORNING', shipment_weight_kg: 10};
test('Glocomp supplier POs are optional, trimmed and deduplicated without splitting identifiers',()=>{
  assert.deepEqual(purchaseOrderInput({po_numbers:[' PO 1061443 ','po 1061443','PO/2026,001']}),{po_numbers:['PO 1061443','PO/2026,001'],po_number:'PO 1061443'});
  assert.deepEqual(purchaseOrderInput({}),{po_numbers:[],po_number:null});
  assert.deepEqual(purchaseOrderInput({po_number:' PO-OLD '}),{po_numbers:['PO-OLD'],po_number:'PO-OLD'});
  for(const po_numbers of [null,{},'PO',[null],[''],[123],[['x']],Array(51).fill('PO'),['x'.repeat(101)]])assert.throws(()=>purchaseOrderInput({po_numbers}));
  assert.throws(()=>purchaseOrderInput({po_numbers:[],po_number:'PO-MIXED'}),/not both/);
});
test('R015 requires a contact phone for Normal and Project requests and trims valid contacts',()=>{
  for(const delivery_type of ['NORMAL','PROJECT']) {
    for(const customer_contact_phone of [undefined,null,'','   ',12345678,'1'.repeat(31)]) {
      assert.throws(()=>requestInput({...request,delivery_type,customer_contact_phone}),/Contact phone/);
    }
    for(const phone of ['03-1234 5678','0123456789','+65 6123 4567']) {
      assert.equal(requestInput(requestFixture({...request,delivery_type,customer_contact_phone:` ${phone} `})).customer_contact_phone,phone);
    }
  }
});

test('requester estimate is independent of Logistics packaging; package rows validate dimensions/units/net weight',()=>{
  const packages=[{unit:'BX',quantity:3,gross_weight_kg:10,net_weight_kg:8,length_cm:50,width_cm:40,height_cm:30},{unit:'PL',quantity:2,gross_weight_kg:0.1}];
  assert.equal(requestInput(request).shipment_weight_kg,10);
  assert.deepEqual(packageInput(packages),packages);
  assert.throws(()=>requestInput({...request,packages}),/server-controlled/);
  assert.throws(()=>requestInput({...request,shipment_weight_kg:undefined}));
  for(const patch of [{unit:'OTHER'},{quantity:0},{quantity:1.5},{gross_weight_kg:-1},{net_weight_kg:11},{length_cm:1,width_cm:undefined,height_cm:undefined},{role:'ADMIN'}]) assert.throws(()=>packageInput([{...packages[0],...patch}]));
  assert.throws(()=>packageInput(null));
});
test('request rejects client identity, cost, state and unknown properties', () => {
  for (const key of ['role', 'requested_by', 'estimated_cost_rm', 'status', '__proto_value']) assert.throws(() => requestInput({...request, [key]: 'fake'}), /server-controlled/);
  assert.equal(requestInput(request).priority, 'NORMAL');
});
test('request validates date, mandatory normal run and weight precision', () => {
  for (const patch of [{requested_date: '2026-02-30'}, {preferred_run: null}, {shipment_weight_kg: 0}, {shipment_weight_kg: '10'}, {shipment_weight_kg: 1.123}]) assert.throws(() => requestInput({...request, ...patch}));
  assert.equal(requestInput(requestFixture({...request, delivery_type: 'PROJECT', preferred_run: null})).delivery_type, 'PROJECT');
});
for (const [op, value, match] of [['eq', 10, true], ['ne', 10, false], ['gt', 9, true], ['gte', 10, true], ['lt', 10, false], ['lte', 10, true], ['in', [10, 20], true], ['not_in', [10], false], ['exists', true, true]]) {
  test(`typed rule operator ${op}`, () => {
    assert.equal(matchesConditions({all: [{field: 'shipment_weight_kg', op, value}]}, request), match);
    assert.equal(matchesConditions({all: [{field: 'shipment_weight_kg', op, value}]}, {}), false);
  });
}
test('legacy cost thresholds, ALL/ANY and empty catch-all', () => {
  assert.equal(matchesConditions({delivery_type: 'NORMAL', cost_gte: 500}, {...request, estimated_cost_rm: '500.00'}), true);
  assert.equal(matchesConditions({cost_lt: 500}, {...request, estimated_cost_rm: null}), false);
  assert.equal(matchesConditions({any: [{field: 'urgency', op: 'eq', value: 'URGENT'}, {field: 'delivery_type', op: 'eq', value: 'NORMAL'}]}, request), true);
  assert.equal(matchesConditions({}, request), true);
});
test('unsupported and malformed rules fail closed', () => {
  for (const rule of [{unknown: true}, {all: []}, {all: [{field: 'role', op: 'eq', value: 'ADMIN'}]}, {all: [{field: 'urgency', op: 'gt', value: 'X'}]}, {cost_lt: '500'}, {all: [{field: '__proto__', op: 'exists', value: true}]}]) assert.throws(() => validateConditions(rule));
  assert.throws(() => validateActions({type: 'RUN_SCRIPT', message: 'bad'}));
});
test('REJECT and REQUIRE policies', () => {
  assert.throws(() => enforcePolicies([{conditions: {}, actions: {type: 'REJECT', message: 'Blocked'}}], request), /Blocked/);
  assert.throws(() => enforcePolicies([{conditions: {}, actions: {type: 'REQUIRE', fields: ['customer_contact_phone'], message: 'Phone required'}}], {...request,customer_contact_phone:null}), /Phone required/);
  enforcePolicies([{conditions: {}, actions: {type: 'REQUIRE', fields: ['shipment_weight_kg'], message: 'Weight required'}}], request);
});
test('configuration requires real booleans, at least one required step, unique role/level', () => {
  const cfg = {name: 'Test', priority: 1, is_active: true, conditions: {}, steps: [{step_order: 1, approver_role: 'LOGISTICS', is_required: true}]};
  assert.equal(configInput('workflows', cfg).steps.length, 1);
  for (const patch of [{is_active: 'true'}, {steps: []}, {steps: [...cfg.steps, ...cfg.steps]}, {steps: [{...cfg.steps[0], is_required: false}]}]) assert.throws(() => configInput('workflows', {...cfg, ...patch}));
});
test('Malaysia normal departures and flexible project intervals', () => {
  const input = {vehicle_id: '1', scheduled_start: '2026-11-01T10:00:00+08:00', scheduled_end: '2026-11-01T12:00:00+08:00'};
  assert.equal(scheduleInput(input, request).start.toISOString(), '2026-11-01T02:00:00.000Z');
  assert.throws(() => scheduleInput({...input, scheduled_start: '2026-11-01T11:00:00+08:00'}, request), /Normal departures/);
  assert.throws(() => scheduleInput({...input, scheduled_start: '2026-11-01T10:00:00'}, request), /timezone/);
  assert.throws(() => scheduleInput({...input, scheduled_end: input.scheduled_start}, request), /interval/);
  assert.ok(scheduleInput({...input, scheduled_start: '2026-11-01T11:15:00+08:00', scheduled_end: '2026-11-03T16:00:00+08:00'}, {...request, delivery_type: 'PROJECT'}));
});


test('Project/Event intake requires a site, ordered timezone access window and site PIC; Normal remains independent',()=>{
 const body=requestFixture({...request,delivery_type:'PROJECT',preferred_run:null});
 const valid=requestInput(body);assert.equal(valid.project_details.site_name,'Synthetic test site');assert.equal(valid.project_details.access_start,'2026-11-01T00:00:00.000Z');assert.equal(valid.customer_contact_name,'Synthetic site PIC');
 for(const patch of [{project_details:undefined},{project_details:null},{project_details:[]},{customer_contact_name:''},{customer_contact_name:undefined}])assert.throws(()=>requestInput({...body,...patch}));
 for(const patch of [{site_name:''},{site_name:'x'.repeat(201)},{access_start:'2026-11-01T08:00:00'},{access_end:'2026-11-01T08:00:00+08:00'},{access_end:'2026-10-31T18:00:00+08:00'},{access_start:'2026-02-30T08:00:00+08:00'},{requested_manpower:-1},{requested_manpower:1.5},{requested_manpower:'2'},{requested_equipment:'x'.repeat(1001)},{confirmed_manpower:2},{role:'ADMIN'}])assert.throws(()=>requestInput({...body,project_details:{...body.project_details,...patch}}));
 const unknown=requestInput({...body,project_details:{...body.project_details,requested_manpower:null,requested_equipment:''}});assert.equal(unknown.project_details.requested_manpower,null);assert.equal(unknown.project_details.requested_equipment,null);
 assert.equal(requestInput({...body,project_details:{...body.project_details,requested_manpower:0}}).project_details.requested_manpower,0);
 assert.equal(requestInput(request).project_details,null);assert.throws(()=>requestInput({...request,project_details:projectFixture()}),/only for Project/);
});
