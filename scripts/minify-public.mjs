// Minifies the app's own JavaScript and CSS in place. Workers Builds runs this on its throwaway
// checkout (scripts/write-version.mjs, WORKERS_CI=1), so the files in git stay readable.
// Every file is transformed before any is written, so a failure leaves all files as they were.
// Left alone: vendor/ (editor bundles are checked against their digests) and assets/ (data).
import {lstat,readdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Loaded with a plain <script> or as the service worker: their top-level names may be shared globals.
export const classicScripts=new Set(['recover.js','startup.js','styles-later.js','viewport.js','sw.js']);
const skipped=new Set(['vendor','assets']);

async function files(root,dir=root,found=[]){
  for(const name of (await readdir(dir)).sort()){
    if(name.startsWith('.'))continue;
    const path=join(dir,name);
    const entry=await lstat(path);
    if(entry.isDirectory()){if(!(dir===root&&skipped.has(name)))await files(root,path,found);}
    else if(entry.isFile()&&/\.(js|css)$/.test(name))found.push(path);
  }
  return found;
}

export async function minifyPublic(root,esbuild,{write=true}={}){
  const results=[];
  let before=0,after=0;
  for(const path of await files(root)){
    const source=await readFile(path,'utf8');
    const css=path.endsWith('.css'),classic=!css&&classicScripts.has(path.slice(root.length+1));
    const {code}=await esbuild.transform(source,{loader:css?'css':'js',minify:true,target:'esnext',charset:'utf8',
      legalComments:'inline',...(css||classic?{}:{format:'esm'}),sourcefile:path});
    if(code.length<source.length)results.push([path,code]);
    before+=source.length;after+=Math.min(code.length,source.length);
  }
  if(write)for(const [path,code] of results)await writeFile(path,code);
  return {files:results.length,before,after};
}

// node scripts/minify-public.mjs <dir> [--check]: --check minifies in memory only (the release check).
if(import.meta.url===`file://${process.argv[1]}`){
  const root=process.argv[2],check=process.argv.includes('--check');
  if(!root)throw new Error('Usage: node scripts/minify-public.mjs <public directory> [--check]');
  let esbuild;
  try{esbuild=await import('esbuild');}catch{
    console.warn('esbuild is not installed (npm ci): minification not checked. Production still ships readable files if it fails.');
    process.exit(0);
  }
  const {files:count,before,after}=await minifyPublic(root,esbuild,{write:!check});
  console.log(`${check?'Minification checked':'Minified'}: ${count} files, ${before} → ${after} bytes.`);
}
