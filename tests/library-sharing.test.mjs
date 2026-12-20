import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect,upload} from './helpers/library-fixture.mjs';
import {resolveRoles} from '../worker/library-access.js';

const ids=items=>items.map(row=>row.id).sort();

test('roles inherit down folders and the strongest grant wins', ()=>{
  const rows=[{id:'a',parent:null,creator:'x'},{id:'b',parent:'a',creator:'x',staff_access:'viewer'},{id:'c',parent:'b',creator:'x'},
    {id:'d',parent:'a',creator:'x',staff_access:'none'},{id:'e',parent:'d',creator:'me'}];
  const staff={userId:'me',email:'s@x',roles:['staff']};
  const roles=resolveRoles(rows,[{item_id:'c',role:'commenter'}],staff);
  assert.equal(roles.get('a').role,'editor');
  assert.equal(roles.get('b').role,'viewer');
  assert.equal(roles.get('c').role,'commenter');
  assert.equal(roles.get('d').role,null);
  assert.equal(roles.get('e').role,'owner');
  const member=resolveRoles(rows,[{item_id:'b',role:'editor'}],{userId:'m',email:'m@x',roles:[]});
  assert.deepEqual(['a','b','c','d','e'].map(id=>member.get(id).role),[null,'editor','editor',null,null]);
  const admin=resolveRoles(rows,[],{userId:'z',email:'z@x',admin:true,roles:['administrator']});
  assert.equal(admin.get('d').role,'owner');
});

test('links: guests only view, signed-in accounts get the link role inside folders, accounts links need sign-in', ()=>{
  const rows=[{id:'f',parent:null,creator:'x',link_token:'T',link_access:'public',link_role:'commenter'},{id:'g',parent:'f',creator:'x'},
    {id:'h',parent:null,creator:'x',link_token:'U',link_access:'accounts',link_role:'editor'}];
  const guest=resolveRoles(rows,[],{userId:'guest'},['T','U']);
  assert.equal(guest.get('f').role,'viewer');
  assert.equal(guest.get('g').role,'viewer');
  assert.equal(guest.get('h').role,null);
  const member=resolveRoles(rows,[],{userId:'m',email:'m@x',roles:[]},['T','U']);
  assert.equal(member.get('g').role,'commenter');
  assert.equal(member.get('h').role,'editor');
  assert.equal(resolveRoles(rows,[],{userId:'m',email:'m@x',roles:[]},[]).get('f').role,null);
  // A public link may let signed-in accounts edit, through every level below the folder; visitors still only view.
  const editing=[{id:'f',parent:null,creator:'x',link_token:'T',link_access:'public',link_role:'editor'},{id:'g',parent:'f',creator:'x'},{id:'k',parent:'g',creator:'x'}];
  assert.equal(resolveRoles(editing,[],{userId:'m',email:'m@x',roles:[]},['T']).get('k').role,'editor');
  assert.equal(resolveRoles(editing,[],{userId:'guest'},['T']).get('k').role,'viewer');
});

test('restricting a folder hides it from other staff but keeps it for its owner and people added by name', async()=>{
  const {library,accounts,settle}=libraryFixture();
  const folder=await expect(library('staff','','POST',{name:'Leaders'}));
  const doc=await expect(library('staff','','POST',{name:'Plan',kind:'document',parent:folder.id}));
  // Staff edit everything by default.
  assert.equal((await expect(library('otherStaff','?items=1'))).items.find(row=>row.id===doc.id).role,'editor');
  // Only the owner can restrict staff access.
  assert.equal((await library('otherStaff',folder.id,'PUT',{action:'share',staff_access:'none'})).status,403);
  const info=await expect(library('staff',folder.id,'PUT',{action:'share',staff_access:'none',people:[{user_id:accounts.coach.id,role:'viewer'}]}));
  assert.equal(info.staff_access,'none');
  assert.equal(info.people[0].user_id,accounts.coach.id);
  await settle();
  assert.deepEqual(ids((await expect(library('otherStaff','?items=1'))).items).filter(id=>[folder.id,doc.id].includes(id)),[]);
  assert.equal((await library('otherStaff',doc.id+'?edit=1')).status,404);
  const coach=await expect(library('coach','?items=1'));
  assert.equal(coach.items.find(row=>row.id===doc.id).role,'viewer');
  const opened=await expect(library('coach',doc.id+'?edit=1'));
  assert.equal(opened.editable,false);
  assert.equal((await library('coach',doc.id,'PATCH',{revision:0,content:{text:'x'}})).status,403);
  assert.equal((await library('coach',doc.id,'PUT',{action:'trash'})).status,403);
  assert.equal((await library('coach','','POST',{name:'Inside',parent:folder.id})).status,403);
  // The administrator still sees everything.
  assert.equal((await expect(library('admin','?items=1'))).items.find(row=>row.id===doc.id).role,'owner');
  // Activity is limited to what each person can open.
  const activity=await expect(library('otherStaff','?activity=1'));
  assert.ok(activity.rows.every(row=>row.item_id!==doc.id));
  assert.equal((await library('otherStaff','?activity=1&item='+doc.id)).status,404);
});

