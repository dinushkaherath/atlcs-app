import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {canonicalTeamRoute,internalTeamPart,teamHref,teamPart} from '../public/team-routes.js';
import {canonicalGlimmerRoute,itemRoute} from '../public/item-links.js';

const legacy=['#staff','#staff/','#staff/today','#staff/today/team','#staff/list','#staff/todo','#staff/students/signups',
  '#staff/events','#staff/coor','#staff/coor/calendar/today','#staff/coor/library/0f8fad5b-d9cb-469f-a165-70867728950e?comments=1',
  '#staff/calendar','#staff/calendar/week/3','#staff/calendar/team','#staff/calendar/team/template','#staff/calendar/team/t1',
  '#staff/team','#staff/team/template','#staff/calendar/sheet/u/2/t','#staff/calendar/archive/t/1/x'];

test('Team addresses use the visible names and translate back to the staff sections',()=>{
  const expected={
    '#staff':'#team','#staff/today/team':'#team/today/team','#staff/list':'#team/lists','#staff/coor':'#team/coord',
    '#staff/calendar':'#team/sheet','#staff/calendar/team':'#team/sheet/submissions','#staff/team':'#team/sheet/submissions',
    '#staff/calendar/team/template':'#team/sheet/team-template','#staff/calendar/sheet/u/2/t':'#team/sheet/person/u/2/t',
    '#staff/coor/library/0f8fad5b-d9cb-469f-a165-70867728950e?comments=1':'#team/coord/library/0f8fad5b-d9cb-469f-a165-70867728950e?comments=1'
  };
  for(const [from,to] of Object.entries(expected))assert.equal(canonicalTeamRoute(from),to,from);
  for(const hash of legacy){
    const team=canonicalTeamRoute(hash);
    assert.match(team,/^#team(?:[/?]|$)/);
    assert.equal(canonicalTeamRoute(team),team,'stable: '+team);
    const internal=hash.replace(/^#staff\/?/,'').split('?')[0].replace(/^team(?=\/|$)/,'calendar/team');
    assert.equal(internalTeamPart(team.replace(/^#team\/?/,'').split('?')[0]),internal,hash);
  }
  assert.equal(teamHref('coor/project/x'),'#team/coord/project/x');
  assert.equal(teamPart('calendar/team/template'),'sheet/team-template');
  // Hashes that only start with the same letters are not Team addresses.
  for(const hash of ['#staff-inline-details','#teams','#home',''])assert.equal(canonicalTeamRoute(hash),hash);
  assert.equal(canonicalGlimmerRoute('#staff/coor'),'#team/coord');
  assert.equal(canonicalGlimmerRoute('#reels'),'#glimmers');
});

test('shared Team links are recognized in both forms',()=>{
  const id='0f8fad5b-d9cb-469f-a165-70867728950e';
  for(const hash of ['#team/sheet/week/3','#staff/calendar/week/3','#team/coord/project/'+id,'#team/lists','#team/today/team',
    '#team/sheet/submissions','#team/sheet/person/'+id+'/2/'+id,'#team/students/'+id])
    assert.equal(itemRoute(hash),canonicalTeamRoute(hash),hash);
  assert.equal(itemRoute('#team/sheet/week/abc'),null);
});

test('migration 0192 rewrites stored destinations exactly like the app',()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('CREATE TABLE notification_inbox(id TEXT PRIMARY KEY,path TEXT NOT NULL);CREATE TABLE notification_emails(id TEXT PRIMARY KEY,path TEXT NOT NULL)');
  const rows=[...legacy,'#home','#staff-inline-details','#glimmers'];
  for(const [index,path] of rows.entries()){
    db.prepare('INSERT INTO notification_inbox VALUES (?,?)').run(String(index),path);
    db.prepare('INSERT INTO notification_emails VALUES (?,?)').run(String(index),path);
  }
  for(const statement of readFileSync('drizzle/0192_team_routes.sql','utf8').split('--> statement-breakpoint'))db.exec(statement);
  for(const table of ['notification_inbox','notification_emails']){
    const stored=db.prepare(`SELECT path FROM ${table} ORDER BY CAST(id AS INTEGER)`).all().map(row=>row.path);
    assert.deepEqual(stored,rows.map(canonicalTeamRoute),table);
  }
});
