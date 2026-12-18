import {RequestError} from './common.js';
import {groupId} from './http.js';

export const pollVoteRows=`SELECT v.poll_id,CAST(j.value AS INTEGER) choice,v.user_id
  FROM group_poll_votes v JOIN json_each(COALESCE(v.choices,json_array(v.choice))) j`;

function settings(data){
  const question=typeof data.question==='string'?data.question.trim():'';
  const options=Array.isArray(data.options)?data.options.map(x=>typeof x==='string'?x.trim():''):[];
  if(!question||question.length>160||options.length<2||options.length>6||options.some(x=>!x||x.length>80)||new Set(options.map(x=>x.toLowerCase())).size!==options.length)
    throw new RequestError('Enter a question and 2–6 distinct options of up to 80 characters each.');
  if(data.blind!==undefined&&typeof data.blind!=='boolean'||data.multiple!==undefined&&typeof data.multiple!=='boolean'||data.membersEdit!==undefined&&typeof data.membersEdit!=='boolean')
    throw new RequestError('Invalid poll settings.');
  const deadline=data.deadline??null;
  if(deadline!==null&&(!Number.isSafeInteger(deadline)||deadline<=0||deadline>8640000000000000))throw new RequestError('Enter a valid deadline.');
  return {blind:Number(data.blind??false),question,options:JSON.stringify(options),multiple:Number(data.multiple??false),membersEdit:Number(data.membersEdit??false),deadline};
}

export function pollResults(blind,deadline,votes,revealedAt=null){
  const resultsHidden=!!blind&&revealedAt==null&&(deadline==null||deadline>Date.now());
  return {blind:!!blind,resultsHidden,revealedAt,votes:resultsHidden?votes.filter(v=>v.mine).map(v=>({choice:v.choice,mine:v.mine,count:null})):votes};
}

export function presentPoll(row,votes,user){
  const mine=row.user_id===user;
  return {id:row.id,question:row.question,options:JSON.parse(row.options),created:row.created,
    multiple:!!row.multiple,deadline:row.deadline,membersEdit:!!row.members_edit,revision:row.revision,
    mine,canEdit:mine||!!row.members_edit,...pollResults(row.blind,row.deadline,votes,row.revealed_at)};
}

export async function createPoll(db,id,user,data){
  const p=settings(data);
  if(p.deadline!==null&&p.deadline<=Date.now())throw new RequestError('Choose a future deadline.');
  const result=await db.prepare(`INSERT INTO group_polls(id,group_id,user_id,question,options,created,deadline,multiple,members_edit,blind)
    SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)`)
    .bind(crypto.randomUUID(),id,user,p.question,p.options,Date.now(),p.deadline,p.multiple,p.membersEdit,p.blind,id,user).run();
  if(!result.meta.changes)throw new RequestError('Join this group to create a poll.',403);
}

async function getPoll(db,id,pollId){
  if(!groupId.test(pollId??''))throw new RequestError('Invalid poll.');
  const p=await db.prepare('SELECT * FROM group_polls WHERE id=? AND group_id=?').bind(pollId,id).first();
  if(!p)throw new RequestError('Poll not found.',404);
  return p;
}