test('members outside staff see only what is shared with them, and are notified', async()=>{
  const {library,accounts,db,settle}=libraryFixture();
  assert.equal((await library('member')).status,403);
  const folder=await expect(library('staff','','POST',{name:'Retreat'}));
  const sheet=await expect(library('staff','','POST',{name:'Rides',kind:'spreadsheet',parent:folder.id}));
  const other=await expect(library('staff','','POST',{name:'Budget',kind:'spreadsheet'}));
  await expect(library('staff',folder.id,'PUT',{action:'share',people:[{user_id:accounts.member.id,role:'editor'}]}));
  await settle();
  const notice=db.prepare("SELECT title,body,path FROM notification_inbox WHERE user_id=?").get(accounts.member.id);
  assert.match(notice.title,/shared a folder with you/);
  assert.equal(notice.path,'#files/'+folder.id);
  const seen=await expect(library('member','?items=1'));
  assert.deepEqual(ids(seen.items),[folder.id,sheet.id].sort());
  assert.equal(seen.items.find(row=>row.id===folder.id).shared_with_me,1);
  assert.equal(seen.storage,undefined);
  assert.equal((await library('member',other.id+'?edit=1')).status,404);
  // An editor can save, add files inside and share further, but not at the top of the Library.
  await expect(library('member',sheet.id,'PATCH',{revision:0,content:{rows:[['Name','Seats']]}}));
  await expect(library('member','','POST',upload('map.txt','map',folder.id)));
  assert.equal((await library('member','','POST',{name:'Mine'})).status,403);
  assert.equal((await library('member',sheet.id,'PUT',{action:'move',parent:null})).status,403);
  await expect(library('member',sheet.id,'PUT',{action:'share',people:[{user_id:accounts.outsider.id,role:'viewer'}]}));
  assert.equal((await library('member',folder.id,'PUT',{action:'share',staff_access:'none'})).status,403);
  // Removing access takes away the folder and what others made in it; the member keeps the file they uploaded.
  await expect(library('staff',folder.id,'PUT',{action:'share',people:[{user_id:accounts.member.id,role:null}]}));
  const left=await expect(library('member','?items=1'));
  assert.deepEqual(left.items.map(row=>[row.name,row.role,row.parent]),[['map.txt','editor',null]]);
  assert.equal((await library('member',sheet.id+'?edit=1')).status,404);
  const outsider=await expect(library('outsider','?items=1'));
  assert.deepEqual(ids(outsider.items),[sheet.id]);
  assert.equal(outsider.items[0].parent,null);
  assert.equal(outsider.items[0].shared_root,1);
});

test('staff taken off the team keep what they made and what was shared with them, and nothing else', async()=>{
  const {library,accounts,db}=libraryFixture();
  const team=await expect(library('otherStaff','','POST',{name:'Team'}));
  const theirs=await expect(library('staff','','POST',{name:'My folder'}));
  const notes=await expect(library('staff','','POST',{name:'Notes',kind:'document',parent:theirs.id}));
  const added=await expect(library('otherStaff','','POST',{name:'Added later',kind:'document',parent:theirs.id}));
  const plan=await expect(library('staff','','POST',{name:'Plan',kind:'document',parent:team.id}));
  const budget=await expect(library('otherStaff','','POST',{name:'Budget',kind:'spreadsheet',parent:team.id}));
  const shared=await expect(library('otherStaff','','POST',{name:'Rota',kind:'spreadsheet',parent:team.id}));
  await expect(library('otherStaff',shared.id,'PUT',{action:'share',people:[{user_id:accounts.staff.id,role:'commenter'}]}));
  db.prepare('DELETE FROM account_roles WHERE user_id=?').run(accounts.staff.id);
  assert.equal((await expect(library('staff','?any=1'))).any,true);
  const seen=await expect(library('staff','?items=1'));
  const roles=Object.fromEntries(seen.items.map(row=>[row.name,row.role]));
  assert.deepEqual(roles,{'My folder':'editor',Notes:'editor',Plan:'editor',Rota:'commenter'});
  assert.equal(seen.items.find(row=>row.id===plan.id).parent,null);
  // They can keep working on their own files, but not restrict the team or open what others added.
  await expect(library('staff',notes.id,'PATCH',{revision:0,content:{text:'Still mine'}}));
  assert.equal((await library('staff',theirs.id,'PUT',{action:'share',staff_access:'none'})).status,403);
  for(const id of [added.id,budget.id,team.id])assert.equal((await library('staff',id+'?edit=1')).status,404);
  // The team keeps full access to everything.
  const other=await expect(library('otherStaff','?items=1'));
  assert.equal(other.items.find(row=>row.id===notes.id).role,'editor');
  assert.equal((await library('outsider')).status,403);
});

