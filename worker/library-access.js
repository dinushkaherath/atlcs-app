import {RequestError} from './common.js';
import {isStaff} from './roles.js';

// Who may do what with a Library item. Each level includes the ones before it.
// viewer: open and download. commenter: also comment. editor: also change, move, trash and share.
// owner: also restrict staff access. For staff, the item's creator and the creator of a folder above it are owners; administrators own everything.
// People outside staff, including staff taken off the team, keep editing what they made themselves, but own nothing and see
// nothing else inside their old folders unless it is shared with them.
export const rank={viewer:1,commenter:2,editor:3,owner:4};
export const atLeast=(role,needed)=>(rank[role]??0)>=rank[needed];
const higher=(a,b)=>(rank[a]??0)>=(rank[b]??0)?a:b;
export const staffAccessLevels=['editor','commenter','viewer','none'];
export const shareRoles=['viewer','commenter','editor'];

// Link tokens the browser has opened, newest first. Sent back as a cookie so pictures and files inside a shared folder load.
const linkCookie='acs_library_links';
const tokenPattern=/^[A-Za-z0-9_-]{32}$/;
export function linkTokens(request){
  const value=request.headers.get('cookie')?.match(new RegExp('(?:^|;\\s*)'+linkCookie+'=([^;]+)'))?.[1]??'';
  const tokens=value.split('.').filter(token=>tokenPattern.test(token));
  const asked=new URL(request.url).searchParams.get('link');
  return tokenPattern.test(asked??'')?[asked,...tokens.filter(token=>token!==asked)]:tokens;
}
export function rememberLink(request,token){
  const tokens=[token,...linkTokens(request).filter(value=>value!==token)].slice(0,12);
  const secure=new URL(request.url).protocol==='https:'?'; Secure':'';
  return linkCookie+'='+tokens.join('.')+'; Path=/api/staff/library; HttpOnly; SameSite=Lax; Max-Age=2592000'+secure;
}
export const newLinkToken=()=>{
  const bytes=crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
};
export const hasLink=request=>linkTokens(request).length>0;

// rows: {id,parent,creator,staff_access,link_token,link_access,link_role}; shares: {item_id,role} for this person.
// Returns a Map of id → {role, staff, inheritedStaff, viaLink}. A missing role means no access.
export function resolveRoles(rows,shares,identity,tokens=[]){
  const byId=new Map(rows.map(row=>[row.id,row]));
  const granted=new Map();
  for(const share of shares)granted.set(share.item_id,higher(granted.get(share.item_id),share.role));
  const staff=isStaff(identity),signedIn=Boolean(identity.email),user=identity.userId,links=new Set(tokens);
  const memo=new Map();
  function resolve(id,depth=0){
    if(memo.has(id))return memo.get(id);
    const row=byId.get(id);
    if(!row||depth>64)return null;
    const above=row.parent?resolve(row.parent,depth+1):null;
    const inheritedStaff=above?.staff??'editor';
    const staffAccess=row.staff_access??inheritedStaff;
    const explicit=higher(granted.get(id),above?.explicit);
    // A public link opens for anyone. Visitors who are not signed in can only view, whatever the link allows;
    // signed-in accounts get the link's role, editing included. A folder's link covers everything inside it.
    let link=above?.link??null;
    if(row.link_token&&links.has(row.link_token)&&(row.link_access==='public'||row.link_access==='accounts'&&signedIn)){
      link=higher(link,signedIn?row.link_role:'viewer');
    }
    const made=Boolean(signedIn&&user&&row.creator===user);
    const owner=Boolean(identity.admin||staff&&(made||above?.owner));
    let role=owner?'owner':null;
    if(!role){
      role=higher(staff&&staffAccess!=='none'?staffAccess:null,explicit);
      role=higher(role,link);
      if(made)role=higher(role,'editor');
      if(!signedIn&&role)role='viewer';
    }
    const result={role:role||null,staff:staffAccess,inheritedStaff,explicit,link,owner};
    memo.set(id,result);
    return result;
  }
  const roles=new Map();
  for(const row of rows)roles.set(row.id,resolve(row.id));
  return roles;
}

const columns='id,parent,creator,staff_access,link_token,link_access,link_role';
// Every item, with what this person may do. The Library is small enough to read whole.
export async function libraryRoles(db,identity,tokens=[]){
  const [{results:rows},{results:shares}]=await Promise.all([
    db.prepare('SELECT '+columns+' FROM staff_library').all(),
    identity.email?db.prepare('SELECT item_id,role FROM library_shares WHERE user_id=?').bind(identity.userId).all():{results:[]}
  ]);
  return resolveRoles(rows,shares,identity,tokens);
}
// One item and the folders above it.
export async function itemRole(db,identity,id,tokens=[]){
  const {results:rows}=await db.prepare(`WITH RECURSIVE chain(${columns},depth) AS (
      SELECT ${columns},0 FROM staff_library WHERE id=?
      UNION ALL SELECT ${columns.split(',').map(c=>'l.'+c).join(',')},c.depth+1 FROM staff_library l JOIN chain c ON l.id=c.parent WHERE c.depth<64)
    SELECT ${columns} FROM chain`).bind(id).all();
  if(!rows.length)return null;
  const shares=identity.email?(await db.prepare(`SELECT item_id,role FROM library_shares WHERE user_id=? AND item_id IN (SELECT value FROM json_each(?))`)
    .bind(identity.userId,JSON.stringify(rows.map(row=>row.id))).all()).results:[];
  return resolveRoles(rows,shares,identity,tokens).get(id);
}
export function requireRole(access,needed,message){
  if(!access?.role)throw new RequestError('Library item unavailable.',404);
  if(!atLeast(access.role,needed))throw new RequestError(message??'You can view this item but not change it.',403);
  return access;
}
// Adding things at the top of the Library is for staff.
export function requireFolder(identity,access,parent){
  if(parent)return requireRole(access,'editor','You can view this folder but not add to it.');
  if(!isStaff(identity))throw new RequestError('Only staff can add items to the top of the Team Library.',403);
  return null;
}
