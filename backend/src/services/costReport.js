const cents=value=>{const [whole,fraction='']=value.split('.');return BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));};
const money=value=>`${value<0n?'-':''}${(value<0n?-value:value)/100n}.${((value<0n?-value:value)%100n).toString().padStart(2,'0')}`;
const sum=values=>values.length?money(values.reduce((total,value)=>total+cents(value),0n)):null;

export function costReport(requests,attempts) {
  const byRequest=new Map();
  for(const row of attempts){const group=byRequest.get(row.request_id)??[];group.push(row);byRequest.set(row.request_id,group);}
  const details=requests.map(row=>{
    const schedules=byRequest.get(row.request_id)??[],recorded=schedules.filter(s=>s.actual_cost_rm!==null);
    const comparable=row.eligible&&row.completed&&schedules.length>0&&recorded.length===schedules.length&&row.estimated_cost_rm!==null;
    const actual=sum(recorded.map(s=>s.actual_cost_rm));
    return {...row,attempt_count:schedules.length,recorded_attempts:recorded.length,missing_attempt_costs:schedules.length-recorded.length,
      known_actual_cost_rm:actual,comparable,variance_rm:comparable?money(cents(actual)-cents(row.estimated_cost_rm)):null};
  });
  const eligible=details.filter(r=>r.eligible),eligibleIds=new Set(eligible.map(r=>r.request_id));
  const included=attempts.filter(s=>eligibleIds.has(s.request_id)),recorded=included.filter(s=>s.actual_cost_rm!==null),excluded=attempts.filter(s=>!eligibleIds.has(s.request_id)&&s.actual_cost_rm!==null);
  const comparable=eligible.filter(r=>r.comparable),actual=sum(comparable.map(r=>r.known_actual_cost_rm)),estimated=sum(comparable.map(r=>r.estimated_cost_rm));
  return {basis:'Requested delivery dates, inclusive, Asia/Kuala_Lumpur. Main totals use PENDING/APPROVED requests, matching request metrics. All attempts on each request are included, including cancelled/failed attempts and retries, even when scheduled outside the period.',
    comparison_basis:'Variance = actual minus estimate, only for fully completed requests with an estimate and a recorded cost for every attempt. Each request estimate is counted once, not once per DO. This is not a savings measure.',
    known_actual_cost_rm:sum(recorded.map(s=>s.actual_cost_rm)),recorded_attempts:recorded.length,missing_attempt_costs:included.length-recorded.length,
    unscheduled_requests:eligible.filter(r=>!r.attempt_count).length,comparable_requests:comparable.length,comparable_estimated_cost_rm:estimated,comparable_actual_cost_rm:actual,
    variance_rm:actual===null?null:money(cents(actual)-cents(estimated)),excluded_recorded_attempts:excluded.length,excluded_actual_cost_rm:sum(excluded.map(s=>s.actual_cost_rm)),
    requests:details,attempts};
}
