import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {addTrack,agenda,applyChange,dayLabel,dayList,daySets,insertDay,mergeSchedule,newSchedule,ownSets,placeSets,printLayout,removeDay,removeTrack,scheduleChange,scheduleRows,shiftEntries,skipDay,timeSpan,validSchedule} from '../public/schedule-calc.js';

const item=(day,start,end,more={})=>({day,start,end,category:'meeting',title:'',who:'',where:'',note:'',...more});
const retreat=()=>({...newSchedule(),start:'2027-01-15',entries:{a:item(0,1140,1230,{title:'Opening'}),b:item(1,480,540,{title:'Breakfast',category:'meal'})}});
const edit=(value,change)=>{const next=structuredClone(value);change(next);return next;};

test('schedules accept only bounded, complete activities',()=>{
  assert.ok(validSchedule(newSchedule()));
  assert.ok(validSchedule(retreat()));
  for(const change of [s=>{s.days=0;},s=>{s.days=63;},s=>{s.days=5;s.skip=[4];},s=>{s.skip=[0];},s=>{s.days=5;s.skip=[3,2];},s=>{s.days=5;s.skip=[1];},s=>{s.entries.a.track="x";},s=>{s.tracks=[{id:"x"}];},s=>{s.tracks=[{id:"x",name:"A"},{id:"x",name:"B"}];},s=>{s.start='2027-02-30';},s=>{s.categories=[];},s=>{s.categories.push({...s.categories[0]});},
    s=>{s.categories[0].color='red';},s=>{s.entries.a.day=3;},s=>{s.entries.a.start=100;},s=>{s.entries.a.end=s.entries.a.start;},s=>{s.entries.a.end=s.entries.a.start+1441;},
    s=>{s.entries.a.title='x'.repeat(161);},s=>{s.entries.a.extra='x';},s=>{delete s.entries.a.who;},s=>{s.entries['Bad id']=s.entries.a;},s=>{s.extra=1;}])
    assert.equal(validSchedule(edit(retreat(),change)),false,String(change));
  assert.equal(validSchedule(null),false);
});

test('two people can add, move and describe activities at the same time',()=>{
  const base=retreat();
  const local=edit(base,s=>{s.entries.c=item(2,600,660,{title:'Packing'});s.entries.a.start=1080;s.entries.a.end=1170;delete s.entries.b;});
  const remote=edit(base,s=>{s.entries.d=item(1,720,780,{title:'Lunch'});s.entries.a.where='Main hall';s.categories[0].name='Session';});
  const merged=mergeSchedule(base,local,remote);
  assert.deepEqual(Object.keys(merged.entries).sort(),['a','c','d']);
  assert.deepEqual([merged.entries.a.start,merged.entries.a.end,merged.entries.a.where],[1080,1170,'Main hall']);
  assert.equal(merged.categories[0].name,'Session');
  assert.ok(validSchedule(merged));
  // A colleague's edit outlives a deletion, and an added activity keeps its day.
  const kept=mergeSchedule(base,edit(base,s=>{delete s.entries.b;s.days=1;}),edit(base,s=>{s.entries.b.title='Brunch';}));
  assert.deepEqual([kept.entries.b.title,kept.days],['Brunch',2]);
  // A move and a resize never combine into a third time.
  const times=mergeSchedule(base,edit(base,s=>{s.entries.a.start=600;s.entries.a.end=690;}),edit(base,s=>{s.entries.a.end=1300;})).entries.a;
  assert.deepEqual([times.start,times.end],[600,690]);
});

test('undo restores one step and leaves later work by others alone',()=>{
  const before=retreat(),now=edit(before,s=>{s.entries.a.title='Welcome';s.entries.b.title='Early breakfast';});
  const change=scheduleChange(before,now);
  now.entries.b.title='Pancakes';
  assert.deepEqual(applyChange(now,change.after,change.before),['a']);
  assert.deepEqual([now.entries.a.title,now.entries.b.title],['Opening','Pancakes']);
  assert.equal(applyChange(now,change.after,change.before),null);
  assert.equal(scheduleChange(before,structuredClone(before)),null);
});

test('activities shift across days together and days can be inserted or removed',()=>{
  const plan=retreat();
  assert.deepEqual(shiftEntries(plan,['a'],360).map(([,e])=>[e.day,e.start,e.end]),[[0,1500,1590]]);
  assert.deepEqual(shiftEntries(plan,['a'],600).map(([,e])=>[e.day,e.start]),[[1,300]]);
  assert.equal(shiftEntries(plan,['a','b'],-1440),null);
  insertDay(plan,0);
  assert.deepEqual([plan.days,plan.start,plan.entries.a.day,plan.entries.b.day],[4,'2027-01-14',1,2]);
  removeDay(plan,1);
  assert.deepEqual([plan.days,plan.start,Object.keys(plan.entries),plan.entries.b.day],[3,'2027-01-14',['b'],1]);
});

