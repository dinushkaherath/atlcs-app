import {staffRoleKeys} from './roles.js';

const timestamp=value=>new Date(value).toISOString().replace(/[-:]/g,'').slice(0,15);
const wallTime=(date,minute)=>timestamp(Date.parse(date+'T00:00:00Z')+minute*60000);
const escapeText=value=>value.replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/[,;]/g,'\\$&').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');
const encoder=new TextEncoder();
function fold(line){
  let result='',bytes=0;
  for(const character of line){
    const size=encoder.encode(character).length;
    if(bytes+size>75){result+='\r\n ';bytes=1;}
    result+=character;
    bytes+=size;
  }
  return result;
}

export async function timesheetCalendar(db,token,method){
  const owner=await db.prepare(`SELECT user_id FROM staff_calendar_links l WHERE token=? AND EXISTS
    (SELECT 1 FROM application_roles r WHERE r.user_id=l.user_id AND r.role IN (?,?,?))`).bind(token,...staffRoleKeys).first();
  const headers={'Cache-Control':'private, no-store','X-Robots-Tag':'noindex'};
  if(!owner)return new Response(null,{status:404,headers});
  headers['Content-Type']='text/calendar; charset=utf-8';
  if(method==='HEAD')return new Response(null,{headers});
  const {results}=await db.prepare(`SELECT e.id,e.date,e.start_minute,e.end_minute,e.updated_at,e.revision,
    COALESCE(NULLIF(e.title,''),c.name,'Timesheet activity') AS summary FROM staff_schedule_entries e
    LEFT JOIN staff_categories c ON c.id=e.category_id WHERE e.user_id=? ORDER BY e.date,e.start_minute,e.id`).bind(owner.user_id).all();
  const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//ACS//Staff Timesheet//EN','X-WR-CALNAME:ACS Timesheet',
    'BEGIN:VTIMEZONE','TZID:America/New_York','BEGIN:DAYLIGHT','DTSTART:20070311T020000','TZOFFSETFROM:-0500','TZOFFSETTO:-0400',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU','END:DAYLIGHT','BEGIN:STANDARD','DTSTART:20071104T020000','TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500','RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU','END:STANDARD','END:VTIMEZONE'];
  for(const e of results){
    lines.push('BEGIN:VEVENT','UID:'+e.id+'@timesheet.atlcs','DTSTAMP:'+timestamp(e.updated_at)+'Z','SEQUENCE:'+e.revision,
      'DTSTART;TZID=America/New_York:'+wallTime(e.date,e.start_minute),'DTEND;TZID=America/New_York:'+wallTime(e.date,e.end_minute),
      'SUMMARY:'+escapeText(e.summary),'END:VEVENT');
  }
  return new Response([...lines,'END:VCALENDAR',''].map(fold).join('\r\n'),{headers});
}
