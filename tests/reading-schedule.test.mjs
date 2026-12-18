import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import worker from '../worker/index.js';

test('only administrators can import a schedule, and an invalid row leaves existing dates intact',async()=>{
  const db=new DatabaseSync(':memory:');
  try {
    for (const file of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()) {
      db.exec(await readFile('drizzle/'+file,'utf8'));
    }
    const prepare=(sql,values=[])=>({
      bind:(...params)=>prepare(sql,params),
      first:async()=>db.prepare(sql).get(...values),
      all:async()=>({results:db.prepare(sql).all(...values)}),
      run:async()=>db.prepare(sql).run(...values)
    });
    const books=await readFile('public/assets/rcv/books.json','utf8');
    const env={DB:{prepare},ACS_SESSION_SECRET:'test-only',ASSETS:{fetch:async request=>{
      assert.equal(new URL(request.url).pathname,'/assets/rcv/books.json');
      return new Response(books);
    }}};
    const user=randomUUID(),token=randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(user,'reader@example.test','salt','hash');
    db.prepare('INSERT INTO account_sessions VALUES (?,?,?)')
      .run(createHash('sha256').update(token).digest('base64url'),user,Date.now()+60000);
    const request=(path,init)=>worker.fetch(new Request('https://example.test/api/'+path,init),env,{});
    const importCsv=(csv,auth=token,name)=>request('admin/reading-schedule',{
      method:'PUT',headers:{'Content-Type':'application/json',cookie:auth?'acs_account='+auth:''},
      body:JSON.stringify({csv,name})
    });
    const readSchedule=async()=> (await request('reading-schedule',{headers:{cookie:'acs_account='+token}})).json();
    const csv='\uFEFFdate,reading\r\n2027-05-04,"Acts 5–6; Jude"\r\n2027-05-08,John 2\r\n';
    assert.equal((await importCsv(csv,'')).status,401);
    assert.equal((await importCsv(csv)).status,403);
    db.prepare('INSERT INTO media_admins VALUES (?)').run(user);
    assert.deepEqual(await readSchedule(),{entries:[]});
    const result=await importCsv(csv);
    assert.equal(result.status,200);
    assert.deepEqual(await result.json(),{count:2});
    for (const row of ['2027-02-30,John 3','2027-05-05,John 3; Acts 99','2027-05-04,John 3']) {
      const invalid=await importCsv('date,reading\n2027-05-04,John 12\n'+row);
      assert.equal(invalid.status,400);
      assert.match((await invalid.json()).error,/Row 3/);
    }
    assert.deepEqual(await readSchedule(),{entries:[['2027-05-04','Acts 5–6; Jude'],['2027-05-08','John 2']]});
    assert.equal((await importCsv('date,reading\n2027-05-04,\n2027-05-05,John 3')).status,200);
    assert.deepEqual(await readSchedule(),{entries:[['2027-05-04',''],['2027-05-05','John 3'],['2027-05-08','John 2']]});
    assert.equal((await importCsv(csv,'','New Testament')).status,401);
    assert.equal((await importCsv(csv,token,'New Testament')).status,200);
    assert.equal((await importCsv(csv,token,'Acts Study')).status,200);
    assert.equal((await importCsv('date,reading\n2027-05-08,Acts 99',token,'New Testament')).status,400);
    const readPresets=async()=>await (await request('reading-plans',{headers:{cookie:'acs_account='+token}})).json();
    assert.deepEqual((await readPresets()).plans.map(plan=>[plan.name,plan.entries.length]),[['Acts Study',2],['New Testament',2]]);
    assert.equal((await importCsv('date,reading\n2027-05-09,Acts 1',token,'new testament')).status,200);
    assert.deepEqual((await readPresets()).plans[1],{id:'new testament',name:'new testament',entries:[['2027-05-09','Acts 1']]});
    assert.deepEqual((await readSchedule()).entries,[['2027-05-04',''],['2027-05-05','John 3'],['2027-05-08','John 2']]);
  } finally {db.close();}
});
