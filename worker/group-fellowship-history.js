import {RequestError} from './common.js';
import {groupId,json} from './http.js';
import {prayerCounts} from './group-prayers.js';
import {pollVoteRows,presentPoll} from './group-polls.js';

const pageSize=20;

export async function fellowshipHistory(request,db,id,user){
  const params=new URL(request.url).searchParams;
  const kind=params.get('history'),query=(params.get('q')??'').trim();
  const before=params.get('before'),beforeId=params.get('beforeId'),item=params.get('item');
  if(!['prayer','poll'].includes(kind)||query.length>120||
    (before===null)!==(beforeId===null)||
    (before!==null&&(!/^\d+$/.test(before)||!Number.isSafeInteger(Number(before))||!groupId.test(beforeId)))||
    (item!==null&&(!groupId.test(item)||before!==null)))throw new RequestError('Invalid history request.');
  const prayer=kind==='prayer';
  const table=prayer?'group_prayers':'group_polls';
  const fields=prayer?`p.id,p.body,p.created,p.answered_at AS answeredAt,p.user_id=? AS mine,${prayerCounts('p.id','?')} AS counts`:'p.*';
  const args=prayer?[user,user,id]:[id];
  const filters=['p.group_id=?'];
  if(query){
    filters.push(prayer?`(instr(lower(p.body),lower(?))>0 OR instr(lower(COALESCE(f.name,'')),lower(?))>0)`:
      `(instr(lower(p.question),lower(?))>0 OR EXISTS(SELECT 1 FROM json_each(p.options) WHERE instr(lower(value),lower(?))>0)
      OR instr(lower(COALESCE(f.name,'')),lower(?))>0)`);
    args.push(query,query);if(!prayer)args.push(query);
  }
  if(before!==null){filters.push('(p.created<? OR (p.created=? AND p.id<?))');args.push(Number(before),Number(before),beforeId);}
  if(item!==null){filters.push('p.id=?');args.push(item);}
  const {results}=await db.prepare(`SELECT ${fields},COALESCE(NULLIF(f.name,''),'Member') AS author,m.id AS messageId
    FROM ${table} p LEFT JOIN profiles f ON f.user_id=p.user_id
    LEFT JOIN messages m ON m.fellowship_id=p.id AND m.group_id=p.group_id AND m.deleted_at IS NULL
    WHERE ${filters.join(' AND ')} ORDER BY p.created DESC,p.id DESC LIMIT ${pageSize+1}`).bind(...args).all();
  const rows=results.slice(0,pageSize),last=rows.at(-1);
  let items;
  if(prayer)items=rows.map(({counts,...p})=>({...p,response:JSON.parse(counts)}));
  else{
    const {results:votes}=rows.length?await db.prepare(`SELECT poll_id,choice,COUNT(*) count,MAX(user_id=?) mine
      FROM (${pollVoteRows}) WHERE poll_id IN (SELECT value FROM json_each(?)) GROUP BY poll_id,choice ORDER BY choice`)
      .bind(user,JSON.stringify(rows.map(p=>p.id))).all():{results:[]};
    items=rows.map(p=>({...presentPoll(p,votes.filter(v=>v.poll_id===p.id).map(({choice,count,mine})=>({choice,count,mine})),user),author:p.author,messageId:p.messageId}));
  }
  return json({items,nextCursor:results.length>pageSize?{created:last.created,id:last.id}:null});
}
