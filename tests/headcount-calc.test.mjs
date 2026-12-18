import test from 'node:test';
import assert from 'node:assert/strict';
import {headcountSeries,headcountTotals,schoolYear} from '../public/headcount-calc.js';

const person=(group,gender,status='present',newYear=null)=>({group,gender,status,newYear});

test('school years start on August 1 in Atlanta',()=>{
  assert.equal(schoolYear(Date.UTC(2026,7,1,5)),2026);
  assert.equal(schoolYear(Date.UTC(2026,7,1,3)),2025);
  assert.equal(schoolYear(Date.UTC(2027,4,4,22)),2026);
});

test('totals match the sheet: guests are shown but not counted, New is per school year',()=>{
  const people=[
    person('gt','brother','present',2026),person('gt','brother','present',2025),person('gt','sister'),person('gt','sister','unmarked',2026),
    person('college','brother'),person('community','sister'),person('team','brother'),person('team',''),person('guest','','present')
  ];
  const totals=headcountTotals(people,2026);
  assert.deepEqual(totals.gtNew,{brother:1,sister:0,total:1});
  assert.deepEqual(totals.gt,{brother:2,sister:1,total:3});
  assert.deepEqual(totals.collegeTotal,{brother:3,sister:1,total:4});
  assert.deepEqual(totals.total,{brother:4,sister:2,total:7});
  assert.equal(totals.guests.total,1);
  assert.deepEqual(totals.possibleTotal,{brother:4,sister:3,total:8});
  assert.equal(Math.round(totals.gtShare*100),43);
});

test('weekly series skips weeks with no one checked in and reports highest and average',()=>{
  const occurrences=[{id:'a',starts:Date.UTC(2026,8,1,22)},{id:'b',starts:Date.UTC(2026,8,8,22)},{id:'c',starts:Date.UTC(2026,8,15,22)}];
  const attendees=[
    {eventId:'a',...person('gt','brother')},{eventId:'a',...person('team','sister')},
    {eventId:'b',...person('gt','brother','unmarked')},
    {eventId:'c',...person('gt','brother')},{eventId:'c',...person('gt','sister')},{eventId:'c',...person('college','sister')}
  ];
  const {weeks,highest,average}=headcountSeries(occurrences,attendees);
  assert.deepEqual(weeks.map(week=>week.id),['a','c']);
  assert.equal(highest.at(-1),3);
  assert.equal(average.at(-1),3);
  assert.deepEqual(weeks[1].values,[0,0,1,1,0,1,0,0,0,0,3]);
});
