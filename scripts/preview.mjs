import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

process.umask(0o077);
const build=spawnSync(process.execPath,['scripts/build-sites.mjs'],{stdio:'inherit'});
if (build.status!==0) process.exit(build.status??1);
const {default:worker}=await import('../dist/server/index.js');
await mkdir('.preview',{recursive:true,mode:0o700});
const dbFile=process.env.ATLCS_PREVIEW_DB??'.preview/hub.sqlite';
const db=new DatabaseSync(dbFile??':memory:');
db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
const bucketDir=dbFile?dbFile+'.reels':await mkdtemp(join(tmpdir(),'atlcs-reels-'));
await mkdir(bucketDir,{recursive:true});
function resumeMultipartUpload(key,uploadId) {
  const folder=join(bucketDir,'.multipart',uploadId);
  return {
    uploadId,
    async uploadPart(partNumber,body) {
      const hash=createHash('sha256');
      const temporary=join(folder,randomUUID());
      const stream=body instanceof Uint8Array?Readable.from([body]):Readable.fromWeb(body);
      try {
        await pipeline(stream,new Transform({
          transform(chunk,encoding,callback){hash.update(chunk);callback(null,chunk);}
        }),createWriteStream(temporary,{flags:'wx'}));
        const etag=hash.digest('hex');
        await rename(temporary,join(folder,partNumber+'-'+etag));
        return {partNumber,etag};
      } finally {await rm(temporary,{force:true});}
    },
    async complete(parts) {
      const temporary=join(folder,'assembled-'+randomUUID());
      try {
        for (const {partNumber,etag} of parts) {
          if (!/^[a-f0-9]{64}$/.test(etag)) throw new Error('Invalid upload part');
          await pipeline(createReadStream(join(folder,partNumber+'-'+etag)),createWriteStream(temporary,{flags:'a'}));
        }
        const {size}=await stat(temporary);
        await rename(temporary,join(bucketDir,key));
        await rm(folder,{recursive:true,force:true});
        return {size};
      } finally {await rm(temporary,{force:true});}
    },
    abort:()=>rm(folder,{recursive:true,force:true})
  };
}
const MEDIA_BUCKET={
  async list({cursor,limit}){
    const keys=(await readdir(bucketDir,{withFileTypes:true})).filter(entry=>entry.isFile()).map(entry=>entry.name).sort();
    const start=Number(cursor||0),page=keys.slice(start,start+limit);
    const objects=await Promise.all(page.map(async key=>({key,size:(await stat(join(bucketDir,key))).size})));
    return {objects,truncated:start+limit<keys.length,cursor:String(start+limit)};
  },
  resumeMultipartUpload,
  async createMultipartUpload(key) {
    const uploadId=randomUUID();
    await mkdir(join(bucketDir,'.multipart',uploadId),{recursive:true});
    return resumeMultipartUpload(key,uploadId);
  },
  // Like R2, a request body stream is accepted as well as bytes.
  put:async(id,body)=>writeFile(join(bucketDir,id),Buffer.from(body instanceof Blob||body instanceof ReadableStream?await new Response(body).arrayBuffer():body)),
  async head(id) {
    try {const file=await stat(join(bucketDir,id));return {size:file.size,httpEtag:'"'+file.size+'-'+file.mtimeMs+'"'};}
    catch(error){if (error.code==='ENOENT') return null;throw error;}
  },
  async get(id,options) {
    const file=join(bucketDir,id);
    const meta=await this.head(id);
    if(!meta)return null;
    try {await stat(file);}
    catch(error){if (error.code==='ENOENT') return null;throw error;}
    const range=options?.range;
    return {...meta,body:Readable.toWeb(createReadStream(file,range&&{start:range.offset,end:range.offset+range.length-1}))};
  },
  delete:async id=>{try{await unlink(join(bucketDir,id));}catch(error){if(error.code!=='ENOENT')throw error;}}
};
db.exec('CREATE TABLE IF NOT EXISTS preview_migrations (name TEXT PRIMARY KEY)');
for (const file of (await readdir('drizzle')).filter(name=>name.endsWith('.sql')).sort()) {
  if (db.prepare('SELECT 1 FROM preview_migrations WHERE name=?').get(file)) continue;
  db.exec('BEGIN');
  try {
    db.exec(await readFile('drizzle/'+file,'utf8'));
    db.prepare('INSERT INTO preview_migrations VALUES (?)').run(file);
    db.exec('COMMIT');
  } catch(error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
const compile=(sql,args=[])=>{
  const query=db.prepare(sql);
  function execute(){
    if(query.columns().length){
      const results=query.all(...args);
      return {results,meta:{changes:results.length}};
    }
    return {results:[],meta:query.run(...args)};
  }
  return {
    bind:(...params)=>compile(sql,params),execute,
    first:async()=>query.get(...args)??null,
    all:async()=>({results:query.all(...args),meta:{size_after:db.prepare('PRAGMA page_count').get().page_count*db.prepare('PRAGMA page_size').get().page_size}}),
    run:async()=>execute()
  };
};
const keyFile='.preview/keys.json';
let keys;try {keys=JSON.parse(await readFile(keyFile,'utf8'));} catch(error) {if(error.code!=='ENOENT')throw error;const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});keys={private:privateKey.export({format:'jwk'}),public:publicKey.export({format:'jwk'}),secret:randomBytes(32).toString('base64url')};await writeFile(keyFile,JSON.stringify(keys),{mode:0o600,flag:'wx'});}
const {x,y}=keys.public;
const env={
  ACS_PAYMENT_MODE:process.env.ACS_PAYMENT_MODE,
  ACS_PAYMENT_NEW_CHECKOUTS:process.env.ACS_PAYMENT_NEW_CHECKOUTS,
  ACS_PAYMENT_STEP_UP:process.env.ACS_PAYMENT_STEP_UP??'required',
  ACS_PAYMENT_INTENDED_RECIPIENT:process.env.ACS_PAYMENT_INTENDED_RECIPIENT??'The Church in Atlanta',
  ACS_PAYMENT_INTENDED_SCOPE:process.env.ACS_PAYMENT_INTENDED_SCOPE??'event,giving,merchandise',
  STRIPE_SECRET_KEY:process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET:process.env.STRIPE_WEBHOOK_SECRET,
  STRIPE_GIVING_PORTAL_CONFIGURATION:process.env.STRIPE_GIVING_PORTAL_CONFIGURATION,
  MEDIA_BUCKET,
  DB:{prepare:compile,batch:async queries=>{
    db.exec('BEGIN');
    try {const value=queries.map(q=>q.execute());db.exec('COMMIT');return value;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }},
  ACS_YOUTUBE_API_KEY:process.env.ACS_YOUTUBE_API_KEY,
  // A browser fixture can stand in for Google Drive (large Library files) with a local server.
  ACS_DRIVE_TEST_GOOGLE:process.env.ACS_DRIVE_TEST_GOOGLE,
  ACS_DRIVE_CLIENT_ID:process.env.ACS_DRIVE_CLIENT_ID,
  ACS_DRIVE_CLIENT_SECRET:process.env.ACS_DRIVE_CLIENT_SECRET,
  ACS_SESSION_SECRET:process.env.ACS_SESSION_SECRET??keys.secret,
  ACS_MFA_ENCRYPTION_SECRET:process.env.ACS_MFA_ENCRYPTION_SECRET??createHash('sha256').update('acs-preview-mfa:'+keys.secret).digest('hex'),
  ACS_MANAGER_MFA_REQUIRED:process.env.ACS_MANAGER_MFA_REQUIRED,
  ACS_BACKUP_REPORT_TOKEN:process.env.ACS_BACKUP_REPORT_TOKEN,
  ACS_ADMIN_BOOTSTRAP_TOKEN:process.env.ATLCS_PREVIEW_ADMIN_KEY,
  ACS_FEEDBACK_EMAIL_ACCOUNT_ID:process.env.ACS_FEEDBACK_EMAIL_ACCOUNT_ID,
  ACS_FEEDBACK_EMAIL_TOKEN:process.env.ACS_FEEDBACK_EMAIL_TOKEN,
  ACS_FEEDBACK_FROM:process.env.ACS_FEEDBACK_FROM,
  // ATLCS_PREVIEW_EMAIL_LOG=1 prints account emails (sign-up and reset codes) to the preview console instead of sending them.
  ...(process.env.ATLCS_PREVIEW_EMAIL_LOG==='1'?{RESET_EMAIL:{send:async message=>{console.log('[preview email] to '+message.to+': '+message.subject+'\n'+message.text);}}}:{}),
  ACS_PUSH_PUBLIC:Buffer.concat([Buffer.from([4]),Buffer.from(x,'base64url'),Buffer.from(y,'base64url')]).toString('base64url'),
  ACS_PUSH_PRIVATE:JSON.stringify(keys.private)
};
const port=Number(process.env.ATLCS_PORT??4178);
const host=process.env.ATLCS_HOST??'127.0.0.1';
const server=createServer(async(req,res)=>{
  try {
    const headersIn=new Headers();for(const [name,value] of Object.entries(req.headers)){if(value!==undefined)headersIn.set(name,Array.isArray(value)?value.join(', '):value);}
    headersIn.set('CF-Connecting-IP',req.socket.remoteAddress||'local-preview');
    const init={method:req.method,headers:headersIn};
    if (!['GET','HEAD'].includes(req.method)) Object.assign(init,{body:Readable.toWeb(req),duplex:'half'});
    const authority=req.headers.host??host+':'+port;
    const tailscaleHost=process.env.ATLCS_TAILSCALE_HOST??'parks-mbp.tail700492.ts.net';
    const isTailscale=authority===tailscaleHost||authority===tailscaleHost+':443';
    const protocol=isTailscale?'https':'http';
    if (!isTailscale&&!/^(?:localhost|[0-9.]+):[0-9]+$/.test(authority)) {
      res.writeHead(400).end('Invalid preview address');
      return;
    }
    const response=await worker.fetch(new Request(protocol+'://'+authority+req.url,init),env,{waitUntil:work=>{work.catch(console.error);}});
    if(res.destroyed){await response.body?.cancel().catch(()=>{});return;}
    const headers=Object.fromEntries(response.headers);
    const cookies=response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie']=cookies;
    res.writeHead(response.status,headers);
    if (response.body) await pipeline(Readable.fromWeb(response.body),res);
    else res.end();
  } catch(error) {
    if(!res.destroyed||!['ERR_STREAM_PREMATURE_CLOSE','ERR_STREAM_UNABLE_TO_PIPE'].includes(error.code))console.error(error);
    if(!res.headersSent&&!res.destroyed)res.writeHead(500).end('Preview error');
    else if(!res.destroyed)res.destroy();
  }
});
server.on('error',error=>{console.error(error.code==='EADDRINUSE'?'Port '+port+' is in use. Stop the old preview or set ATLCS_PORT.':error.message);process.exitCode=1;db.close();});
let scheduledWork=null;
function tick(){if(!scheduledWork)scheduledWork=worker.scheduled({scheduledTime:Date.now()},env).catch(e=>console.error('Scheduled task failed',e)).finally(()=>{scheduledWork=null;});}
const timer=setInterval(tick,300000);timer.unref();
server.listen(port,host,()=>{console.log('ACS preview at http://'+host+':'+port);tick();});
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{clearInterval(timer);server.close(async()=>{await scheduledWork;db.close();process.exit(0);});});
