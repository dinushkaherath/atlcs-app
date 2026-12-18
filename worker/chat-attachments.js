import {RequestError} from './common.js';
import {communityUsersSQL} from './community-membership.js';
import {groupId,json} from './http.js';

const pageSize=30;
const kinds={
  group:{
    threads:`SELECT g.id,g.title FROM viewer JOIN members USING(user_id) JOIN groups g ON g.id=members.group_id`,
    table:'messages',thread:'group_id',sender:'user_id'
  },
  direct:{
    threads:`SELECT c.id,COALESCE(NULLIF(p.name,''),'ACS member') AS title
      FROM viewer JOIN direct_conversations c ON c.first_user=viewer.user_id OR c.second_user=viewer.user_id
      LEFT JOIN profiles p ON p.user_id=CASE WHEN c.first_user=viewer.user_id THEN c.second_user ELSE c.first_user END`,
    table:'direct_messages',thread:'conversation_id',sender:'sender_id'
  }
};
const types={
  all:'',
  photos:"AND m.attachment_mime GLOB 'image/*'",
  videos:"AND m.attachment_mime GLOB 'video/*'",
  audio:"AND m.attachment_mime GLOB 'audio/*'",
  documents:"AND m.attachment_mime IN ('application/pdf','text/plain')"
};

function readCursor(value) {
  if (value===null) return null;
  const match=/^(\d{1,16})\.(direct|group)\.([1-9]\d{0,15})$/.exec(value);
  if (!match||!Number.isSafeInteger(Number(match[1]))||!Number.isSafeInteger(Number(match[3]))) {
    throw new RequestError('Invalid attachment page.');
  }
  return [Number(match[1]),match[2],Number(match[3])];
}

export async function listChatAttachments(request,db,identity) {
  const params=new URL(request.url).searchParams;
  const kind=params.get('kind'), id=params.get('id'), type=params.get('type')??'all';
  if (!Object.hasOwn(types,type)||((kind!==null||id!==null)&&(!Object.hasOwn(kinds,kind)||!groupId.test(id??'')))) {
    throw new RequestError('Choose a chat and attachment type.');
  }
  const before=readCursor(params.get('before'));
  const viewer=`WITH viewer AS (
    SELECT user_id FROM account_sessions WHERE token_hash=? AND user_id=? AND expires>?
    AND user_id IN (${communityUsersSQL})
  )`;
  const viewerParams=[identity.tokenHash,identity.userId,Date.now()];
  const selected=kind?[kind]:Object.keys(kinds);
  const threadSql=name=>kinds[name].threads+(id?' WHERE '+(name==='group'?'g':'c')+'.id=?':'');
  const chat=kind?await db.prepare(viewer+' '+threadSql(kind)).bind(...viewerParams,id).first():null;
  if (kind&&!chat) throw new RequestError('This chat is unavailable.',404);
  const branches=selected.map(name=>{
    const {table,thread,sender}=kinds[name];
    return `SELECT '${name}' AS kind,t.id,t.title,m.id AS messageId,m.created,
      m.attachment_mime,m.attachment_duration,substr(m.body,1,180) AS body,m.${sender} AS sender
      FROM (${threadSql(name)}) t JOIN ${table} m ON m.${thread}=t.id
      WHERE m.attachment_key IS NOT NULL AND m.deleted_at IS NULL AND m.attachment_mime IS NOT NULL
      ${types[type]} ${before?`AND (m.created,'${name}',m.id)<(?,?,?)`:''}`;
  });
  const binding=[...viewerParams,...selected.flatMap(()=>[...(id?[id]:[]),...(before??[])]),pageSize+1];
  const {results}=await db.prepare(`${viewer}, page AS (
    ${branches.join(' UNION ALL ')} ORDER BY created DESC,kind DESC,messageId DESC LIMIT ?
  )
  SELECT page.kind,page.id,page.title,page.messageId,page.created,page.attachment_mime,page.attachment_duration,page.body,
    CASE WHEN page.sender=(SELECT user_id FROM viewer) THEN 'You' ELSE COALESCE(NULLIF(p.name,''),'ACS member') END AS sender
  FROM page LEFT JOIN profiles p ON p.user_id=page.sender
  ORDER BY page.created DESC,page.kind DESC,page.messageId DESC`).bind(...binding).all();
  const more=results.length>pageSize;
  if (more) results.pop();
  const last=results.at(-1);
  return json({chat,attachments:results,nextBefore:more?`${last.created}.${last.kind}.${last.messageId}`:null});
}
