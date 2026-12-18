import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import worker from '../worker/index.js';

test('an existing administrator can grant access to another account',async()=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  try {
    for (const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()) {
      db.exec(await readFile('drizzle/'+file,'utf8'));
    }
    const compile=(sql,args=[])=>({
      bind:(...params)=>compile(sql,params),
      first:async()=>db.prepare(sql).get(...args)??null,
      all:async()=>({results:db.prepare(sql).all(...args)}),
      run:()=>{
        const statement=db.prepare(sql);
        if(statement.columns().length)return {results:statement.all(...args)};
        return {meta:statement.run(...args)};
      }
    });
    const owner=randomUUID(),member=randomUUID();
    const sessions=[owner,member].map((id,index)=>{
      const token=randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO accounts VALUES (?,?,?,?)').run(id,index?'member@example.test':'owner@example.test','salt','hash');
      db.prepare('INSERT INTO account_sessions VALUES (?,?,?)')
        .run(createHash('sha256').update(token).digest('base64url'),id,Date.now()+100000);
      return token;
    });
    db.prepare('INSERT INTO media_admins VALUES (?)').run(owner);
    const env={DB:{prepare:compile,batch:async statements=>{
      db.exec('BEGIN');
      try{
        const results=statements.map(statement=>statement.run());
        db.exec('COMMIT');
        return results;
      }catch(error){db.exec('ROLLBACK');throw error;}
    }},ACS_SESSION_SECRET:'test-only'};
    const request=(account,path,body)=>{
      const headers=account===null?{}:{cookie:'acs_account='+sessions[account]};
      if (body) headers['content-type']='application/json';
      return worker.fetch(new Request('https://example.test/api/'+path,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env,{waitUntil(){}});
    };
    const target={email:'  MEMBER@EXAMPLE.TEST '};
    assert.equal((await request(null,'admin/admins',target)).status,401);
    assert.equal((await request(1,'admin/admins',target)).status,403);
    assert.equal((await request(1,'admin/admins')).status,403);
    assert.equal((await request(0,'admin/admins',{email:'missing@example.test'})).status,404);
    assert.equal((await request(0,'admin/admins',{email:'invalid'})).status,400);
    db.prepare('INSERT INTO community_access_requests VALUES (?,?)').run(member,Date.now());
    const granted=await request(0,'admin/admins',target);
    assert.equal(granted.status,201);
    assert.deepEqual(await granted.json(),{email:'member@example.test',added:true});
    assert.deepEqual(await (await request(0,'admin/admins',target)).json(),{email:'member@example.test',added:false});
    const notices=db.prepare('SELECT user_id,title FROM notification_inbox').all();
    assert.deepEqual(notices.map(row=>[row.user_id,row.title]),[[member,'Community access approved']]);
    assert.equal((await (await request(1,'profile')).json()).admin,true);
    assert.deepEqual((await (await request(1,'admin/admins')).json()).admins,['member@example.test','owner@example.test']);
  } finally {db.close();}
});
