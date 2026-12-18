import assert from 'node:assert/strict';
import test from 'node:test';
import {libraryFixture,expect} from './helpers/library-fixture.mjs';

test('form owners get an alert per response and responses fill a linked spreadsheet', async()=>{
  const {library,db,settle,accounts}=libraryFixture();
  const form=await expect(library('staff','','POST',{name:'Retreat sign-up',kind:'form'}));
  const questions=[{title:'Name',type:'text',required:true,options:''},{title:'Campus',type:'choice',required:false,options:'GT\nGSU'}];
  await expect(library('staff',form.id,'PATCH',{revision:0,content:{description:'Sign up',questions}}));
  const answer=(who,values)=>library(who,form.id,'POST',{revision:1,answers:values});
  await expect(answer('otherStaff',['Grace','GT']),201);
  await settle();
  // Only the owner changes the settings.
  assert.equal((await library('otherStaff',form.id+'?form-settings=1','PUT',{notify:true})).status,403);
  const settings=await expect(library('staff',form.id+'?form-settings=1','PUT',{notify:true,sheet:'new'}));
  assert.equal(settings.notify,true);assert.equal(settings.sheet.name,'Retreat sign-up (Responses)');
  const sheetRows=()=>JSON.parse(db.prepare('SELECT content FROM staff_library WHERE id=?').get(settings.sheet.id).content).rows;
  assert.deepEqual(sheetRows()[0],['Submitted','Name','Campus']);
  assert.equal(sheetRows()[1][1],'Grace');
  await expect(answer('coach',['Daniel','GSU']),201);
  await settle();await settle();
  assert.deepEqual(sheetRows()[2].slice(1),['Daniel','GSU']);
  const inbox=db.prepare(`SELECT title,body,path FROM notification_inbox WHERE user_id=? AND id LIKE 'library:response:%'`).all(accounts.staff.id);
  assert.equal(inbox.length,1);assert.equal(inbox[0].title,'New response · Retreat sign-up');assert.equal(inbox[0].body,'Daniel');
  const page=await expect(library('staff',form.id+'?responses=1'));
  assert.equal(page.settings.sheet.id,settings.sheet.id);
  // Unlinking stops new rows; trashing the sheet does too.
  await expect(library('staff',form.id+'?form-settings=1','PUT',{notify:false,sheet:null}));
  await expect(answer('coach',['Ruth','GT']),201);await settle();
  assert.equal(sheetRows().filter(row=>row[1]).length,3);
});