export async function editPoll(db,id,user,data){
  const old=await getPoll(db,id,data.id);
  if(old.user_id!==user&&!old.members_edit)throw new RequestError('Only the poll creator can edit this poll.',403);
  const p=settings({...data,blind:data.blind===undefined?!!old.blind:data.blind});
  if(p.blind!==old.blind||old.blind&&p.deadline!==old.deadline)throw new RequestError('Blind voting mode and blind poll deadlines cannot be changed after creation.');
  if(old.blind&&(old.revealed_at!==null||old.deadline!==null&&old.deadline<=Date.now()))throw new RequestError('This blind poll has ended.',409);
  if(p.deadline!==null&&p.deadline!==old.deadline&&p.deadline<=Date.now())throw new RequestError('Choose a future deadline or remove it.');
  if(data.revision!==old.revision)throw new RequestError('This poll changed. Open the latest version before editing.',409);
  if(old.user_id!==user&&p.membersEdit!==old.members_edit)throw new RequestError('Only the creator can change editing permissions.',403);
  if((p.options!==old.options||p.multiple!==old.multiple)&&data.resetVotes!==true)throw new RequestError('Confirm that changing choices or selection mode clears existing votes.',409);
  const result=await db.prepare(`UPDATE group_polls SET question=?,options=?,deadline=?,multiple=?,members_edit=?,revision=revision+1
    WHERE id=? AND group_id=? AND revision=? AND (user_id=? OR members_edit=1)
    AND (blind=0 OR (revealed_at IS NULL AND (deadline IS NULL OR deadline>?)))
    AND EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)`)
    .bind(p.question,p.options,p.deadline,p.multiple,p.membersEdit,old.id,id,old.revision,user,Date.now(),id,user).run();
  if(!result.meta.changes)throw new RequestError('This poll changed or is unavailable.',409);
}

export async function votePoll(db,id,user,data){
  const p=await getPoll(db,id,data.id);
  const now=Date.now();
  if(p.revealed_at!==null||p.deadline!==null&&p.deadline<=now)throw new RequestError('Voting has closed.',409);
  // Older single-choice clients remain compatible until the poll is edited.
  const revision=data.revision??1;
  if(revision!==p.revision)throw new RequestError('This poll changed. Refresh before voting.',409);
  const choices=data.choices??[data.choice];
  if(!Array.isArray(choices)||choices.length>(p.multiple?6:1)||new Set(choices).size!==choices.length||
    choices.some(c=>!Number.isInteger(c)||c<0||c>=JSON.parse(p.options).length))throw new RequestError('Invalid choice.');
  const guard=`EXISTS(SELECT 1 FROM group_polls WHERE id=? AND group_id=? AND revision=? AND revealed_at IS NULL AND (deadline IS NULL OR deadline>?))
    AND EXISTS(SELECT 1 FROM members WHERE group_id=? AND user_id=?)`;
  const params=[p.id,id,p.revision,now,id,user];
  if(!choices.length){
    await db.prepare(`DELETE FROM group_poll_votes WHERE poll_id=? AND user_id=? AND ${guard}`).bind(p.id,user,...params).run();
    return readPoll(db,id,user,p.id);
  }
  const sorted=[...choices].sort((a,b)=>a-b);
  const result=await db.prepare(`INSERT INTO group_poll_votes(poll_id,user_id,choice,choices) SELECT ?,?,?,? WHERE ${guard}
    ON CONFLICT(poll_id,user_id) DO UPDATE SET choice=excluded.choice,choices=excluded.choices`)
    .bind(p.id,user,sorted[0],p.multiple?JSON.stringify(sorted):null,...params).run();
  if(!result.meta.changes)throw new RequestError('This poll changed or voting has closed.',409);
  return readPoll(db,id,user,p.id);
}

async function readPoll(db,id,user,pollId){
  const row=await db.prepare(`SELECT p.*,
    (SELECT revision FROM messages WHERE fellowship_id=p.id AND deleted_at IS NULL) AS messageRevision,
    (SELECT json_group_array(json_object('choice',choice,'count',total,'mine',mine))
      FROM (SELECT choice,COUNT(*) total,MAX(user_id=?) mine FROM (${pollVoteRows})
        WHERE poll_id=p.id GROUP BY choice ORDER BY choice)) AS votes
    FROM group_polls p WHERE p.id=? AND p.group_id=?
      AND EXISTS(SELECT 1 FROM members WHERE group_id=p.group_id AND user_id=?)`)
    .bind(user,pollId,id,user).first();
  if(!row)throw new RequestError('Poll unavailable.',404);
  return {poll:presentPoll(row,JSON.parse(row.votes),user),messageRevision:row.messageRevision};
}
