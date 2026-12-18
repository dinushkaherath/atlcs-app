import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {acquire,defaultSession,release} from './release-lock.mjs';

// Production normally deploys by pushing to main (Workers Builds). This manual path is for
// main itself only: a deploy from a branch, worktree or dirty tree is replaced by the next push
// to main and silently drops whatever it shipped. --override-main-guard is for emergencies.
const config=await readFile('wrangler.toml','utf8');
if(/database_id\s*=\s*"00000000-0000-0000-0000-000000000000"/.test(config))throw new Error('Set your Cloudflare D1 database_id in wrangler.toml before deploying.');

const git=(...args)=>{
  const r=spawnSync('git',args,{encoding:'utf8'});
  if(r.status!==0)throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
};
const override=process.argv.includes('--override-main-guard');
if(override){
  console.warn('WARNING: --override-main-guard skips the main check. Merge this exact code into origin/main right after, or the next push to main will undo it.');
}else{
  git('fetch','origin','main');
  const dirty=git('status','--porcelain');
  if(dirty)throw new Error(`Refusing to deploy: the working tree has uncommitted changes.\n${dirty}\nRelease by pushing to main instead (see AGENTS.md → Verify and release).`);
  const head=git('rev-parse','HEAD'),main=git('rev-parse','origin/main');
  if(head!==main)throw new Error(`Refusing to deploy: HEAD ${head.slice(0,7)} is not origin/main ${main.slice(0,7)}.\nRebase onto origin/main and push to main instead; never deploy a branch or worktree. Emergencies only: npm run deploy -- --confirm --override-main-guard`);
}

console.log('Run a production backup and apply migrations before deployment.');
if(!process.argv.includes('--confirm'))throw new Error('After backup and migrations, run npm run deploy -- --confirm');

const session=defaultSession();
const lock=acquire(session);
if(!lock.ok)throw new Error(`Another session is releasing: ${lock.held.session} since ${lock.held.time}. Wait for it to finish (stale locks clear after 30 minutes).`);
try{
  const r=spawnSync('npx',['wrangler@4.170.0','deploy','--config','wrangler.toml'],{stdio:'inherit'});
  process.exitCode=r.status??1;
}finally{
  if(!lock.already)release(session);
}
