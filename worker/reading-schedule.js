import {parseGetRootedReading} from '../public/bible-references.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {requireManagement} from './roles.js';

const csvRow=/^\s*("(?:[^"]|"")*"|[^",]*),\s*("(?:[^"]|"")*"|[^",]*)\s*$/;
const csvValue=field=>field.trim().replace(/^"(.*)"$/u,(_,value)=>value.replaceAll('""','"')).trim();

function parseSchedule(csv,books) {
  const entries=new Map();
  let header=false;
  for (const [index,line] of csv.replace(/^\uFEFF/u,'').split(/\r\n|\n|\r/u).entries()) {
    if (!line.trim()) continue;
    const row=index+1;
    const match=csvRow.exec(line);
    if (!match) throw new RequestError('Row '+row+' must have two CSV columns, date and reading.');
    const [date,reading]=match.slice(1).map(csvValue);
    if (!header) {
      if (date.toLowerCase()!=='date'||reading.toLowerCase()!=='reading') throw new RequestError('Use date,reading as the CSV header.');
      header=true;
      continue;
    }
    const timestamp=Date.parse(date+'T00:00:00Z');
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/u.test(date)||!Number.isFinite(timestamp)||new Date(timestamp).toISOString().slice(0,10)!==date) {
      throw new RequestError('Row '+row+' needs a valid date in YYYY-MM-DD format.');
    }
    if (entries.has(date)) throw new RequestError('Row '+row+' repeats the date '+date+'. Use one row per date.');
    if (reading.length>160||(reading&&!parseGetRootedReading(reading,books,{strict:true}).length)) {
      throw new RequestError('Row '+row+' needs a valid Bible chapter or range, such as John 3 or Acts 5-6. Separate passages with a semicolon.');
    }
    entries.set(date,reading);
  }
  if (!entries.size) throw new RequestError('Include at least one dated row.');
  return entries;
}

export async function publicReadingSchedule(db) {
  const {results}=await db.prepare('SELECT date,reading FROM reading_schedule ORDER BY date').all();
  return json({entries:results.map(({date,reading})=>[date,reading])});
}

export async function publicReadingPlans(db) {
  const {results}=await db.prepare('SELECT id,name,entries FROM reading_plans ORDER BY name COLLATE NOCASE,id').all();
  return json({plans:results.map(({id,name,entries})=>({id,name,entries:JSON.parse(entries)}))});
}

export async function importReadingSchedule(request,db,identity,loadBooks) {
  requireManagement(identity,'reading');
  if (request.method!=='PUT') throw new RequestError('Use PUT to import a reading schedule.',405);
  const {csv,name=''}=await payload(request,128*1024);
  if (typeof csv!=='string'||new TextEncoder().encode(csv).length>64*1024) {
    throw new RequestError('Choose a CSV file up to 64 KB.');
  }
  if(typeof name!=='string'||name.trim().length>80)throw new RequestError('Use a plan name of 80 characters or fewer.');
  const title=name.trim(), id=title.toLowerCase();
  const entries=parseSchedule(csv,await loadBooks());
  if(id&&id!=='get rooted'){
    const ordered=[...entries].sort(([a],[b])=>a.localeCompare(b));
    await db.prepare('INSERT INTO reading_plans(id,name,entries) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,entries=excluded.entries')
      .bind(id,title,JSON.stringify(ordered)).run();
    return json({count:entries.size,name:title});
  }
  await db.prepare(`INSERT INTO reading_schedule(date,reading)
    SELECT key,value FROM json_each(?) WHERE true
    ON CONFLICT(date) DO UPDATE SET reading=excluded.reading`)
    .bind(JSON.stringify(Object.fromEntries(entries))).run();
  return json({count:entries.size});
}
