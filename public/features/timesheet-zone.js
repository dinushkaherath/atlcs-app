import {staffZone,clock,addDays} from '../staff-calc.js';

export function detectedZone(){
  try{return Intl.DateTimeFormat().resolvedOptions().timeZone||staffZone;}
  catch{return staffZone;}
}

// Keep the shared 4 AM Atlanta grid and stored minutes intact. Resolve offsets
// for the activity date, since the two zones may change clocks on different days.
export function timesheetClock(zone=staffZone){
  const format=timeZone=>new Intl.DateTimeFormat('en-CA',{
    timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  });
  const atlanta=format(staffZone),local=format(zone);
  function wallMinutes(formatter,instant){
    const parts=Object.fromEntries(formatter.formatToParts(instant*60000).map(p=>[p.type,p.value]));
    return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute)/60000;
  }
  const offsets=new Map();
  function localMinute(date,minute){
    if(!date||zone===staffZone)return minute;
    const day=Date.parse(date+'T00:00:00Z')/60000;
    const wall=day+minute;
    const hour=Math.floor(wall/60);
    if(!offsets.has(hour)){
      const guess=wall+240;
      const instant=guess+wall-wallMinutes(atlanta,guess);
      offsets.set(hour,wallMinutes(local,instant)-wall);
    }
    return minute+offsets.get(hour);
  }
  const wrap=minute=>((minute%1440)+1440)%1440;
  function label(minute,date,showDate=false){
    const value=localMinute(date,minute);
    const shift=Math.floor(value/1440);
    const prefix=showDate&&date&&shift&&zone!==staffZone?addDays(date,shift).slice(5).replace('-','/')+' ':'';
    return prefix+clock(wrap(value));
  }
  function start(date,value,original){
    if(zone===staffZone||!date||!Number.isFinite(value))return value;
    if(Number.isFinite(original)&&wrap(localMinute(date,original))===wrap(value))return original;
    // An Atlanta staff day may span a local clock change. Only accept a
    // matching time in the selected day and preserve existing repeated times.
    for(let hour=240;hour<1680;hour+=60){
      const minute=hour+wrap(value-localMinute(date,hour))%60;
      if(wrap(localMinute(date,minute))===wrap(value))return minute;
    }
    throw new Error('That time is unavailable on this staff day. Choose another time.');
  }
  return {zone,label,start,minute:(date,minute)=>wrap(localMinute(date,minute)),
    range:entry=>label(entry.start_minute,entry.date,true)+' – '+label(entry.end_minute,entry.date,true)};
}
