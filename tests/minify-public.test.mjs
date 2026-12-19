import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {minifyPublic} from '../scripts/minify-public.mjs';

let esbuild;
try{esbuild=await import('esbuild');}catch{}

test('production minification keeps classic script globals and leaves vendor and assets alone',{skip:!esbuild&&'esbuild not installed'},async()=>{
  const root=await mkdtemp(join(tmpdir(),'acs-min-'));
  await mkdir(join(root,'features'));await mkdir(join(root,'vendor'));await mkdir(join(root,'assets'));
  const module='import {helper} from "./other.js";\nconst longLocalName = 41;\nexport function answer() {\n  return helper(longLocalName) + 1;\n}\n';
  const classic='function registerEverything() {\n  return 1;\n}\nself.addEventListener("install", () => registerEverything());\n';
  await writeFile(join(root,'features','x.js'),module);
  await writeFile(join(root,'sw.js'),classic);
  await writeFile(join(root,'vendor','big.js'),'var   untouched = 1 ;\n');
  await writeFile(join(root,'assets','data.js'),'var   untouched = 2 ;\n');
  await writeFile(join(root,'style.css'),'.a {\n  color: red;\n}\n');
  const dry=await minifyPublic(root,esbuild,{write:false});
  assert.equal(await readFile(join(root,'features','x.js'),'utf8'),module,'a check writes nothing');
  assert.equal(dry.files,3);
  await minifyPublic(root,esbuild);
  const out=await readFile(join(root,'features','x.js'),'utf8');
  assert.match(out,/export\s*\{/);assert.match(out,/answer/);assert.ok(!out.includes('longLocalName'));
  assert.match(await readFile(join(root,'sw.js'),'utf8'),/function registerEverything\(\)/);
  assert.equal(await readFile(join(root,'vendor','big.js'),'utf8'),'var   untouched = 1 ;\n');
  assert.equal(await readFile(join(root,'assets','data.js'),'utf8'),'var   untouched = 2 ;\n');
  assert.equal((await readFile(join(root,'style.css'),'utf8')).trim(),'.a{color:red}');
});
