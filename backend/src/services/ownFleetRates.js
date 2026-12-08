import {bodyObject, date, number, text} from '../validation.js';
import {check} from '../errors.js';
import {CONFIG_LOCK, transaction} from './deliveries.js';
import {audit} from './configuration.js';

const classes = ['1', '3', '7.5'];
function decimal(value, name, maximum) {
  check(typeof value === 'string' && /^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(value), 400, `Enter ${name} as a nonnegative decimal`);
  const [whole, fraction = ''] = value.split('.');
  const cents = BigInt(whole)*100n + BigInt(fraction.padEnd(2,'0'));
  check(cents <= maximum, 400, `${name} exceeds the supported range`);
  return cents;
}
const money = cents => `${cents/100n}.${String(cents%100n).padStart(2,'0')}`;
const amount = (value, name) => money(decimal(value, name, 9999999999n));

export function rateCardInput(body) {
  bodyObject(body, ['origin','currency','effective_from','is_active','additional_address_rm','attendant_rm','sst_percent','source','destinations']);
  check(body.origin==='Subang' && body.currency==='MYR',400,'This rate card uses Subang departures and RM');
  check(typeof body.is_active==='boolean',400,'Choose whether this rate card is enabled');
  check(Array.isArray(body.destinations) && body.destinations.length>0 && body.destinations.length<=100,400,'Provide 1–100 destinations');
  const regions = new Set(), names = new Set();
  const destinations = body.destinations.map(destination => {
    bodyObject(destination, ['name','regions','rates']);
    const name = text(destination.name,'Destination',100);
    check(!names.has(name.toLowerCase()),400,'Destination names must be unique');
    names.add(name.toLowerCase());
    check(Array.isArray(destination.regions) && destination.regions.length>0 && destination.regions.length<=50,400,'Map at least one state / region per destination');
    const mapped = destination.regions.map(region => {
      const saved = text(region,'State / region',100);
      check(!regions.has(saved.toLowerCase()),400,'Each state / region can map to only one destination');
      regions.add(saved.toLowerCase());
      return saved;
    });
    bodyObject(destination.rates,classes);
    const rates = Object.fromEntries(classes.map(key => [key,amount(destination.rates[key], `${key}-tonne rate`)]));
    return {name, regions:mapped, rates};
  });
  return {origin:'Subang',currency:'MYR',effective_from:date(body.effective_from),is_active:body.is_active,
    source:text(body.source,'Rate source',200),
    additional_address_rm:amount(body.additional_address_rm,'Additional address fee'),
    attendant_rm:amount(body.attendant_rm,'Attendant fee'),
    sst_percent:money(decimal(body.sst_percent,'SST percent',10000n)),destinations};
}

export async function fleetRateCard(db) {
  return (await db.query('SELECT version,card,updated_at FROM own_fleet_rate_cards WHERE id=1')).rows[0];
}

export async function saveFleetRateCard(pool,actor,body) {
  bodyObject(body,['version','card']);
  const version=number(body.version,'Rate version',1,2147483646,0),card=rateCardInput(body.card);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    check((await db.query("SELECT 1 FROM app_users WHERE id=$1 AND is_active AND role IN ('MANAGEMENT','ADMIN') FOR SHARE",[actor.id])).rowCount,403,'Management / Admin access required');
    const before=await fleetRateCard(db);
    check(before?.version===version,409,'Rates changed. Reload before saving');
    const saved=(await db.query('UPDATE own_fleet_rate_cards SET card=$1,version=version+1,updated_by=$2,updated_at=NOW() WHERE id=1 RETURNING version,card,updated_at',
      [JSON.stringify(card),actor.id])).rows[0];
    await audit(db,actor,'own_fleet_rates','1',before,saved);
    return saved;
  });
}

export function fleetPricingInput(body) {
  bodyObject(body,['rate_version','origin','tonnage','additional_addresses','attendants']);
  check(body.origin==='Subang',400,'Confirm that this trip starts from Subang');
  check(classes.includes(body.tonnage),400,'Choose 1, 3 or 7.5 tonnes');
  return {rate_version:number(body.rate_version,'Rate version',1,2147483646,0),origin:'Subang',tonnage:body.tonnage,
    additional_addresses:number(body.additional_addresses,'Additional addresses',0,9999,0),
    attendants:number(body.attendants,'Attendants',0,9999,0)};
}

export function calculateFleetEstimate(record,region,input,today) {
  const {version,card}=record;
  check(version===input.rate_version,409,'Rates changed. Reload before estimating');
  check(card.is_active && card.effective_from<=today,422,'Own-fleet rates are not active for today');
  const destination=card.destinations.find(row=>row.regions.some(name=>name.toLowerCase()===region?.trim().toLowerCase()));
  check(destination,422,'No own-fleet rate is configured for this destination region');
  const base=decimal(destination.rates[input.tonnage],'Base fee',9999999999n);
  const addressRate=decimal(card.additional_address_rm,'Additional address fee',9999999999n);
  const attendantRate=decimal(card.attendant_rm,'Attendant fee',9999999999n);
  const addresses=addressRate*BigInt(input.additional_addresses),attendants=attendantRate*BigInt(input.attendants);
  const subtotal=base+addresses+attendants;
  const tax=(subtotal*decimal(card.sst_percent,'SST percent',10000n)+5000n)/10000n;
  check(subtotal+tax<=999999999999n,422,'Estimated total exceeds supported range');
  return {...input,destination:destination.name,destination_region:region,currency:'MYR',source:card.source,effective_from:card.effective_from,
    base_rm:money(base),additional_address_rate_rm:money(addressRate),additional_addresses_rm:money(addresses),
    attendant_rate_rm:money(attendantRate),attendants_rm:money(attendants),
    subtotal_rm:money(subtotal),sst_percent:card.sst_percent,sst_rm:money(tax),total_rm:money(subtotal+tax),
    basis:'One vehicle / trip, including one driver. Additional addresses exclude the first destination. Attendants are charged per person per trip.',
    limitations:'Final charges may vary with final weight, dimensional weight, packaging, outskirts, equipment or other extras.'};
}

export async function estimateOwnFleet(db,region,input) {
  const today=(await db.query("SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD') AS today")).rows[0].today;
  return calculateFleetEstimate(await fleetRateCard(db),region,input,today);
}
