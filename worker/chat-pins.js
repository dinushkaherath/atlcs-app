import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {positiveId} from './chat-common.js';

const pageSize=20;
const tables={
  direct:{pins:'direct_message_pins',messages:'direct_messages',scope:'conversation_id'},
  group:{pins:'group_message_pins',messages:'messages',scope:'group_id'}
};

export async function listChatPins(db,type,threadId,limit,rawCursor=null) {
  const {pins,messages,scope}=tables[type];
  const cursor=rawCursor?.match(/^(\d+)\.([1-9]\d*)$/)?.slice(1).map(Number);
  if(rawCursor!==null&&(!cursor||!cursor.every(Number.isSafeInteger)))throw new RequestError('Invalid pin cursor.');
  const where=cursor?' AND (p.pinned_at,p.message_id)<(?,?)':'';
  const {results}=await db.prepare(`SELECT m.id,m.body,p.pinned_at FROM ${pins} p
    JOIN ${messages} m ON m.id=p.message_id AND m.${scope}=p.${scope}
    WHERE p.${scope}=? AND m.deleted_at IS NULL${where}
    ORDER BY p.pinned_at DESC,p.message_id DESC LIMIT ?`)
    .bind(threadId,...(cursor??[]),limit+1).all();
  const more=results.length>limit;
  if(more)results.pop();
  const last=results.at(-1);
  return {pins:results,nextBefore:more?last.pinned_at+'.'+last.id:null};
}

export async function chatPins(request,db,{type,threadId,authorize,legacy=false}) {
  const {pins,messages,scope}=tables[type];
  if(request.method==='GET'&&!legacy){
    return json(await listChatPins(db,type,threadId,pageSize,new URL(request.url).searchParams.get('before')));
  }
  if(request.method!==(legacy?'POST':'PUT'))throw new RequestError('Invalid method.',405);
  const {sql,params}=authorize();
  if(!await db.prepare(`SELECT 1 WHERE ${sql}`).bind(...params).first())throw new RequestError('You cannot change pins in this conversation.',403);
  const data=await payload(request);
  if(legacy&&data.id===null){
    const {pins:current}=await listChatPins(db,type,threadId,1);
    if(!current.length)return json({ok:true});
    data.id=current[0].id;
    data.pinned=false;
  }else if(legacy){
    data.id=Number(data.id);
    data.pinned=true;
  }
  const {id,pinned}=data;
  if(!positiveId(id)||typeof pinned!=='boolean')throw new RequestError('Choose a message and pin action.');
  const message=`SELECT 1 FROM ${messages} WHERE ${scope}=? AND id=? AND deleted_at IS NULL`;
  if(!await db.prepare(message).bind(threadId,id).first())throw new RequestError('Message not found.',404);
  if(pinned){
    await db.prepare(`INSERT INTO ${pins}(${scope},message_id,pinned_at)
      SELECT ?,?,? WHERE EXISTS(${message}) AND ${sql}
      ON CONFLICT(${scope},message_id) DO NOTHING`).bind(threadId,id,Date.now(),threadId,id,...params).run();
  }else{
    const remove=db.prepare(`DELETE FROM ${pins} WHERE ${scope}=? AND message_id=? AND ${sql}`).bind(threadId,id,...params);
    if(type==='group'){
      await db.batch([remove,db.prepare(`DELETE FROM group_pins WHERE group_id=? AND message_id=? AND ${sql}`).bind(threadId,id,...params)]);
    }else await remove.run();
  }
  return json({ok:true});
}
