import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {notificationCategories} from '../public/notification-categories.js';
import {collectionField} from '../public/admin.js';
import {notificationOptionGroups,signInPushAction,visibleNotifications,notificationHref} from '../public/features/notifications.js';
import {visibleMessageBody} from '../public/features/direct-messages.js';
import {partitionGroups} from '../public/groups.js';
import {dashboard} from '../public/features/dashboard.js';
import {pages} from '../public/features/navigation.js';
import {icon} from '../public/ui.js';

test('notifications default to unread with opt-in read history',()=>{
 const items=[{id:1,read_at:null},{id:2,read_at:42}];
 assert.deepEqual(visibleNotifications(items),[items[0]]);
 assert.deepEqual(visibleNotifications(items,true),items);
});
test('reading reminder inbox links retain the scheduled date and accept older plan links',()=>{
 for(const plan of ['get-rooted','preset:John & Acts','custom:12345678-1234-1234-1234-123456789abc']){
  const path='#bible/plan/'+encodeURIComponent(plan);
  assert.equal(notificationHref({path}),path);
  assert.equal(notificationHref({path,id:'reading:2026-12-07-3A09-3A00-3Aget-rooted:fixture'}),path+'/2026-12-07');
  assert.equal(notificationHref({path:path+'/2026-12-08'}),path+'/2026-12-08');
 }
 for(const path of ['#bible/plan/get-rooted/2026-02-30','#bible/plan/unknown/2026-12-08','#bible/plan/get-rooted/2026-12-08/extra'])assert.equal(notificationHref({path}),'#notifications');
});
test('collection picker deduplicates, escapes and preserves the edited collection',()=>{
 const html=collectionField(['Study','Study','A & B'],'Study');
 assert.equal((html.match(/value="Study" selected/g)||[]).length,1);
 assert.match(html,/A &amp; B/);assert.match(html,/New series/);
 assert.match(html,/name="collection"[^>]*value="Study"/);
});
test('attachment-only labels are hidden but captions and plain messages remain',()=>{
 for(const [mime,body] of [['image/jpeg','Photo'],['video/mp4','Video']]){
  assert.equal(visibleMessageBody({attachment_mime:mime,body}),'');
  assert.equal(visibleMessageBody({attachment_mime:mime,body:'My caption'}),'My caption');
  assert.equal(visibleMessageBody({body}),body);
 }
});
test('joined public and private groups are separated from discoverable groups',()=>{
 const groups=[{joined:true,visibility:'listed'},{joined:true,visibility:'invite'},{joined:false,visibility:'listed'},{joined:false,visibility:'invite'}];
 assert.deepEqual(partitionGroups(groups),{joined:groups.slice(0,2),listed:[groups[2]]});
});
test('home carousel uses accessible icon controls',()=>{
 globalThis.localStorage={getItem:()=>null};
 try{const markup=dashboard();for(const label of ['Previous photo','Pause photo rotation','Next photo'])assert.match(markup,new RegExp('aria-label="'+label+'"[^>]*><svg'));}
 finally{delete globalThis.localStorage;}
});

test('album notices open the album',()=>{
 const album='#albums/0b9c6f8e-2d3a-4c1b-9e7f-1a2b3c4d5e6f';
 assert.equal(notificationHref({path:album}),album);
 assert.equal(notificationHref({path:'#albums'}),'#albums');
 assert.equal(notificationHref({path:album+'/extra'}),'#notifications');
 const sw=readFileSync('public/sw.js','utf8');
 assert.match(sw,/glimmer-reports\|albums\)/);
});

test('notification settings expose each applicable category exactly once',()=>{
 const ids=(signedIn,approved,staff=false)=>notificationOptionGroups(signedIn,approved,staff).flatMap(group=>group.rows.map(([id])=>id));
 assert.deepEqual(ids(false,false),['announcements','events','media']);
 assert.deepEqual(ids(true,false),['announcements','events','media','youtube_live','albums','reading','revival','library']);
 assert.deepEqual(ids(true,true,true).sort(),Object.keys(notificationCategories).sort());
 assert.equal(new Set(ids(true,true)).size,ids(true,true).length);
});

test('sign-in prompts only when notifications can be enabled or need setup',()=>{
 const action=(permission,subscribed)=>signInPushAction({supported:true,permission,subscribed});
 assert.equal(action('granted',true),null);
 assert.equal(action('default',false),'enable');
 assert.equal(action('granted',false),'enable');
 assert.equal(action('denied',false),'settings');
 assert.equal(signInPushAction({supported:false,installRequired:true}),'install');
 assert.equal(signInPushAction({supported:false}),null);
});

test('announcements have a distinct trumpet icon while notifications retain the bell',()=>{
 const glyph=id=>pages.find(page=>page[0]===id)[2];
 assert.equal(glyph('announcements'),'trumpet');
 assert.equal(glyph('notifications'),'bell');
 assert.match(icon('trumpet'),/<path d=/);
 assert.notEqual(icon('trumpet'),icon('bell'));
});
