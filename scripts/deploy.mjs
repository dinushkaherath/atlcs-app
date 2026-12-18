import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
const config=await readFile('wrangler.toml','utf8');
if(/database_id\s*=\s*"00000000-0000-0000-0000-000000000000"/.test(config))throw new Error('Set your Cloudflare D1 database_id in wrangler.toml before deploying.');
console.log('Run a production backup and apply migrations before deployment.');
if(!process.argv.includes('--confirm'))throw new Error('After backup and migrations, run npm run deploy -- --confirm');
const r=spawnSync('npx',['wrangler@4.170.0','deploy','--config','wrangler.toml'],{stdio:'inherit'});process.exitCode=r.status??1;
