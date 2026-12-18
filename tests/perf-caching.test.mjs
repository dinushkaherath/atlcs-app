import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('service worker precaches only the core shell, non-atomically',()=>{
  const sw=read('public/sw.js');
  const shell=sw.match(/const SHELL=\[(.*?)\];/s)[1];
  const count=(shell.match(/'/g)||[]).length/2;
  assert.ok(count<=40,`core shell ${count} files`);
  assert.ok(!sw.includes('cache.addAll'),'no atomic addAll');
  assert.ok(!sw.includes("cache:'reload'"),'no reload bypass');
  assert.ok(sw.includes('stale-while-revalidate'),'runtime SWR present');
});
test('staff css is lazy, not in index.html',()=>{
  assert.ok(!read('public/index.html').includes('rel="stylesheet" href="styles/staff.css"'));
  assert.ok(read('public/app.js').includes('ensureStaffCss'));
});
test('api client dedupes and SWR-caches repeat GETs',()=>{
  const api=read('public/api.js');
  assert.ok(api.includes('swrMemory'));
  assert.ok(api.includes('clearAccountCache'));
});
test('polling is relaxed',()=>{
  const app=read('public/app.js');
  assert.ok(app.includes('UNREAD_POLL_MS=30000'));
  assert.ok(app.includes('checkAnnouncementPopups,60000'));
});
test('cache headers: static SWR, html/sw revalidated, api never shared',()=>{
  const h=read('public/_headers');
  assert.ok(h.includes('stale-while-revalidate'));
  assert.ok(h.includes('/sw.js'));
  const w=read('worker/index.js');
  assert.ok(w.includes('private, max-age=30, stale-while-revalidate=300'));
  assert.ok(!/public, max-age/.test(w),'worker api never public');
});
