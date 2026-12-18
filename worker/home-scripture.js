import {isScriptureDate,resolveScripture,scriptureAssets,scriptureReferenceLimit,scriptureScheduleLimit} from '../public/scripture-schedule.js';
import {RequestError} from './common.js';
import {json,payload} from './http.js';
import {requireManagement} from './roles.js';

function scriptureDate(value){
  if(!isScriptureDate(value))throw new RequestError('Choose a valid Scripture date.');
  return value;
}

function storedPassage({custom,...entry}){
  return custom?{...entry,custom:JSON.parse(custom)}:entry;
}

export async function publicHomeScripture(request,db){
  const params=new URL(request.url).searchParams;
  if(params.has('month')){
    const month=params.get('month');
    scriptureDate(month+'-01');
    const {results:entries}=await db.prepare('SELECT date,reference,text,custom FROM home_scripture WHERE date BETWEEN ? AND ? ORDER BY date')
      .bind(month+'-01',month+'-31').all();
    return json({month,entries:entries.map(storedPassage)});
  }
  const date=scriptureDate(params.get('date')??new Date().toISOString().slice(0,10));
  const scripture=await db.prepare('SELECT reference,text,custom FROM home_scripture WHERE date=?').bind(date).first();
  return json({date,scripture:scripture&&storedPassage(scripture)});
}

const validReference=value=>typeof value==='string'&&value.length<=scriptureReferenceLimit;
const validExpected=value=>value===null||validReference(value)&&Boolean(value.trim());

async function passageFor(date,reference,assets,custom){
  try{return await resolveScripture(custom===undefined?reference:{reference,custom},assets);}
  catch(error){
    if(error instanceof RequestError)throw error;
    throw new RequestError(date+' · '+error.message);
  }
}

function changed(){
  return new RequestError('The shared schedule changed. Review the latest dates before saving.',409);
}

async function saveReviewedEntries(db,entries){
  // A single statement checks the entire review before writing any of its dates.
  const {results}=await db.prepare(`
    WITH incoming AS (
      SELECT value->>'date' AS date,value->>'reference' AS reference,
        value->>'custom' AS custom,value->>'expectedCustom' AS expectedCustom,
        value->>'text' AS text,value->>'expected' AS expected FROM json_each(?)
    )
    INSERT INTO home_scripture(date,reference,text,custom)
      SELECT date,reference,text,custom FROM incoming
      WHERE NOT EXISTS (
        SELECT 1 FROM incoming AS review LEFT JOIN home_scripture AS current ON current.date=review.date
        WHERE current.reference IS NOT review.expected OR current.custom IS NOT review.expectedCustom
      )
    ON CONFLICT(date) DO UPDATE SET reference=excluded.reference,text=excluded.text,custom=excluded.custom
    RETURNING date
  `).bind(JSON.stringify(entries)).all();
  if(results.length!==entries.length)throw changed();
}

export async function manageHomeScripture(request,db,identity,asset){
  requireManagement(identity,'reading');
  if(request.method==='GET')return publicHomeScripture(request,db);
  if(request.method!=='PUT')throw new RequestError('This endpoint could not be found.',404);
  const data=await payload(request,131072);
  const assets=scriptureAssets(asset);
  if('entries' in data){
    if(!Array.isArray(data.entries)||!data.entries.length||data.entries.length>scriptureScheduleLimit){
      throw new RequestError('Choose up to '+scriptureScheduleLimit+' dates to schedule.');
    }
    const dates=new Set();
    const entries=[];
    for(const entry of data.entries){
      const date=scriptureDate(entry?.date);
      if(dates.has(date)||!validExpected(entry.expected)||!validReference(entry.reference)||!entry.reference.trim()){
        throw new RequestError('Review a unique passage for each date before saving.');
      }
      dates.add(date);
      entries.push({date,expected:entry.expected,expectedCustom:entry.expectedCustom,...await passageFor(date,entry.reference,assets,entry.custom)});
    }
    await saveReviewedEntries(db,entries);
    return json({entries:entries.map(({expected,expectedCustom,...entry})=>entry)});
  }

  const date=scriptureDate(data.date);
  const {expected,reference}=data;
  if(!validReference(reference)||expected!==undefined&&!validExpected(expected)){
    throw new RequestError('Enter a valid Bible verse or range.');
  }
  if(!reference.trim()){
    if(expected===undefined)await db.prepare('DELETE FROM home_scripture WHERE date=?').bind(date).run();
    else if(expected===null){
      if(await db.prepare('SELECT 1 FROM home_scripture WHERE date=?').bind(date).first())throw changed();
    }else if(!await db.prepare('DELETE FROM home_scripture WHERE date=? AND reference=? AND custom IS ? RETURNING date').bind(date,expected,JSON.stringify(data.expectedCustom)??null).first()){
      throw changed();
    }
    return json({date,scripture:null});
  }
  const scripture=await passageFor(date,reference,assets,data.custom);
  if(expected!==undefined)await saveReviewedEntries(db,[{date,expected,expectedCustom:data.expectedCustom,...scripture}]);
  else await db.prepare(`INSERT INTO home_scripture(date,reference,text,custom) VALUES (?,?,?,?)
    ON CONFLICT(date) DO UPDATE SET reference=excluded.reference,text=excluded.text,custom=excluded.custom`).bind(date,scripture.reference,scripture.text,JSON.stringify(scripture.custom)??null).run();
  return json({date,scripture});
}