// Two weekends: January 15 to 17 and 22 to 24.
const weekends=()=>({...retreat(),days:10,skip:[3,4,5,6],entries:{...retreat().entries,c:item(7,600,660,{title:'Return'}),d:item(9,1410,1500,{title:'Drive'})}});
test('a schedule can skip days between sets',()=>{
  const plan=weekends();
  assert.ok(validSchedule(plan));
  assert.deepEqual([dayList(plan),daySets(plan)],[[0,1,2,7,8,9],[{first:0,days:3},{first:7,days:3}]]);
  assert.deepEqual(agenda(plan).map(day=>day.label.split(',')[0]),['Friday','Saturday','Sunday','Friday','Saturday','Sunday'].map(name=>name==='Sunday'?"Lord's Day":name));
  // Moving by a day crosses the gap. Moving by minutes does not.
  assert.equal(shiftEntries(plan,['b'],0,{days:2})[0][1].day,7);
  assert.equal(shiftEntries({...plan,entries:{x:item(2,1675,1680)}},['x'],5),null);
  // The second set keeps its dates while the first grows or shrinks, and the other way round.
  let next=edit(plan,s=>insertDay(s,2,true));assert.deepEqual([next.days,next.skip,next.entries.c.day],[10,[4,5,6],7]);
  next=edit(plan,s=>insertDay(s,7));assert.deepEqual([next.days,next.skip,next.entries.c.day],[10,[3,4,5],7]);
  next=edit(plan,s=>removeDay(s,0));assert.deepEqual([next.start,next.days,next.skip,next.entries.b.day,next.entries.c.day],['2027-01-16',9,[2,3,4,5],0,6]);
  next=edit(plan,s=>removeDay(s,8));assert.deepEqual([next.days,next.entries.d.day],[9,8]);
  next=edit(plan,s=>skipDay(s,1));assert.deepEqual([next.skip,next.entries.b,next.entries.c.day],[[1,3,4,5,6],undefined,7]);
  // Move, reorder, overlap and delete whole sets.
  const [one,two]=ownSets(plan);
  next=edit(plan,s=>assert.ok(placeSets(s,[one,{...two,first:-7}])));
  assert.deepEqual([next.start,next.entries.c.day,next.entries.a.day,next.skip],['2027-01-08',0,7,[3,4,5,6]]);assert.ok(validSchedule(next));
  assert.equal(placeSets(edit(plan,()=>{}),[one,{...two,first:2}]),false);
  assert.equal(placeSets(edit(plan,()=>{}),[one,{...two,first:400}]),false);
  assert.equal(placeSets(edit(plan,()=>{}),[one,{...two,days:29}]),false);
  next=edit(plan,s=>placeSets(s,[one]));assert.deepEqual([next.days,next.skip,Object.keys(next.entries)],[3,undefined,['a','b']]);
  // Undo brings the set back with its activities.
  const change=scheduleChange(plan,next);applyChange(next,change.after,change.before);assert.deepEqual(next,plan);
  // A colleague's addition to a day someone else removed keeps only that day.
  const merged=mergeSchedule(plan,edit(plan,s=>placeSets(s,[one])),edit(plan,s=>{s.entries.e=item(8,600,660);}));
  assert.deepEqual([dayList(merged),Object.keys(merged.entries).sort()],[[0,1,2,8],['a','b','e']]);assert.ok(validSchedule(merged));
  // Two people skip and add days at once.
  const both=mergeSchedule(plan,edit(plan,s=>insertDay(s,9,true)),edit(plan,s=>skipDay(s,8)));
  assert.deepEqual(dayList(both),[0,1,2,7,9,10]);
});

test('parallel schedules share, copy and merge activities',()=>{
  const plan=retreat(),shared=edit(plan,s=>addTrack(s,{first:'Brothers',name:'Sisters',share:true}));
  assert.ok(validSchedule(shared));assert.ok(Object.values(shared.entries).every(entry=>!('track' in entry)));
  const split=edit(plan,s=>addTrack(s,{first:'Plan A',name:'Plan B',copy:true})),[a,b]=split.tracks.map(item=>item.id);
  assert.ok(validSchedule(split));
  assert.deepEqual(Object.values(split.entries).map(entry=>[entry.title,entry.track]),[['Opening',a],['Breakfast',a],['Opening',b],['Breakfast',b]]);
  assert.deepEqual(scheduleRows(split)[0].slice(0,4),['Day','Date','Schedule','Start']);assert.equal(scheduleRows(split)[1][2],'Plan A');assert.equal(scheduleRows(shared)[1][2],'All');
  // Moving sideways changes the schedule of an activity, never past the last one. Shared activities stay shared.
  assert.equal(shiftEntries(split,['a'],0,{tracks:1})[0][1].track,b);assert.equal(shiftEntries(split,['a'],0,{tracks:2}),null);
  assert.equal(shiftEntries(shared,['a'],0,{tracks:1})[0][1].track,undefined);
  const third=edit(split,s=>addTrack(s,{name:'Plan C'}));assert.deepEqual([third.tracks.length,Object.keys(third.entries).length],[3,4]);
  // Removing the second leaves an ordinary schedule, and undo restores both.
  const single=edit(split,s=>removeTrack(s,b));assert.deepEqual(single,plan);
  const change=scheduleChange(split,single);assert.ok(applyChange(single,change.after,change.before));assert.deepEqual(single,{...split,entries:single.entries});assert.ok(validSchedule(single));
  // One person removes a schedule while another adds to it.
  const kept=mergeSchedule(split,edit(split,s=>removeTrack(s,b)),edit(split,s=>{s.entries.n={...item(2,600,660),track:b};}));
  assert.ok(validSchedule(kept));assert.equal(kept.entries.n.track,b);assert.ok(kept.tracks.some(item=>item.name==='Plan B'));
  const names=mergeSchedule(split,edit(split,s=>{s.tracks[0].name='Main';}),edit(split,s=>{s.tracks[1].name='Rain';}));
  assert.deepEqual(names.tracks.map(item=>item.name),['Main','Rain']);
  assert.deepEqual(printLayout(5,[],2).pages,[{first:0,last:3},{first:3,last:5}]);
  assert.equal(printLayout(2,[],6).pages.length,2);
});

