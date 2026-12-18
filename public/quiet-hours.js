const minutesPerDay=1440;
export const maxRevivalLock=35791;
export const defaultQuietHours={
  start_min:0,end_min:0,zone:'America/New_York',revival_mode:'last_hour',
  revival_start_min:null,revival_end_min:null,revival_lock_min:1,revival_content:'scripture'
};

export function timeParts(zone,now,withDate=false) {
  const fields={timeZone:zone,hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    ...(withDate?{year:'numeric',month:'numeric',day:'numeric'}:{})};
  return Object.fromEntries(new Intl.DateTimeFormat('en-GB',fields).formatToParts(now)
    .filter(part=>part.type!=='literal').map(part=>[part.type,Number(part.value)]));
}

function inWindow(minute,start,end) {
  return start!=null&&end!=null&&start!==end&&
    (start<end?minute>=start&&minute<end:minute>=start||minute<end);
}

export function morningRevivalWindow(row) {
  if (!row||row.revival_mode==='off') return null;
  if (row.revival_mode==='custom') {
    const {revival_start_min:start,revival_end_min:end}=row;
    return start!=null&&end!=null&&start!==end?{start,end}:null;
  }
  const {start_min:start,end_min:end}=row;
  if (start==null||end==null||start===end) return null;
  const length=(end-start+minutesPerDay)%minutesPerDay;
  return {start:(end-Math.min(length,60)+minutesPerDay)%minutesPerDay,end};
}

export function inMorningRevival(row,now=Date.now()) {
  const window=morningRevivalWindow(row);
  if (!window) return false;
  const {hour,minute}=timeParts(row.zone,now);
  return inWindow(hour*60+minute,window.start,window.end);
}

export function inQuietHours(row,now=Date.now()) {
  const revival=morningRevivalWindow(row);
  if (!revival&&(row?.start_min==null||row.start_min===row.end_min)) return false;
  const {hour,minute}=timeParts(row.zone,now);
  const current=hour*60+minute;
  return inWindow(current,row.start_min,row.end_min)||Boolean(revival&&inWindow(current,revival.start,revival.end));
}

export function morningRevivalKey(row,now=Date.now()) {
  const window=morningRevivalWindow(row);
  if (!window) return null;
  const {year,month,day,hour,minute}=timeParts(row.zone,now,true);
  const current=hour*60+minute;
  if (!inWindow(current,window.start,window.end)) return null;
  const afterMidnight=window.start>window.end&&current<window.end;
  return [row.zone,Date.UTC(year,month-1,day-Number(afterMidnight)),window.start,window.end].join('/');
}

export const guidedRevivalCompletionId=key=>'revival:'+key;
export const isGuidedRevivalCompletionId=item=>/^revival:[\w+.:/-]+\/\d{1,15}\/\d{1,4}\/\d{1,4}$/.test(item);
