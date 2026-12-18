import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
let checked=0;
async function scan(dir){for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())await scan(p);else if(/\.(js|mjs)$/.test(p)){const result=spawnSync(process.execPath,['--check',p],{stdio:'inherit'});if(result.status!==0)process.exit(1);checked++;}}}
for(const dir of ['public','worker','scripts','tests'])await scan(dir);
console.log(`${checked} JavaScript files passed syntax checks.`);