test('agendas and exports read in order with dates',()=>{
  const plan=retreat();
  assert.equal(dayLabel(plan,1),'Saturday, January 16, 2027');
  assert.equal(dayLabel(newSchedule(),1),'Day 2');
  assert.deepEqual([timeSpan({start:540,end:630}),timeSpan({start:660,end:750}),timeSpan({start:1380,end:1500})],['9:00 – 10:30 AM','11:00 AM – 12:30 PM','11:00 PM – 1:00 AM']);
  assert.deepEqual(agenda(plan).map(day=>day.entries.length),[1,1,0]);
  assert.deepEqual(scheduleRows(plan)[2],["Saturday",'2027-01-16','8:00 AM','9:00 AM','Breakfast','Meal','','','']);
});

test('the schedule migration keeps every existing file and its type',async()=>{
  const db=new DatabaseSync(':memory:'),names=(await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort();
  const at=names.indexOf('0182_library_schedule.sql');
  for(const name of names.slice(0,at))db.exec(await readFile('drizzle/'+name,'utf8'));
  db.exec("INSERT INTO accounts VALUES ('u','u@example.test','s','h')");
  const add=db.prepare('INSERT INTO staff_library(id,name,bytes,creator,created_at,kind,format,content) VALUES (?,?,?,?,1,?,?,?)');
  add.run('t','notes.txt',12,'u','document','text','{"text":"hi"}');add.run('d','Doc',12,'u','document',null,'{"text":"hi"}');add.run('f','Folder',null,'u',null,null,null);
  const read=()=>db.prepare('SELECT * FROM staff_library ORDER BY id').all().map(row=>({...row})),before=read();
  db.exec(await readFile('drizzle/0182_library_schedule.sql','utf8'));
  assert.deepEqual(read(),before);
  add.run('s','Retreat',12,'u','spreadsheet','schedule','{}');
  assert.throws(()=>add.run('x','Bad',12,'u','spreadsheet','other','{}'),/CHECK/);
  db.prepare('UPDATE staff_library SET revision=revision+1 WHERE id=?').run('t');
  assert.equal(db.prepare("SELECT count(*) AS n FROM library_text_changes WHERE file_id='t'").get().n,1);
});

test('the link migration keeps every existing file and its type',async()=>{
  const db=new DatabaseSync(':memory:'),names=(await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort();
  for(const name of names.slice(0,names.indexOf('0183_library_link.sql')))db.exec(await readFile('drizzle/'+name,'utf8'));
  const add=db.prepare("INSERT INTO staff_library(id,name,bytes,created_at,kind,format,content) VALUES (?,?,12,1,?,?,'{}')");
  add.run('t','notes.txt','document','text');add.run('s','Retreat','spreadsheet','schedule');add.run('b','Budget','spreadsheet',null);
  const read=()=>db.prepare('SELECT * FROM staff_library ORDER BY id').all().map(row=>({...row})),before=read();
  db.exec(await readFile('drizzle/0183_library_link.sql','utf8'));
  assert.deepEqual(read(),before);
  add.run('l','Zoom','spreadsheet','link');
  assert.throws(()=>add.run('x','Bad','spreadsheet','other'),/CHECK/);
});

test('a printed calendar covers the planned hours and every day once',()=>{
  const part=(start_minute,end_minute)=>({start_minute,end_minute});
  assert.deepEqual(printLayout(3,[part(485,540),part(1290,1335)]),{from:480,to:1380,pages:[{first:0,last:3}]});
  assert.deepEqual([printLayout(1,[]).from,printLayout(1,[]).to],[480,1320]);
  const late=printLayout(1,[part(1620,1680)]);assert.deepEqual([late.from,late.to],[1200,1680]);
  for(let days=1;days<=31;days++){
    const {pages}=printLayout(days,[]);
    assert.deepEqual(pages.flatMap(({first,last})=>Array.from({length:last-first},(_,i)=>first+i)),Array.from({length:days},(_,i)=>i));
    assert.ok(pages.every(({first,last})=>last-first<=7));
  }
});
