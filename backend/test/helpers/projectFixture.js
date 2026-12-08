// Explicit synthetic site details for existing API tests. Production never
// supplies default site/PIC data for a requester.
export const projectFixture=(date='2036-02-02')=>({site_name:'Synthetic test site',access_start:date+'T08:00:00+08:00',access_end:date+'T18:00:00+08:00',requested_manpower:2,requested_equipment:'Synthetic trolley requirement'});
export function requestFixture(body) {
  if(body.delivery_type==='PROJECT')return {customer_contact_name:'Synthetic site PIC',project_details:projectFixture(body.requested_date),...body};
  const {project_details,...normal}=body;return normal;
}