test('people search matches names, or an exact email address only', async()=>{
  const {library,accounts}=libraryFixture();
  const byName=await expect(library('staff','?people=memb'));
  assert.deepEqual(byName.people.map(p=>p.user_id),[accounts.member.id]);
  assert.equal(byName.people[0].email,null);
  const byEmail=await expect(library('staff','?people=outsider@example.test'));
  assert.equal(byEmail.people[0].email,'outsider@example.test');
  assert.deepEqual((await expect(library('staff','?people=example.test'))).people,[]);
});

test('a public link opens a folder for visitors who are not signed in, read only', async()=>{
  const {library}=libraryFixture();
  const folder=await expect(library('staff','','POST',{name:'Handouts'}));
  const file=await expect(library('staff','','POST',upload('flyer.txt','come along',folder.id)));
  const form=await expect(library('staff','','POST',{name:'Sign up',kind:'form',parent:folder.id}));
  await expect(library('staff',form.id,'PATCH',{revision:0,content:{description:'',questions:[{title:'Name',type:'text',required:true,options:''}]}}));
  assert.equal((await library(null,'?items=1')).status,401);
  const info=await expect(library('staff',folder.id,'PUT',{action:'share',link:{access:'public',role:'viewer'}}));
  const token=info.link.token;
  assert.match(token,/^[A-Za-z0-9_-]{32}$/);
  const response=await library(null,'?items=1&link='+token);
  const opened=await expect(response);
  assert.equal(opened.linked,folder.id);
  assert.deepEqual(ids(opened.items),[folder.id,file.id,form.id].sort());
  assert.ok(opened.items.every(row=>row.role==='viewer'&&row.modified_by===null));
  const cookie=response.headers.get('set-cookie').split(';')[0];
  assert.match(response.headers.get('set-cookie'),/Path=\/api\/staff\/library; HttpOnly/);
  // The remembered link opens files inside, and lets visitors answer forms.
  assert.equal(await (await library(null,file.id,'GET',undefined,{cookie})).text(),'come along');
  await expect(library(null,form.id,'POST',{revision:1,answers:['Visitor']},{cookie}),201);
  assert.equal((await library(null,file.id,'PUT',{action:'trash'},{cookie})).status,401);
  assert.equal((await library(null,'','POST',{name:'x',parent:folder.id},{cookie})).status,401);
  assert.equal((await library(null,folder.id+'?sharing=1',undefined,undefined,{cookie})).status,200);
  assert.equal((await expect(library(null,folder.id+'?sharing=1',undefined,undefined,{cookie}))).link.token,undefined);
  // Resetting the link stops the old one.
  await expect(library('staff',folder.id,'PUT',{action:'share',link:{access:'public',role:'viewer',reset:true}}));
  assert.equal((await library(null,'?items=1&link='+token)).status,404);
  assert.equal((await library(null,file.id,'GET',undefined,{cookie})).status,404);
  // A public link can let signed-in accounts edit; visitors who are not signed in still only view and are told to sign in.
  const editLink=(await expect(library('staff',folder.id,'PUT',{action:'share',link:{access:'public',role:'editor'}}))).link;
  assert.equal(editLink.role,'editor');
  const guest=await expect(library(null,'?items=1&link='+editLink.token));
  assert.equal(guest.signInTo,'editor');
  assert.ok(guest.items.every(row=>row.role==='viewer'));
  const member=await expect(library('member','?items=1&link='+editLink.token));
  assert.equal(member.signInTo,undefined);
  assert.equal(member.items.find(row=>row.id===form.id).role,'editor');
  await expect(library('member',file.id+'?link='+editLink.token,'PUT',{action:'rename',name:'flyer2.txt'}));
});

test('More asks whether anything is shared with a signed-in account', async()=>{
  const {library,accounts}=libraryFixture();
  assert.equal((await expect(library('member','?any=1'))).any,false);
  assert.equal((await expect(library('staff','?any=1'))).any,true);
  assert.equal((await library(null,'?any=1')).status,401);
  const doc=await expect(library('staff','','POST',{name:'Notes',kind:'document'}));
  await expect(library('staff',doc.id,'PUT',{action:'share',people:[{user_id:accounts.member.id,role:'commenter'}]}));
  assert.equal((await expect(library('member','?any=1'))).any,true);
  const other=await expect(library('staff','','POST',{name:'Linked',kind:'document'}));
  const {link}=await expect(library('staff',other.id,'PUT',{action:'share',link:{access:'accounts',role:'viewer'}}));
  assert.equal((await expect(library('outsider','?any=1'))).any,false);
  assert.equal((await expect(library('outsider','?any=1&link='+link.token))).any,true);
});

test('an accounts-only link asks visitors to sign in and can let members edit', async()=>{
  const {library}=libraryFixture();
  const doc=await expect(library('staff','','POST',{name:'Notes',kind:'document'}));
  const {link}=await expect(library('staff',doc.id,'PUT',{action:'share',link:{access:'accounts',role:'editor'}}));
  assert.equal((await library(null,'?items=1&link='+link.token)).status,401);
  const opened=await expect(library('member','?items=1&link='+link.token));
  assert.equal(opened.items[0].role,'editor');
  await expect(library('member',doc.id+'?link='+link.token,'PATCH',{revision:0,content:{text:'hello'}}));
});
