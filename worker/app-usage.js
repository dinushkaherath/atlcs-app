import {usagePages,usageLabel} from '../public/usage-pages.js';
import {csvRows} from '../public/csv.js';
import {json,payload,groupId} from './http.js';
import {RequestError} from './common.js';
import {digest} from './identity-crypto.js';
import {communityLimit} from './rate-limits.js';
import {requireManagement} from './roles.js';

export async function recordUsage(request,db){
  let {device,events}=await payload(request,12000);
  if(typeof device!=='string'||!groupId.test(device)||!Array.isArray(events)||!events.length||events.length>40)
    throw new RequestError('Invalid usage batch.');
  const now=Date.now();
  const launches=events.filter(event=>event&&typeof event==='object'&&'launch' in event);
  for(const event of launches){
    if(!groupId.test(event.id)||!['cached','first'].includes(event.kind)||!Number.isSafeInteger(event.launch)||event.launch<0||event.launch>120000||
      !Number.isSafeInteger(event.time)||event.time<0||event.time>now+300000)throw new RequestError('Invalid usage event.');
  }
  events=events.filter(event=>!launches.includes(event));
  for(const event of events){
    if(!event||!groupId.test(event.id)||!usagePages.has(event.page)||
      !['visit','shown','opened','completed'].includes(event.action)||(event.action==='completed'&&event.page!=='rsvp')||
      !Number.isSafeInteger(event.time)||event.time<0||event.time>now+300000)throw new RequestError('Invalid usage event.');
  }
  const visitor=await digest('acs-app-usage:'+device);
  if(request.headers.get('CF-Connecting-IP'))await communityLimit(request,db,visitor,'app-usage',300,1000);
  const insert=db.prepare('INSERT INTO app_usage(id,visitor,day,page,action) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING');
  const launch=db.prepare('INSERT INTO app_launches(id,day,kind,ms) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING');
  const day=time=>new Date(time).toISOString().slice(0,10);
  const writes=[...events.map(e=>insert.bind(e.id,visitor,day(e.time),e.page,e.action)),
    ...launches.map(e=>launch.bind(e.id,day(e.time),e.kind,e.launch))];
  // Launch times are kept for 120 days, beyond the longest report.
  if(launches.length)writes.push(db.prepare('DELETE FROM app_launches WHERE day<?').bind(day(now-120*86400000)));
  if(writes.length)await db.batch(writes);
  return json({ok:true});
}

export async function usageReport(request,db,identity){
  requireManagement(identity);
  const params=new URL(request.url).searchParams;
  const days=Number(params.get('days')??30);
  if(![7,30,90].includes(days))throw new RequestError('Choose a supported reporting period.');
  const from=new Date(Date.now()-(days-1)*86400000).toISOString().slice(0,10);
  const {results}=await db.prepare(`WITH browsers AS (
    SELECT page,visitor,SUM(action='visit') visits,COUNT(DISTINCT CASE WHEN action='visit' THEN day END) days,
    SUM(action='shown') shown,SUM(action='opened') opened,SUM(action='completed') completed
    FROM app_usage WHERE day>=? GROUP BY page,visitor)
    SELECT page,SUM(visits) visits,SUM(visits>0) browsers,SUM(days>1) AS "returning",
    SUM(shown) shown,SUM(opened) opened,SUM(completed) completed FROM browsers GROUP BY page`).bind(from).all();
  const metrics=['visits','browsers','returning','shown','opened','completed'];
  const rows=Array.from(usagePages,([page,group])=>{
    const result=results.find(r=>r.page===page);
    return {group,label:usageLabel(page),...Object.fromEntries(metrics.map(k=>[k,result?.[k]??0]))};
  });
  // Launch times: how long the app took to show its first page, opened from the device's saved copy
  // (cached) or downloaded (first launch, or after the saved copy was cleared).
  const launches={};
  for(const kind of ['cached','first']){
    const {results:times}=await db.prepare('SELECT ms FROM app_launches WHERE day>=? AND kind=? ORDER BY ms LIMIT 50000').bind(from,kind).all();
    const at=share=>times.length?times[Math.min(times.length-1,Math.floor(share*times.length))].ms:null;
    launches[kind]={count:times.length,median:at(0.5),p75:at(0.75),p90:at(0.9)};
  }
  if(params.get('format')==='csv')return new Response(csvRows([['Section','Page','Visits','Browsers','Returning browsers','Shortcut views','Shortcut clicks','Completions'],...rows.map(r=>[r.group,r.label,...metrics.map(k=>r[k])])]),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="acs-app-usage.csv"','Cache-Control':'private, no-store'}});
  return json({from,rows,launches});
}
