import {itemRole,requireRole} from './library-access.js';
import {groupId,json,payload} from './http.js';
import {RequestError} from './common.js';

// The Library-wide stream carries invalidations only. Each editor room has
// its own subscribers and a short-lived roster, never written to D1 or R2.
export class LibraryLive {
  clients=new Set();
  peers=new Map();
  editing=new Map();
  roster(){
    for(const [key,peer] of this.peers)if(Date.now()-peer.seen>30000)this.peers.delete(key);
    return JSON.stringify([...this.peers.values()]);
  }
  // The Library-wide room also remembers who has each file open. Rooms renew
  // their entries, so an editor that vanished drops off without a leave.
  editors(){
    for(const [key,entry] of this.editing)if(Date.now()-entry.seen>45000)this.editing.delete(key);
    return [...this.editing.values()];
  }
  async fetch(request){
    if(new URL(request.url).pathname==='/editing'){
      if(request.method==='GET')return json({editing:this.editors().map(({file,actor,name})=>({file,actor,name}))});
      const {key,leave,...entry}=await request.json();
      const known=this.editing.has(key);
      if(leave)this.editing.delete(key);
      else this.editing.set(key,{...entry,seen:Date.now()});
      if(known===leave)for(const send of this.clients)send('editing');
      return json({ok:true});
    }
    const presence=new URL(request.url).pathname==='/presence';
    if(presence&&request.method==='POST'){
      const peer=await request.json();
      const key=peer.actor+'/'+peer.session;
      this.roster();
      const last=this.peers.get(key)?.announced??0;
      const announce=peer.leave||Date.now()-last>15000;
      if(peer.leave)this.peers.delete(key);
      else{
        if(this.peers.size>=48&&!this.peers.has(key))return json({error:'Editor room full.'},429);
        const used=new Set([...this.peers.values()].map(item=>item.tint));
        let tint=this.peers.get(key)?.tint;
        if(tint===undefined){
          tint=0;
          while(used.has(tint))tint++;
        }
        this.peers.set(key,{...peer,tint,seen:Date.now(),announced:announce?Date.now():last});
      }
      const message=this.roster();
      for(const send of this.clients)send(message);
      return json({ok:true,announce});
    }
    if(request.method==='POST'){
      const message=await request.text();
      for(const send of this.clients)send(message);
      return new Response(null,{status:204});
    }
    const subscription=request.headers.get('X-Editor-Session');
    const room=this;
    const initial=presence?this.roster():'sync';
    const clients=this.clients,encoder=new TextEncoder();
    let dispose;
    const body=new ReadableStream({
      start(controller){
        const send=value=>{
          try{
            if(controller.desiredSize< -20)return dispose();
            controller.enqueue(encoder.encode(value?'data: '+value+'\n\n':': ping\n\n'));
          }catch{dispose();}
        };
        const timer=setInterval(()=>{
          const size=room.peers.size,open=room.editing.size;
          if(room.editors().length!==open){
            for(const emit of clients)emit('editing');
            return;
          }
          if(presence){
            const roster=room.roster();
            if(size!==room.peers.size){
              for(const emit of clients)emit(roster);
              return;
            }
          }
          send('');
        },20000);
        const expiry=setTimeout(()=>dispose(),240000);
        dispose=()=>{
          clients.delete(send);clearInterval(timer);clearTimeout(expiry);
          if(!clients.size&&presence)room.peers.clear();
          else if(subscription&&![...clients].some(other=>other.subscription===subscription)&&room.peers.delete(subscription)){
            const roster=room.roster();
            for(const emit of clients)emit(roster);
          }
          try{controller.close();}catch{}
        };
        send.subscription=subscription;
        clients.add(send);
        send(initial);
      },
      cancel(){dispose();}
    });
    return new Response(body,{headers:{'Content-Type':'text/event-stream','Cache-Control':'private, no-store, no-transform'}});
  }
}
const local=new WeakMap();
export function libraryRoom(env,name='staff-library'){
  if(env.LIBRARY_LIVE)return env.LIBRARY_LIVE.get(env.LIBRARY_LIVE.idFromName(name));
  if(!local.has(env.DB))local.set(env.DB,new Map());
  const rooms=local.get(env.DB);
  if(!rooms.has(name))rooms.set(name,new LibraryLive());
  return rooms.get(name);
}

const fields={
  document:['text'],spreadsheet:['cell'],presentation:['title','body','theme','notes','box'],
  form:['description','title','type','required','options'],schedule:['block']
};
const within=(n,max)=>Number.isInteger(n)&&n>=0&&n<=max;
export async function editorPresence(request,env,identity,id,ctx,tokens=[]){
  if(!groupId.test(id)||!['GET','POST'].includes(request.method))throw new RequestError('Invalid editor room.');
  requireRole(await itemRole(env.DB,identity,id,tokens),'viewer');
  if(request.method==='POST'&&!identity.email)throw new RequestError('Sign in to show where you are in this file.',401);
  const file=await env.DB.prepare(`SELECT CASE WHEN l.format='schedule' THEN l.format ELSE coalesce(l.kind,'document') END AS kind,p.name FROM staff_library l LEFT JOIN profiles p ON p.user_id=?
    WHERE l.id=? AND l.bytes IS NOT NULL AND l.trashed_at IS NULL`)
    .bind(identity.userId,id).first();
  if(!file)throw new RequestError('Library item unavailable.',404);
  const room=libraryRoom(env,'editor-'+id),url='https://library.internal/presence';
  if(request.method==='GET'){
    const session=new URL(request.url).searchParams.get('session');
    const headers=groupId.test(session)?{'X-Editor-Session':identity.userId+'/'+session}:{};
    return room.fetch(new Request(url,{headers}));
  }
  const {session,leave,field,index,start,end,backward,typing,idle,revision}=await payload(request,1024);
  if(typeof session!=='string'||!groupId.test(session))throw new RequestError('Invalid editor session.');
  const peer={actor:identity.userId,session,leave:leave===true};
  if(!peer.leave){
    // A spreadsheet cell is row × 52 + column on one of up to 20 sheets; documents hold a million characters.
    const max=file.kind==='spreadsheet'?51999:1000000;
    if((field!==''&&!fields[file.kind].includes(field))||!within(index,file.kind==='presentation'?99:file.kind==='form'?59:file.kind==='schedule'?9999:file.kind==='spreadsheet'?19:file.kind==='document'?49:0)||
       !within(start,max)||!within(end,max)||!within(revision,Number.MAX_SAFE_INTEGER))
      throw new RequestError('Invalid editor selection.');
    Object.assign(peer,{name:file.name?.trim().slice(0,80)||'Member '+identity.userId.slice(0,8),
      field,index,start,end,revision,backward:backward===true,typing:typing===true,idle:idle===true});
  }
  const response=await room.fetch(new Request(url,{method:'POST',body:JSON.stringify(peer)}));
  if(!response.ok)return response;
  if((await response.json()).announce){
    const entry={key:id+'/'+peer.actor+'/'+session,leave:peer.leave,file:id,actor:peer.actor,name:peer.name};
    ctx.waitUntil(libraryRoom(env).fetch(new Request('https://library.internal/editing',{method:'POST',body:JSON.stringify(entry)})).catch(()=>{}));
  }
  return json({ok:true});
}
