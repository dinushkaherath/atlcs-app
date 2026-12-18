import {publishedRecording} from './media-visibility.js';
import {groupId,json,payload} from './http.js';
import {RequestError} from './common.js';
import {requireManagement} from './roles.js';
import {communityLimit} from './rate-limits.js';
import {csvRows} from '../public/csv.js';

export async function recordMediaAnalytics(request,db){
  const {id,recording,device,source,started,seconds,played,completed,download=false}=await payload(request);
  if(![id,recording,device].every(x=>typeof x==='string'&&groupId.test(x))||
    !['audio','video','youtube'].includes(source)||!Number.isSafeInteger(started)||started<0||started>Date.now()+300000||
    !Number.isFinite(seconds)||seconds<0||seconds>86400*7||typeof played!=='boolean'||typeof completed!=='boolean'||
    typeof download!=='boolean'||(download?(played||completed||seconds!==0||source==='youtube'):(!played||seconds<=0)))
    throw new RequestError('Invalid analytics measurement.');
  // Store a pseudonymous browser identifier, never an account identifier or IP.
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('acs-media:'+device));
  const visitor=Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('');
  if(request.headers.get('CF-Connecting-IP'))await communityLimit(request,db,visitor,'media-analytics',300,1000);
  await db.prepare(`INSERT INTO media_analytics(id,recording,visitor,source,started,seconds,played,completed,download)
    SELECT ?,id,?,?,?,?,?,?,? FROM media_items WHERE id=? AND ${publishedRecording()}
    ON CONFLICT(id) DO UPDATE SET seconds=MAX(seconds,excluded.seconds),completed=MAX(completed,excluded.completed)
    WHERE recording=excluded.recording AND visitor=excluded.visitor AND source=excluded.source AND started=excluded.started AND download=excluded.download`)
    .bind(id,visitor,source,started,seconds,Number(played),Number(completed),Number(download),recording,Date.now()).run();
  return json({ok:true});
}
const totals=`SUM(played) AS plays,COUNT(DISTINCT CASE WHEN played=1 THEN visitor END) AS listeners,
  ROUND(SUM(seconds)) AS seconds,SUM(completed) AS completed,SUM(download) AS downloads`;
export async function mediaAnalyticsReport(request,db,identity){
  requireManagement(identity);
  const params=new URL(request.url).searchParams;
  const parse=value=>value===null?null:/^\d{4}-\d{2}-\d{2}$/.test(value)?Date.parse(value+'T00:00:00Z'):NaN;
  const from=parse(params.get('from'))??0,to=(parse(params.get('to'))??Date.now())+86400000;
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to)throw new RequestError('Choose a valid date range.');
  const base=`WITH filtered AS (SELECT a.*,m.title,m.collection FROM media_analytics a JOIN media_items m ON m.id=a.recording WHERE started>=? AND started<?)`;
  const queries=[
    `SELECT ${totals} FROM filtered`,
    `SELECT date(started/1000,'unixepoch') AS label,${totals} FROM filtered GROUP BY label ORDER BY label`,
    `SELECT recording AS id,title AS label,${totals} FROM filtered GROUP BY recording ORDER BY plays DESC,downloads DESC,label`,
    `SELECT collection AS label,${totals} FROM filtered GROUP BY collection ORDER BY plays DESC,downloads DESC,label`,
    `SELECT c.title AS label,c.id,${totals} FROM filtered f JOIN curated_media_collections c ON EXISTS
      (SELECT 1 FROM json_each(c.entries) e WHERE (e.value->>'kind'='recording' AND e.value->>'value'=f.recording) OR (e.value->>'kind'='series' AND e.value->>'value'=f.collection))
      GROUP BY c.id ORDER BY plays DESC,downloads DESC,label`,
    `SELECT recording AS id,title AS label,source,${totals} FROM filtered GROUP BY recording,source ORDER BY plays DESC,downloads DESC,label`
  ];
  const [summary,days,recordings,series,collections,sources]=await db.batch(queries.map(q=>db.prepare(base+' '+q).bind(from,to)));
  const report={summary:summary.results[0],days:days.results,recordings:recordings.results,series:series.results,collections:collections.results,sources:sources.results};
  if(params.get('format')==='csv'){
    const rows=[['Group','Name','Source','Plays','Unique browsers','Listening seconds','Completed','Downloads']];
    for(const [kind,entries] of Object.entries({...report,summary:[{label:'All media',...report.summary}]}))
      for(const row of entries)rows.push([kind,row.label,row.source,row.plays??0,row.listeners??0,row.seconds??0,row.completed??0,row.downloads??0]);
    return new Response('\uFEFF'+csvRows(rows),{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="acs-media-analytics.csv"','Cache-Control':'private, no-store'}});
  }
  return json(report);
}
