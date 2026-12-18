import {RequestError} from './common.js';
import {json} from './http.js';
import {readingCelebrationSender} from './group-reading-stats.js';

const pageSize=30;

export async function searchChats(request,db,user){
  const params=new URL(request.url).searchParams;
  const query=(params.get('q')??'').trim();
  const offsetText=params.get('offset')??'0';
  const offset=Number(offsetText);
  if(query.length>120||!/^\d+$/.test(offsetText)||!Number.isSafeInteger(offset)){
    throw new RequestError('Enter a search of up to 120 characters.');
  }
  if(!query)return json({chats:[],nextOffset:null});
  const {results}=await db.prepare(`
    WITH search(term,user_id) AS (VALUES(lower(?),?)),
    direct_threads AS (
      SELECT c.id,COALESCE(NULLIF(p.name,''),'ACS member') AS title
      FROM search JOIN direct_conversations c ON c.first_user=search.user_id OR c.second_user=search.user_id
      LEFT JOIN profiles p ON p.user_id=CASE WHEN c.first_user=search.user_id THEN c.second_user ELSE c.first_user END
    ),
    group_threads AS (
      SELECT g.id,g.title,g.created FROM search
      JOIN members ON members.user_id=search.user_id JOIN groups g ON g.id=members.group_id
    ),
    matches AS (
      SELECT 'direct' AS kind,t.id,t.title,m.id AS messageId,m.body,m.created,m.sender_id AS sender
      FROM direct_threads t CROSS JOIN search JOIN direct_messages m ON m.conversation_id=t.id
      WHERE m.deleted_at IS NULL AND instr(lower(m.body),term)>0
      UNION ALL
      SELECT 'group',t.id,t.title,m.id,m.body,m.created,m.user_id
      FROM group_threads t CROSS JOIN search JOIN messages m ON m.group_id=t.id
      WHERE m.deleted_at IS NULL AND instr(lower(m.body),term)>0
    ),
    rows AS (
      SELECT * FROM matches
      UNION ALL
      SELECT 'direct',t.id,t.title,NULL,NULL,m.created,NULL
      FROM direct_threads t CROSS JOIN search JOIN direct_messages m ON m.id=(
        SELECT id FROM direct_messages WHERE conversation_id=t.id ORDER BY id DESC LIMIT 1)
      WHERE instr(lower(t.title),term)>0 AND NOT EXISTS(SELECT 1 FROM matches WHERE kind='direct' AND id=t.id)
      UNION ALL
      SELECT 'group',t.id,t.title,NULL,NULL,t.created,NULL
      FROM group_threads t CROSS JOIN search WHERE instr(lower(t.title),term)>0
        AND NOT EXISTS(SELECT 1 FROM matches WHERE kind='group' AND id=t.id)
    )
    SELECT kind,rows.id,title,messageId,created,
      CASE WHEN rows.sender='${readingCelebrationSender}' THEN 'Reading plan'
        WHEN messageId IS NOT NULL THEN COALESCE(NULLIF(p.name,''),'ACS member') END AS sender,
      CASE WHEN body IS NOT NULL THEN
        (CASE WHEN instr(lower(body),term)>41 THEN '…' ELSE '' END) ||
        substr(body,max(1,instr(lower(body),term)-40),180)
      END AS preview
    FROM rows CROSS JOIN search LEFT JOIN profiles p ON p.user_id=rows.sender
    ORDER BY created DESC,kind,rows.id,messageId DESC LIMIT ? OFFSET ?
  `).bind(query,user,pageSize+1,offset).all();
  const hasMore=results.length>pageSize;
  if(hasMore)results.pop();
  return json({chats:results,nextOffset:hasMore?offset+pageSize:null});
}
