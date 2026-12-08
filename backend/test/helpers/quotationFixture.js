import assert from 'node:assert/strict';
import {quoteContext} from '../../src/services/outsourcingQuotes.js';

// Existing reservation regression tests explicitly obtain a synthetic Management
// approval through the real API. This helper is never imported by application code.
export async function approveQuotationFixture(db,root,tokens,requestId,allocation) {
 const context=await quoteContext(db,allocation.id);if(!context.available)return;
 const call=async(role,path,body)=>{const r=await fetch(root+'/api'+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined}),data=await r.json();assert.ok(r.ok,data.error??r.status);return data;};
 const latest=(await call('LOGISTICS',`/outsourcing-quotes?request_id=${requestId}&allocation_id=${allocation.id}&limit=1`)).quotes[0];
 if(latest?.status==='APPROVED'&&(await call('LOGISTICS',`/outsourcing-quotes/${latest.id}`)).usable)return;
 const q=await call('LOGISTICS',`/requests/${requestId}/outsourcing-quotes`,{allocation_id:allocation.id,allocation_version:context.allocation.version,expected_quote_id:latest?.id??null,amount_rm:'123.45',valid_until:'2099-12-31',quotation_reference:'SYNTHETIC-REGRESSION-QUOTE'});
 const detail=await call('MANAGEMENT',`/outsourcing-quotes/${q.id}`);await call('MANAGEMENT',`/outsourcing-quotes/${q.id}/decision`,{decision:'APPROVED',expected_revision:detail.revision,remarks:'Synthetic Management fixture approval'});
}
