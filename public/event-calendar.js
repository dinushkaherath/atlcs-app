export function calendarText(event){
  const clean=value=>String(value).replace(/\\/g,'\\\\').replace(/\r\n|\r|\n/g,'\\n').replace(/[,;]/g,'\\$&');
  const timestamp=value=>new Date(value).toISOString().replace(/[-:]/g,'').replace(/\.\d\d\dZ$/,'Z');
  const starts=timestamp(event.starts);
  const end=event.ends==null?'':'DTEND:'+timestamp(event.ends)+'\r\n';
  return 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ACS//App//EN\r\nBEGIN:VEVENT\r\nUID:'+
    event.id+'@atlcs\r\nDTSTAMP:'+starts+'\r\nDTSTART:'+starts+'\r\n'+end+'SUMMARY:'+clean(event.title)+'\r\nLOCATION:'+
    clean(event.location)+'\r\nDESCRIPTION:'+clean(event.details)+'\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
}
